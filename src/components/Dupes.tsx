import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, addDays, fmtDate, fmtMoney } from '../lib/db'
import { Button, Msg, Row } from './ui'
import { Group } from './Group'

export interface Similar { id: string; entry_date: string; paid_on: string | null; amount: number; vendor: string | null; description: string | null; source: string; channel: string | null }
const COLS = 'id, entry_date, paid_on, amount, vendor, description, source, channel'

/** รายจ่ายที่ยอดเท่ากันในช่วง ±3 วัน (ไม่นับ POS) — ใช้เตือนก่อนบันทึก */
export async function findSimilar(amount: number, date: string, exclude: string[] = []): Promise<Similar[]> {
  if (!(amount > 0)) return []
  const { data } = await sb.from('ledger').select(COLS).eq('direction', 'expense').neq('source', 'pos')
    .gte('amount', amount - 0.01).lte('amount', amount + 0.01).gte('entry_date', addDays(date, -10)).lte('entry_date', addDays(date, 10))
  const near = (d: string | null) => !!d && Math.abs(Date.parse(d) - Date.parse(date)) <= 3 * 86400e3
  return ((data as Similar[]) ?? []).filter((x) => !exclude.includes(x.id) && (near(x.entry_date) || near(x.paid_on))).map((x) => ({ ...x, amount: Number(x.amount) }))
}

const label = (x: Similar, t: (k: string) => string) => `${fmtDate(x.paid_on ?? x.entry_date)} · ${x.vendor || x.description || '–'} · ${t(`acct.s_${x.source}`)}`

/** เตือนก่อนบันทึก: มีรายการคล้ายกันอยู่แล้ว → กดยืนยันอีกครั้งถึงจะบันทึก */
export function DupGuard({ list, onCancel, onConfirm, busy }: { list: Similar[]; onCancel: () => void; onConfirm: () => void; busy?: boolean }) {
  const { t } = useTranslation()
  if (!list.length) return null
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-badbg p-3">
      <span className="text-sm font-bold text-bad">{t('dup.guard_title', { n: list.length })}</span>
      {list.map((x) => <span key={x.id} className="text-xs">{label(x, t)} · <b>{fmtMoney(x.amount)}</b></span>)}
      <span className="text-xs text-ink2">{t('dup.guard_hint')}</span>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onCancel}>{t('dup.cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={onConfirm}>{t('dup.save_anyway')}</Button>
      </div>
    </div>
  )
}

/** บัญชี: คู่รายจ่ายที่อาจซ้ำ (60 วัน) → "คนละรายการ" (ไม่ถามอีก) หรือ "ซ้ำ" (ลบอันที่ลงทีหลัง) */
export function DupesCard({ onDone, onCount, initial }: { onDone: () => void; onCount?: (n: number) => void; initial?: boolean }) {
  const { t } = useTranslation()
  const [pairs, setPairs] = useState<[Similar, Similar][]>([])
  const [sure, setSure] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await sb.rpc('possible_dup_expenses', { p_days: 60 })
    const ps = error ? [] : ((data as { a: string; b: string }[]) ?? [])
    if (!ps.length) { setPairs([]); return }
    const ids = [...new Set(ps.flatMap((p) => [p.a, p.b]))]
    const { data: rows } = await sb.from('ledger').select(COLS).in('id', ids)
    const by = new Map(((rows as Similar[]) ?? []).map((r) => [r.id, { ...r, amount: Number(r.amount) }]))
    setPairs(ps.filter((p) => by.has(p.a) && by.has(p.b)).map((p) => [by.get(p.a)!, by.get(p.b)!]))
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { onCount?.(pairs.length) }, [pairs.length, onCount])
  if (!pairs.length) return null
  const notDup = async (a: Similar, b: Similar) => {
    const { error } = await sb.from('dup_ok').insert({ a: a.id, b: b.id })
    setMsg(error ? { ok: false, text: t('common.save_failed') } : null)
    load()
  }
  const remove = async (x: Similar) => {
    if (sure !== x.id) { setSure(x.id); return }
    // ยกเลิกแบบเก็บประวัติ กู้คืนได้ (0032)
    let { error } = await sb.rpc('ledger_cancel', { p_id: x.id, p_reason: t('dup.reason') })
    if (error?.code === 'PGRST202') ({ error } = await sb.from('ledger').delete().eq('id', x.id)) // ยังไม่ได้รัน 0032
    setSure(null)
    setMsg(error ? { ok: false, text: t('dup.delete_failed') } : { ok: true, text: t('dup.deleted') })
    load(); onDone()
  }
  return (
    <Group tone="bad" title={t('dup.card_title', { n: pairs.length })} initial={initial}>
      <span className="text-xs text-ink2">{t('dup.card_hint')}</span>
      <Msg msg={msg} />
      {pairs.map(([a, b]) => (
        <div key={a.id + b.id} className="flex flex-col gap-2 rounded-xl bg-white p-3">
          <Row><b>{fmtMoney(a.amount)}</b><Button small onClick={() => notDup(a, b)}>{t('dup.not_dup')}</Button></Row>
          {[a, b].map((x) => (
            <div key={x.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 text-xs">{label(x, t)}{x.channel ? ` · ${t(`acct.ch_${x.channel}`)}` : ''}</span>
              {x.source !== 'keg' && <Button small onClick={() => remove(x)}>{sure === x.id ? t('dup.delete_sure') : t('dup.delete')}</Button>}
            </div>
          ))}
        </div>
      ))}
    </Group>
  )
}
