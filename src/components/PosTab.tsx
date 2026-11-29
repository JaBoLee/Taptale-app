import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, fmtMoney, fmtDate, fmtDateTime } from '../lib/db'
import { Button, Card, Empty, Field, Msg, Row, inputCls } from './ui'
import { dailyRows, posKey, type PosBill, type PosItem, type Rule } from '../../supabase/functions/account-sync/logic'

type Bill = PosBill & { split: Record<string, number> | null }
interface SheetState { sheet_url?: string; last_pull?: string; last_push?: string; last_error?: string | null }
interface SyncCfg { time?: string; cutoff_hour?: number; tolerance?: number }

export function monthBounds(m: string) {
  const [y, mo] = m.split('-').map(Number)
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
  return { from: `${m}-01`, to: `${next}-01` }
}

/** ข้อมูล POS ของเดือน (บิล + สินค้า + หมวดเมนู + ใบปิดกะ) — ใช้ทั้งแท็บ POS และแดชบอร์ด */
export async function loadPosMonth(from: string, to: string) {
  const paged = async <T,>(q: (a: number, b: number) => PromiseLike<{ data: unknown }>): Promise<T[]> => {
    const out: T[] = []
    for (let i = 0; ; i += 1000) {
      const { data } = await q(i, i + 999)
      const rows = (data as T[] | null) ?? []
      out.push(...rows)
      if (rows.length < 1000) break
    }
    return out
  }
  const [bills, items, map, closes, rules, cfgRow] = await Promise.all([
    paged<Bill>((a, b) => sb.from('pos_bills').select('*').gte('business_date', from).lt('business_date', to).order('sold_at').range(a, b)),
    paged<PosItem>((a, b) => sb.from('pos_items').select('*').gte('business_date', from).lt('business_date', to).order('sold_at').range(a, b)),
    paged<{ pos_key: string; category: string; glass_ml: number | null }>((a, b) => sb.from('pos_menu_map').select('*').order('pos_key').range(a, b)),
    paged<{ closed_at: string; bill_total: number | null }>((a, b) => sb.from('shift_closes').select('closed_at, bill_total').gte('closed_at', `${from}T00:00:00+07:00`).lt('closed_at', `${to}T12:00:00+07:00`).range(a, b)),
    paged<Rule>((a, b) => sb.from('entity_rules').select('channel, from_date, entity').order('id').range(a, b)),
    sb.from('app_settings').select('value').eq('key', 'account_sync').maybeSingle(),
  ])
  const cfg = ((cfgRow as { data: { value: SyncCfg } | null }).data?.value ?? {}) as SyncCfg
  const cutoff = Number(cfg.cutoff_hour ?? 6)
  const shiftBy = new Map<string, number>()
  for (const c of closes) {
    if (c.bill_total == null) continue
    const d = new Date(new Date(c.closed_at).getTime() + 7 * 3600e3 - cutoff * 3600e3).toISOString().slice(0, 10)
    if (d >= from && d < to) shiftBy.set(d, (shiftBy.get(d) ?? 0) + Number(c.bill_total))
  }
  const cat = new Map(map.map((m) => [m.pos_key, m.category]))
  const days = dailyRows(bills.map((b) => ({ ...b, gross: +b.gross, discount: +b.discount, received: +b.received })),
    items.map((i) => ({ ...i, amount: +i.amount, discount: +i.discount, qty: +i.qty })), rules, (n) => cat.get(posKey(n)) ?? 'other', shiftBy)
  return { bills, items, map, rules, cfg, days }
}

