import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, ymd, addDays, fmtMoney, fmtDate } from '../lib/db'
import { Card, Empty, Loading, Page, Row, Seg } from '../components/ui'
import { loadPosMonth } from '../components/PosTab'
import { entityFor, posKey, type DayRow } from '../../supabase/functions/account-sync/logic'

type Preset = 'today' | 'd7' | 'month' | 'custom'
type View = 'all' | 'hp' | 'iew'
interface Led { entry_date: string; direction: 'income' | 'expense'; amount: number; category: string | null; source: string; channel: string | null; invoice_to_hp: boolean; entity: 'hp' | 'iew' | null }

const pct = (a: number, b: number) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : null)
const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1

function rangeOf(p: Preset, custom: { from: string; to: string }) {
  const today = ymd()
  if (p === 'today') return { from: today, to: today }
  if (p === 'd7') return { from: addDays(today, -6), to: today }
  if (p === 'month') return { from: `${today.slice(0, 7)}-01`, to: today }
  return custom
}

async function loadPeriod(from: string, to: string) {
  const pos = await loadPosMonth(from, addDays(to, 1))
  const { data } = await sb.from('ledger').select('entry_date, direction, amount, category, source, channel, invoice_to_hp, entity').gte('entry_date', from).lte('entry_date', to).neq('source', 'pos')
  const ledger = ((data as Led[]) ?? []).map((e) => ({ ...e, amount: Number(e.amount) }))
  // วันที่ยังไม่มียอด POS แต่ปิดกะแล้ว → ใช้ยอดใบปิดกะเป็นยอดชั่วคราว
  const { data: cl } = await sb.from('shift_closes').select('closed_at, bill_total, bill_count').gte('closed_at', `${from}T00:00:00+07:00`).lt('closed_at', `${addDays(to, 1)}T12:00:00+07:00`)
  const cutoff = Number(pos.cfg.cutoff_hour ?? 6)
  const prov = new Map<string, { total: number; bills: number }>()
  for (const c of (cl as { closed_at: string; bill_total: number | null; bill_count: number | null }[]) ?? []) {
    const d = new Date(new Date(c.closed_at).getTime() + 7 * 3600e3 - cutoff * 3600e3).toISOString().slice(0, 10)
    if (d < from || d > to || pos.days.some((x) => x.date === d)) continue
    const x = prov.get(d) ?? { total: 0, bills: 0 }
    prov.set(d, { total: x.total + Number(c.bill_total ?? 0), bills: x.bills + Number(c.bill_count ?? 0) })
  }
  return { pos, ledger, prov }
}

function summarize(p: Awaited<ReturnType<typeof loadPeriod>>, view: View) {
  const days = p.pos.days
  const pick = (d: DayRow) => (view === 'all' ? d.received : view === 'hp' ? d.hp : d.iew)
  // ยอดชั่วคราว (ใบปิดกะ) ไม่รู้ช่องทาง → นับเฉพาะมุมมอง "รวม"
  const provTotal = [...p.prov.values()].reduce((n, x) => n + x.total, 0)
  const isOldSale = (e: Led) => e.direction === 'income' && e.source === 'import' && e.category === 'sales'
  const bills = days.reduce((n, d) => n + d.bills, 0) + (view === 'all' ? [...p.prov.values()].reduce((n, x) => n + x.bills, 0) : 0)
  const ent = (e: Led) => e.entity ?? (e.direction === 'expense' ? (e.invoice_to_hp ? 'hp' : 'iew') : entityFor(p.pos.rules, e.channel ?? 'other', e.entry_date))
  const led = p.ledger.filter((e) => view === 'all' || ent(e) === view)
  const expense = led.filter((e) => e.direction === 'expense').reduce((n, e) => n + e.amount, 0)
  const oldSales = led.filter(isOldSale).reduce((n, e) => n + e.amount, 0) // ยอดขายบัญชีเก่า (ก่อนมี POS)
  const sales = days.reduce((n, d) => n + pick(d), 0) + (view === 'all' ? provTotal : 0) + oldSales
  const otherInc = led.filter((e) => e.direction === 'income' && !isOldSale(e)).reduce((n, e) => n + e.amount, 0)
  return { sales, bills, expense, otherInc, profit: sales + otherInc - expense, avg: bills ? sales / bills : 0, led }
}

