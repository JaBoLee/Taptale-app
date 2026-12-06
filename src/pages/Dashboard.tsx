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

export async function loadPeriod(from: string, to: string) {
  const pos = await loadPosMonth(from, addDays(to, 1))
  const rows: Led[] = []
  for (let i = 0; ; i += 1000) { // บัญชีเก่ามีหลายพันแถว → ดึงทีละหน้า
    const { data } = await sb.from('ledger').select('entry_date, direction, amount, category, source, channel, invoice_to_hp, entity').gte('entry_date', from).lte('entry_date', to).neq('source', 'pos').order('id').range(i, i + 999)
    rows.push(...((data as Led[]) ?? []))
    if (!data || data.length < 1000) break
  }
  const ledger = rows.map((e) => ({ ...e, amount: Number(e.amount) }))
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

export function summarize(p: Awaited<ReturnType<typeof loadPeriod>>, view: View) {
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

const DAILY_MAX = 31
const f2 = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) // ตาราง: ไม่ใส่ ฿ ให้ทศนิยมตรงกัน
const kfmt = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : `${Math.round(v)}`)

/** การเติบโตรายเดือน 12 เดือนล่าสุด: รายรับ / รายจ่าย (แท่ง) + คงเหลือ (เส้น รายเดือนหรือสะสม) */
function Growth({ view }: { view: View }) {
  const { t, i18n } = useTranslation()
  const [data, setData] = useState<Awaited<ReturnType<typeof loadPeriod>> | null>(null)
  const [mode, setMode] = useState<'month' | 'cum' | 'bal'>('month')
  const [bal, setBal] = useState<Record<string, number>>({})
  useEffect(() => {
    let live = true
    const to = ymd(); const [y, m] = to.split('-').map(Number)
    loadPeriod(new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 10), to).then((d) => { if (live) setData(d) })
    return () => { live = false }
  }, [])
  const rows = useMemo(() => {
    if (!data) return []
    const [y, m] = ymd().split('-').map(Number)
    const out: { m: string; inc: number; exp: number; net: number; cum: number }[] = []
    let cum = 0
    for (let i = 11; i >= 0; i--) {
      const k = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)
      const s = summarize({ pos: { ...data.pos, days: data.pos.days.filter((d) => d.date.startsWith(k)) }, ledger: data.ledger.filter((e) => e.entry_date.startsWith(k)),
        prov: new Map([...data.prov].filter(([d]) => d.startsWith(k))) }, view)
      const inc = s.sales + s.otherInc
      if (!out.length && !inc && !s.expense) continue // ตัดเดือนว่างช่วงก่อนเปิดใช้
      cum += inc - s.expense
      out.push({ m: k, inc, exp: s.expense, net: inc - s.expense, cum })
    }
    return out
  }, [data, view])
  // เงินคงเหลือตามบัญชี ณ สิ้นเดือน (รวมเงินทุน/หนี้ ยอดยกมา และปรับยอด) — ทั้งร้าน
  useEffect(() => {
    if (mode !== 'bal' || !rows.length || rows.every((r) => bal[r.m] !== undefined)) return
    const today = ymd()
    Promise.all(rows.map(async (r) => {
      const [y, mo] = r.m.split('-').map(Number)
      const end = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)
      const { data: b } = await sb.rpc('book_balance', { p_date: end < today ? end : today })
      const x = (b ?? {}) as Record<string, number>
      return [r.m, Number(x.capital ?? 0) + Number(x.pos ?? 0) + Number(x.income ?? 0) - Number(x.expense ?? 0)] as const
    })).then((v) => setBal(Object.fromEntries(v)))
  }, [mode, rows, bal])
  const loc = i18n.language === 'th' ? 'th-TH' : i18n.language === 'my' ? 'my-MM' : 'en-GB'
  const mon = (k: string) => new Date(`${k}-15`).toLocaleDateString(loc, { month: 'short' })
  if (!data) return <Card><span className="text-[13px] font-semibold">{t('dash.growth')}</span><Loading /></Card>
  if (!rows.length) return null
  const val = (r: (typeof rows)[number]) => (mode === 'cum' ? r.cum : mode === 'bal' ? bal[r.m] ?? 0 : r.net)
  const lineLabel = t(mode === 'cum' ? 'dash.g_cum' : mode === 'bal' ? 'dash.g_bal' : 'dash.g_net')
  const line = rows.map(val)
  const hi = Math.max(1, ...rows.map((r) => Math.max(r.inc, r.exp)), ...line), lo = Math.min(0, ...line)
  const W = 320, H = 170, top = 10, bot = 22, n = rows.length, gw = W / n
  const yv = (v: number) => top + ((hi - v) / (hi - lo)) * (H - top - bot)
  const bw = Math.min(14, gw * 0.32)
  const pts = line.map((v, i) => `${gw * i + gw / 2},${yv(v)}`).join(' ')
  const totalInc = rows.reduce((a, r) => a + r.inc, 0), totalExp = rows.reduce((a, r) => a + r.exp, 0)
  return (
    <Card>
      <span className="text-[13px] font-semibold">{t('dash.growth')}</span>
      <span className="text-xs text-muted">{t('dash.g_hint')}</span>
      <Seg label={t('dash.g_line')} value={mode} onChange={setMode} options={[{ value: 'month', label: t('dash.g_net') }, { value: 'cum', label: t('dash.g_cum') }, { value: 'bal', label: t('dash.g_bal') }]} />
      {mode === 'bal' && <span className="text-[11px] text-muted">{t('dash.g_bal_hint')}</span>}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('dash.growth')}>
        {[hi, (hi + lo) / 2, lo].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
          <g key={v}><line x1={0} x2={W} y1={yv(v)} y2={yv(v)} stroke="var(--color-line)" strokeWidth={1} />
            <text x={2} y={yv(v) - 2} fontSize={8} fill="var(--color-muted)">{kfmt(v)}</text></g>
        ))}
        {lo < 0 && <line x1={0} x2={W} y1={yv(0)} y2={yv(0)} stroke="var(--color-ink2)" strokeWidth={1} />}
        {rows.map((r, i) => {
          const x = gw * i + gw / 2
          return (
            <g key={r.m}>
              <title>{`${mon(r.m)} · ${t('dash.g_income')} ${fmtMoney(r.inc)} · ${t('dash.g_expense')} ${fmtMoney(r.exp)} · ${t('dash.g_net')} ${fmtMoney(r.net)}`}</title>
              <rect x={x - bw - 1} y={yv(r.inc)} width={bw} height={Math.max(0, yv(0) - yv(r.inc))} rx={2} fill="var(--color-teal)" />
              <rect x={x + 1} y={yv(r.exp)} width={bw} height={Math.max(0, yv(0) - yv(r.exp))} rx={2} fill="var(--color-amber)" />
              <text x={x} y={H - 6} fontSize={9} textAnchor="middle" fill="var(--color-muted)">{mon(r.m)}</text>
            </g>
          )
        })}
        {n > 1 && <polyline points={pts} fill="none" stroke="var(--color-ink)" strokeWidth={2} />}
        {line.map((v, i) => <circle key={i} cx={gw * i + gw / 2} cy={yv(v)} r={2.5} fill={v < 0 ? 'var(--color-bad)' : 'var(--color-ink)'} />)}
      </svg>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-teal align-middle" />{t('dash.g_income')}</span>
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber align-middle" />{t('dash.g_expense')}</span>
        <span><i className="mr-1 inline-block h-0.5 w-3 bg-ink align-middle" />{lineLabel}</span>
      </div>
      <div className="grid grid-cols-[38px_minmax(0,1fr)_34px_minmax(0,1fr)_minmax(0,1fr)] gap-x-1.5 gap-y-1.5 text-[11px] leading-tight tabular-nums">
        <span className="text-muted">{t('dash.g_month')}</span><span className="text-right text-muted">{t('dash.g_income')}</span><span className="text-right text-muted">±%</span><span className="text-right text-muted">{t('dash.g_expense')}</span><span className="text-right text-muted">{lineLabel}</span>
        {rows.map((r, i) => {
          const p = i ? pct(r.inc, rows[i - 1].inc) : null
          const v = val(r)
          return (
            <div key={r.m} className="contents">
              <span className="whitespace-nowrap">{mon(r.m)} {r.m.slice(2, 4)}</span>
              <span className="text-right">{f2(r.inc)}</span>
              {p == null
                ? <span className="text-right text-muted" title={t('dash.g_first')}>●</span>
                : <span className={`text-right text-[10px] font-bold ${p >= 0 ? 'text-ok' : 'text-bad'}`}>{p >= 0 ? '▲' : '▼'}{Math.abs(p)}%</span>}
              <span className="text-right">{f2(r.exp)}</span>
              <b className={`text-right ${v < 0 ? 'text-bad' : ''}`}>{f2(v)}</b>
            </div>
          )
        })}
      </div>
      <span className="text-[11px] text-muted">{t('dash.g_pct_note')} · {t('dash.g_baht')}</span>
      <Row><span className="text-sm">{t('dash.g_total')}</span><b className={`tabular-nums ${totalInc - totalExp < 0 ? 'text-bad' : 'text-ok'}`} >{fmtMoney(totalInc - totalExp)}</b></Row>
    </Card>
  )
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
    const start = range.from < addDays(range.to, -(DAILY_MAX - 1)) ? addDays(range.to, -(DAILY_MAX - 1)) : range.from // กราฟรายวันไม่เกิน 31 วันล่าสุด
    for (let d = start; d <= range.to; d = addDays(d, 1)) {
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
              <div className="relative flex h-36 min-w-0 items-end gap-[3px] overflow-hidden pb-5" role="img" aria-label={t('dash.daily')}>
                <div className="absolute inset-x-0 border-t-[1.5px] border-dashed border-amberink" style={{ bottom: `calc(${(avg / max) * 100}% * 0.86 + 20px)` }}>
                  <span className="absolute -top-4 right-0 text-[10px] font-bold text-amberink">{t('dash.avg')} {fmtMoney(avg)}</span>
                </div>
                {chart.map((c, i) => (
                  <div key={c.date} className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={`${fmtDate(c.date)} ${fmtMoney(c.v)}`}>
                    <div className={`w-full rounded-t ${c.prov ? 'bg-amber' : i === chart.length - 1 ? 'bg-teal' : 'bg-tealbg'}`} style={{ height: `${(c.v / max) * 86}%`, minHeight: c.v ? 2 : 0 }} />
                    {(chart.length <= 14 || i % Math.ceil(chart.length / 10) === 0) && <span className="absolute -bottom-4 text-[9px] text-muted">{Number(c.date.slice(8))}</span>}
                  </div>
                ))}
              </div>
            ) : <Row><span>{fmtDate(range.from)}</span><b>{fmtMoney(chart[0]?.v ?? 0)}</b></Row>}
            {dayCount(range.from, range.to) > DAILY_MAX && <span className="text-[11px] text-muted">{t('dash.daily_last', { n: DAILY_MAX, a: fmtDate(chart[0]?.date), b: fmtDate(range.to) })}</span>}
            {chart.some((c) => c.prov) && <span className="text-[11px] text-muted"><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-amber" />{t('dash.prov_legend')}</span>}
          </Card>

          <Growth view={view} />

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
                <div key={k} className="grid grid-cols-[84px_minmax(0,1fr)_auto] items-center gap-2 text-sm tabular-nums">
                  <span>{t(`pos.cat_${k}`)}</span><div className="h-2.5 rounded bg-sand"><div className="h-2.5 rounded bg-teal" style={{ width: `${(v / catTotal) * 100}%` }} /></div><b className="text-right">{fmtMoney(v)}</b>
                </div>
              ))}
            </Card>
          )}

          <Card>
            <span className="text-[13px] font-semibold">{t('dash.expense_cat')}</span>
            {expCats.length === 0 ? <Empty>{t('common.none')}</Empty> : expCats.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[88px_minmax(0,1fr)_auto] items-center gap-2 text-sm tabular-nums">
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