/** บัญชี → POS: สถานะ Sheet บัญชี · ยอดขายรายวัน · บิลจ่ายผสมรอแบ่ง · เมนูที่ยังไม่จัดหมวด */
export function PosTab({ month }: { month: string }) {
  const { t } = useTranslation()
  const [st, setSt] = useState<SheetState>({})
  const [data, setData] = useState<Awaited<ReturnType<typeof loadPosMonth>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [split, setSplit] = useState<Record<string, { transfer: string; cash: string; card: string }>>({})

  const load = useCallback(async () => {
    const { from, to } = monthBounds(month)
    const [{ data: s }, d] = await Promise.all([sb.from('app_settings').select('value').eq('key', 'account_sheet').maybeSingle(), loadPosMonth(from, to)])
    setSt(((s as { value: SheetState } | null)?.value ?? {}) as SheetState)
    setData(d)
  }, [month])
  useEffect(() => { load() }, [load])

  const run = async () => {
    setBusy(true); setMsg(null)
    const { data: r, error } = await sb.functions.invoke('account-sync', { body: { mode: 'all' } })
    const res = r as { pull?: { bills: number; mixed: number }; push?: { ledger: number } } | null
    setMsg(error || !res?.push ? { ok: false, text: t('pos.sync_failed') } : { ok: true, text: t('pos.sync_done', { b: res.pull?.bills ?? 0, l: res.push.ledger }) })
    setBusy(false); load()
  }

  const tol = Number(data?.cfg.tolerance ?? 100)
  const mixed = useMemo(() => (data?.bills ?? []).filter((b) => b.pay_kind === 'mixed' && !b.split), [data])
  const usedKeys = useMemo(() => new Set((data?.items ?? []).map((i) => posKey(i.name))), [data])
  const unmapped = (data?.map ?? []).filter((m) => m.category === 'other' && usedKeys.has(m.pos_key))

  const saveSplit = async (b: Bill) => {
    const v = split[b.receipt_no] ?? { transfer: '', cash: '', card: '' }
    const parts = { transfer: Number(v.transfer) || 0, cash: Number(v.cash) || 0, card: Number(v.card) || 0 }
    if (Math.abs(parts.transfer + parts.cash + parts.card - Number(b.received)) > 0.5) { setMsg({ ok: false, text: t('pos.split_sum', { n: fmtMoney(Number(b.received)) }) }); return }
    const { error } = await sb.from('pos_bills').update({ split: parts }).eq('receipt_no', b.receipt_no)
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    if (!error) load()
  }
  const setCat = async (key: string, category: string) => {
    await sb.from('pos_menu_map').update({ category }).eq('pos_key', key)
    load()
  }

  return (
    <>
      <Card>
        <Row><span className="text-[15px] font-semibold">{t('pos.sheet')}</span>{st.sheet_url && <a href={st.sheet_url} target="_blank" rel="noreferrer" className="text-sm font-semibold text-tealink underline">{t('pos.open_sheet')}</a>}</Row>
        <span className="text-xs text-muted">{t('pos.how', { time: data?.cfg.time ?? '05:00' })}</span>
        <Row><span className="text-sm">{t('pos.last_pull')}</span><span className="text-sm">{st.last_pull ? fmtDateTime(st.last_pull) : '–'}</span></Row>
        <Row><span className="text-sm">{t('pos.last_push')}</span><span className="text-sm">{st.last_push ? fmtDateTime(st.last_push) : '–'}</span></Row>
        {st.last_error && <span className="text-xs text-bad">{t('pos.last_error')}: {st.last_error}</span>}
        <Msg msg={msg} />
        <Button variant="primary" disabled={busy} onClick={run}>{busy ? t('pos.running') : t('pos.run_now')}</Button>
      </Card>

      {mixed.length > 0 && (
        <Card>
          <span className="text-[15px] font-semibold">{t('pos.mixed_title', { n: mixed.length })}</span>
          <span className="text-xs text-muted">{t('pos.mixed_hint')}</span>
          {mixed.map((b) => {
            const v = split[b.receipt_no] ?? { transfer: '', cash: '', card: '' }
            const set = (k: 'transfer' | 'cash' | 'card', x: string) => setSplit({ ...split, [b.receipt_no]: { ...v, [k]: x } })
            return (
              <div key={b.receipt_no} className="flex flex-col gap-2 rounded-xl bg-paper p-2.5">
                <Row><span className="text-sm">{fmtDateTime(b.sold_at)} · #{b.receipt_no.slice(-6)}</span><b>{fmtMoney(Number(b.received))}</b></Row>
                <span className="text-xs text-muted">{b.payment} · {b.items}</span>
                <div className="grid grid-cols-3 gap-2">
                  <Field label={t('pos.ch_transfer')}><input className={inputCls} inputMode="decimal" value={v.transfer} onChange={(e) => set('transfer', e.target.value)} /></Field>
                  <Field label={t('pos.ch_cash')}><input className={inputCls} inputMode="decimal" value={v.cash} onChange={(e) => set('cash', e.target.value)} /></Field>
                  <Field label={t('pos.ch_card')}><input className={inputCls} inputMode="decimal" value={v.card} onChange={(e) => set('card', e.target.value)} /></Field>
                </div>
                <Button small onClick={() => saveSplit(b)}>{t('common.save')}</Button>
              </div>
            )
          })}
        </Card>
      )}

      {unmapped.length > 0 && (
        <Card>
          <span className="text-[15px] font-semibold">{t('pos.unmapped', { n: unmapped.length })}</span>
          {unmapped.map((m) => (
            <Row key={m.pos_key}>
              <span className="min-w-0 text-sm">{m.pos_key}</span>
              <select className={`${inputCls} !w-36 shrink-0`} aria-label={t('pos.category')} value={m.category} onChange={(e) => setCat(m.pos_key, e.target.value)}>
                {['beer', 'food', 'drink', 'other'].map((c) => <option key={c} value={c}>{t(`pos.cat_${c}`)}</option>)}
              </select>
            </Row>
          ))}
        </Card>
      )}

      <Card>
        <span className="text-[15px] font-semibold">{t('pos.daily')}</span>
        {!data ? null : data.days.length === 0 ? <Empty>{t('pos.no_data')}</Empty> : data.days.map((d) => (
          <div key={d.date} className="flex flex-col border-b border-line py-1.5 last:border-0">
            <Row><span className="text-sm font-semibold">{fmtDate(d.date)} · {t('pos.n_bills', { n: d.bills })}</span><b>{fmtMoney(d.received)}</b></Row>
            <span className="text-xs text-muted">{t('pos.day_split', { tr: fmtMoney(d.transfer), c: fmtMoney(d.cash), cd: fmtMoney(d.card) })}{d.mixed ? ` · ${t('pos.ch_mixed')} ${fmtMoney(d.mixed)}` : ''}</span>
            {d.diff != null && Math.abs(d.diff) > tol && <span className="text-xs font-semibold text-bad">{t('pos.mismatch', { s: fmtMoney(d.shift_total ?? 0), d: fmtMoney(d.diff) })}</span>}
          </div>
        ))}
      </Card>
    </>
  )
}