export default function Dashboard() {
  const { t } = useTranslation()
  const [preset, setPreset] = useState<Preset>('month')
  const [custom, setCustom] = useState({ from: addDays(ymd(), -29), to: ymd() })
  const [view, setView] = useState<View>('all')
  const [cur, setCur] = useState<Awaited<ReturnType<typeof loadPeriod>> | null>(null)
  const [prev, setPrev] = useState<Awaited<ReturnType<typeof loadPeriod>> | null>(null)
  const [cash, setCash] = useState<{ at: string; amount: number } | null>(null)
  const range = rangeOf(preset, custom)

  useEffect(() => {
    let live = true
    setCur(null)
    const n = dayCount(range.from, range.to)
    const pFrom = preset === 'month' ? addDays(range.from, -1).slice(0, 7) + '-01' : addDays(range.from, -n)
    const pTo = preset === 'month' ? addDays(pFrom, n - 1) : addDays(range.from, -1)
    Promise.all([loadPeriod(range.from, range.to), loadPeriod(pFrom, pTo)]).then(([a, b]) => { if (live) { setCur(a); setPrev(b) } })
    sb.from('shift_closes').select('closed_at, cash_close').order('closed_at', { ascending: false }).limit(1).then(({ data }) => {
      const c = (data as { closed_at: string; cash_close: number }[] | null)?.[0]
      if (live && c) setCash({ at: c.closed_at, amount: Number(c.cash_close) })
    })
    return () => { live = false }
  }, [range.from, range.to, preset])

  const s = useMemo(() => (cur ? summarize(cur, view) : null), [cur, view])
  const ps = useMemo(() => (prev ? summarize(prev, view) : null), [prev, view])

  const chart = useMemo(() => {
    if (!cur) return []
    const out: { date: string; v: number; prov: boolean }[] = []
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      const day = cur.pos.days.find((x) => x.date === d)
      const pv = cur.prov.get(d)
      out.push({ date: d, v: day ? (view === 'all' ? day.received : view === 'hp' ? day.hp : day.iew) : pv && view === 'all' ? pv.total : 0, prov: !day && !!pv })
    }
    return out
  }, [cur, view, range.from, range.to])

  const channels = useMemo(() => {
    const days = cur?.pos.days ?? []
    const sum = (k: 'transfer' | 'cash' | 'card' | 'mixed') => days.reduce((n, d) => n + d[k], 0)
    return [['transfer', sum('transfer'), 'var(--color-teal)'], ['cash', sum('cash'), 'var(--color-amber)'], ['card', sum('card'), 'var(--color-ink2)'], ['mixed', sum('mixed'), 'var(--color-edge)']] as const
  }, [cur])
  const cats = useMemo(() => {
    const days = cur?.pos.days ?? []
    return [['beer', days.reduce((n, d) => n + d.beer, 0)], ['food', days.reduce((n, d) => n + d.food, 0)], ['drink', days.reduce((n, d) => n + d.drink, 0)], ['other', days.reduce((n, d) => n + d.other_cat, 0)]] as const
  }, [cur])
  const expCats = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of s?.led ?? []) if (e.direction === 'expense') m.set(e.category ?? 'other', (m.get(e.category ?? 'other') ?? 0) + e.amount)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [s])
  const top = useMemo(() => {
    const m = new Map<string, { name: string; qty: number; amt: number }>()
    for (const it of cur?.pos.items ?? []) {
      const k = posKey(it.name); const x = m.get(k) ?? { name: it.name, qty: 0, amt: 0 }
      x.qty += Number(it.qty); x.amt += Number(it.amount) - Number(it.discount); m.set(k, x)
    }
    return [...m.values()].sort((a, b) => b.amt - a.amt).slice(0, 8)
  }, [cur])

  const max = Math.max(1, ...chart.map((c) => c.v))
  const avg = chart.length ? chart.reduce((n, c) => n + c.v, 0) / chart.length : 0
  const chTotal = channels.reduce((n, c) => n + c[1], 0)
  const catTotal = cats.reduce((n, c) => n + c[1], 0)
  const Delta = ({ a, b, good = 'up' }: { a: number; b?: number; good?: 'up' | 'down' }) => {
    const p = b == null ? null : pct(a, b)
    if (p == null) return null
    const up = p >= 0
    return <span className={`text-[11px] font-bold ${(up ? good === 'up' : good === 'down') ? 'text-ok' : 'text-bad'}`}>{up ? '▲' : '▼'} {Math.abs(p)}%</span>
  }
  const Kpi = ({ label, value, d }: { label: string; value: string; d?: ReactNode }) => (
    <div className="flex flex-col rounded-2xl bg-white p-3"><span className="text-xs text-muted">{label}</span><b className="text-lg">{value}</b>{d}</div>
  )

  return (
    <Page title={t('dash.title')} back="/owner">
      <Seg label={t('dash.range')} value={preset} onChange={setPreset} options={[{ value: 'today', label: t('dash.today') }, { value: 'd7', label: t('dash.d7') }, { value: 'month', label: t('dash.month') }, { value: 'custom', label: t('dash.custom') }]} />
      {preset === 'custom' && (
        <div className="grid grid-cols-2 gap-2">
          <input type="date" aria-label={t('dash.from')} className="h-11 rounded-xl border-[1.5px] border-edge bg-field px-3" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value || custom.from })} />
          <input type="date" aria-label={t('dash.to')} className="h-11 rounded-xl border-[1.5px] border-edge bg-field px-3" value={custom.to} min={custom.from} max={ymd()} onChange={(e) => setCustom({ ...custom, to: e.target.value || custom.to })} />
        </div>
      )}
      <Seg label={t('dash.view')} value={view} onChange={setView} options={[{ value: 'all', label: t('dash.v_all') }, { value: 'hp', label: t('acct.ent_hp') }, { value: 'iew', label: t('acct.ent_iew') }]} />
      <span className="text-xs text-muted">{fmtDate(range.from)} – {fmtDate(range.to)} · {t('dash.vs_prev')}</span>
      {!s ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Kpi label={t('dash.sales')} value={fmtMoney(s.sales)} d={<Delta a={s.sales} b={ps?.sales} />} />
            <Kpi label={t('dash.expense')} value={fmtMoney(s.expense)} d={<Delta a={s.expense} b={ps?.expense} good="down" />} />
            <Kpi label={t('dash.profit')} value={fmtMoney(s.profit)} d={<Delta a={s.profit} b={ps?.profit} />} />
            <Kpi label={t('dash.bills_avg')} value={`${s.bills} · ${fmtMoney(s.avg)}`} d={<Delta a={s.avg} b={ps?.avg} />} />
          </div>
          {cur && cur.prov.size > 0 && view === 'all' && <span className="rounded-xl bg-amberbg px-3 py-2 text-xs font-semibold text-amberink">{t('dash.prov_note', { n: cur.prov.size })}</span>}
          {view !== 'all' && cur && cur.prov.size > 0 && <span className="text-xs text-muted">{t('dash.prov_view')}</span>}

          <Card>
            <span className="text-[13px] font-semibold">{t('dash.daily')}</span>
            {chart.length > 1 ? (
              <div className="relative flex h-36 items-end gap-[3px] pb-5" role="img" aria-label={t('dash.daily')}>
                <div className="absolute inset-x-0 border-t-[1.5px] border-dashed border-amberink" style={{ bottom: `calc(${(avg / max) * 100}% * 0.86 + 20px)` }}>
                  <span className="absolute -top-4 right-0 text-[10px] font-bold text-amberink">{t('dash.avg')} {fmtMoney(avg)}</span>
                </div>
                {chart.map((c, i) => (
                  <div key={c.date} className="relative flex h-full flex-1 flex-col items-center justify-end" title={`${fmtDate(c.date)} ${fmtMoney(c.v)}`}>
                    <div className={`w-full rounded-t ${c.prov ? 'bg-amber' : i === chart.length - 1 ? 'bg-teal' : 'bg-tealbg'}`} style={{ height: `${(c.v / max) * 86}%`, minHeight: c.v ? 2 : 0 }} />
                    {(chart.length <= 14 || i % Math.ceil(chart.length / 10) === 0) && <span className="absolute -bottom-4 text-[9px] text-muted">{Number(c.date.slice(8))}</span>}
                  </div>
                ))}
              </div>
            ) : <Row><span>{fmtDate(range.from)}</span><b>{fmtMoney(chart[0]?.v ?? 0)}</b></Row>}
            {chart.some((c) => c.prov) && <span className="text-[11px] text-muted"><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-amber" />{t('dash.prov_legend')}</span>}
          </Card>

          {chTotal > 0 && (
            <Card>
              <span className="text-[13px] font-semibold">{t('dash.channels')}</span>
              <div className="flex h-3.5 overflow-hidden rounded-full">{channels.filter((c) => c[1] > 0).map(([k, v, col]) => <i key={k} style={{ width: `${(v / chTotal) * 100}%`, background: col }} />)}</div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{channels.filter((c) => c[1] > 0).map(([k, v, col]) => (
                <span key={k}><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: col }} />{t(`pos.ch_${k}`)} {fmtMoney(v)} ({Math.round((v / chTotal) * 100)}%)</span>))}</div>
            </Card>
          )}

          {catTotal > 0 && (
            <Card>
              <span className="text-[13px] font-semibold">{t('dash.by_cat')}</span>
              {cats.filter((c) => c[1] > 0).map(([k, v]) => (
                <div key={k} className="grid grid-cols-[84px_1fr_88px] items-center gap-2 text-sm">
                  <span>{t(`pos.cat_${k}`)}</span><div className="h-2.5 rounded bg-sand"><div className="h-2.5 rounded bg-teal" style={{ width: `${(v / catTotal) * 100}%` }} /></div><b className="text-right">{fmtMoney(v)}</b>
                </div>
              ))}
            </Card>
          )}

          <Card>
            <span className="text-[13px] font-semibold">{t('dash.expense_cat')}</span>
            {expCats.length === 0 ? <Empty>{t('common.none')}</Empty> : expCats.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[96px_1fr_88px] items-center gap-2 text-sm">
                <span className="truncate">{t(`acct.c_${k}`)}</span><div className="h-2.5 rounded bg-sand"><div className="h-2.5 rounded bg-amber" style={{ width: `${(v / expCats[0][1]) * 100}%` }} /></div><b className="text-right">{fmtMoney(v)}</b>
              </div>
            ))}
          </Card>

          {top.length > 0 && (
            <Card>
              <span className="text-[13px] font-semibold">{t('dash.top')}</span>
              {top.map((x, i) => <Row key={x.name}><span className="min-w-0 truncate text-sm">{i + 1}. {x.name} <span className="text-xs text-muted">× {x.qty}</span></span><b className="text-sm">{fmtMoney(x.amt)}</b></Row>)}
            </Card>
          )}

          {cash && (
            <Card>
              <Row><span className="text-sm">{t('dash.drawer')}</span><b>{fmtMoney(cash.amount)}</b></Row>
              <span className="text-xs text-muted">{t('dash.drawer_at', { d: fmtDate(cash.at) })}</span>
            </Card>
          )}
        </>
      )}
    </Page>
  )
}
