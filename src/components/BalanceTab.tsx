import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, ymd, fmtMoney, fmtDate } from '../lib/db'
import { Button, Card, Empty, Field, Msg, Row, inputCls } from './ui'
import { Group } from './Group'

const RESERVE_PREFIX = 'KBank วิชัย'

type Kind = 'opening' | 'owner_in' | 'repay' | 'owner_out' | 'adjust'
interface Move { id: string; move_date: string; kind: Kind; amount: number; person: string | null; note: string | null; evidence_url: string | null }
interface Check { id: string; check_date: string; account: string; amount: number; note: string | null; created_at: string }
interface Book { capital: number; pos: number; income: number; expense: number }

const KINDS: Kind[] = ['opening', 'owner_in', 'repay', 'owner_out', 'adjust']
/** ผลต่อเงินคงเหลือ: คืนหนี้/ถอน = ลด · ปรับยอด = ตามเครื่องหมาย */
export const moveSigned = (m: { kind: Kind; amount: number }) => (m.kind === 'repay' || m.kind === 'owner_out' ? -Number(m.amount) : Number(m.amount))
const total = (b: Book | null) => (b ? Number(b.capital) + Number(b.pos) + Number(b.income) - Number(b.expense) : 0)

/** บัญชี → เงิน: สรุปเห็นทั้งหมดด้านบน (ยอดตามบัญชี · เงินอยู่ที่ไหน · เงินสดเดือนนี้) แล้วเลือกทำในหัวข้อพับด้านล่าง */
export function BalanceTab({ drawer, holders, children }: { drawer: { amount: number; at: string } | null; holders: { id: string; name: string; amount: number }[]; children: (actions: ReactNode) => ReactNode }) {
  const { t } = useTranslation()
  const [date, setDate] = useState(ymd())
  const [book, setBook] = useState<Book | null>(null)
  const [moves, setMoves] = useState<Move[]>([])
  const [checks, setChecks] = useState<Check[]>([])
  const [accounts, setAccounts] = useState<string[]>([])
  const [actual, setActual] = useState<Record<string, string>>({})
  const [nm, setNm] = useState({ move_date: ymd(), kind: 'owner_in' as Kind, amount: '', person: '', note: '' })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [{ data: b }, { data: mv }, { data: ck }, { data: ac }] = await Promise.all([
      sb.rpc('book_balance', { p_date: date }),
      sb.from('capital_moves').select('*').order('move_date', { ascending: false }).limit(200),
      sb.from('balance_checks').select('*').order('check_date', { ascending: false }).limit(200),
      sb.from('app_settings').select('value').eq('key', 'money_accounts').maybeSingle(),
    ])
    setBook((b as Book | null) ?? null)
    setMoves(((mv as Move[] | null) ?? []).map((m) => ({ ...m, amount: Number(m.amount) })))
    setChecks(((ck as Check[] | null) ?? []).map((c) => ({ ...c, amount: Number(c.amount) })))
    setAccounts(((ac as { value: string[] } | null)?.value ?? []) as string[])
  }, [date])
  useEffect(() => { load() }, [load])

  const bookTotal = total(book)
  const reserveAcct = accounts.find((a) => a.startsWith(RESERVE_PREFIX))
  const reserveActual = reserveAcct && actual[reserveAcct] !== undefined && actual[reserveAcct] !== '' ? Number(actual[reserveAcct]) || 0 : null
  const actualTotal = accounts.reduce((n, a) => n + (Number(actual[a]) || 0), 0)
  const filled = accounts.some((a) => actual[a] !== undefined && actual[a] !== '')
  const diff = Math.round((actualTotal - bookTotal) * 100) / 100

  // บันทึกแบบเพิ่มต่อท้าย: ยอดของบัญชีในวันหนึ่ง = แถวล่าสุดของ (วัน, บัญชี)
  const latest = useMemo(() => {
    const m = new Map<string, Check>()
    for (const c of [...checks].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) m.set(`${c.check_date}|${c.account}`, c)
    return [...m.values()]
  }, [checks])
  const history = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of latest) m.set(c.check_date, (m.get(c.check_date) ?? 0) + c.amount)
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
  }, [checks])

  const saveChecks = async (andAdjust: boolean) => {
    setBusy(true); setMsg(null)
    const rows = accounts.filter((a) => actual[a] !== undefined && actual[a] !== '').map((a) => ({ check_date: date, account: a, amount: Number(actual[a]) || 0 }))
    let { error } = await sb.from('balance_checks').insert(rows)
    if (!error && andAdjust && Math.abs(diff) >= 0.01) {
      ({ error } = await sb.from('capital_moves').insert({ move_date: date, kind: 'adjust', amount: diff, note: t('bal.adjust_note', { a: fmtMoney(actualTotal), b: fmtMoney(bookTotal) }) }))
    }
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    setBusy(false); load()
  }
  const addMove = async () => {
    const amount = Number(nm.amount)
    if (!amount || (nm.kind !== 'adjust' && amount <= 0)) return
    setBusy(true)
    const { error } = await sb.from('capital_moves').insert({ move_date: nm.move_date, kind: nm.kind, amount, person: nm.person || null, note: nm.note || null })
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    if (!error) setNm({ ...nm, amount: '', person: '', note: '' })
    setBusy(false); load()
  }
  const loadLast = (d: string) => {
    const v: Record<string, string> = {}
    for (const c of latest.filter((x) => x.check_date === d)) v[c.account] = String(c.amount)
    setActual(v)
  }

  const banks = accounts.filter((x) => !x.includes('ลิ้นชัก') && !x.includes('เจ้าของถือ'))
  const lastOf = (acct: string) => latest.filter((c) => c.account === acct).sort((x, y) => y.check_date.localeCompare(x.check_date))[0]
  const where = (name: string, sub: string, v: number | null) => (
    <Row key={name} className="border-b border-line py-1.5 last:border-0">
      <span className="flex min-w-0 flex-col"><span className="text-sm">{name}</span>{sub && <span className="text-[11px] text-muted">{sub}</span>}</span>
      <b className={`shrink-0 tabular-nums ${v != null && v < 0 ? 'text-bad' : ''}`}>{v == null ? '–' : fmtMoney(v)}</b>
    </Row>
  )
  const part = (label: string, v: string) => <span className="flex flex-col"><span className="text-[11px] text-herosub">{label}</span><b className="text-sm">{v}</b></span>

  return (
    <>
      <Card tone="dark">
        <span className="text-herosub">{t('bal.title')}</span>
        <b className={`text-3xl tabular-nums ${bookTotal < 0 ? 'text-bad' : 'text-amber'}`}>{book ? fmtMoney(bookTotal) : '…'}</b>
        {book && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 tabular-nums">
            {part(t('bal.capital'), fmtMoney(Number(book.capital)))}
            {part(t('bal.pos'), `+${fmtMoney(Number(book.pos))}`)}
            {part(t('bal.income'), `+${fmtMoney(Number(book.income))}`)}
            {part(t('bal.expense'), `−${fmtMoney(Number(book.expense))}`)}
          </div>
        )}
        <label className="flex items-center justify-between gap-2 text-xs text-herosub">{t('bal.as_of')}
          <input type="date" className="min-h-11 rounded-lg bg-white px-2 text-sm text-ink" value={date} max={ymd()} onChange={(e) => setDate(e.target.value || ymd())} />
        </label>
      </Card>

      <Card>
        <span className="text-[15px] font-semibold">{t('bal.where')}</span>
        <div className="flex flex-col">
          {banks.map((x) => { const c = lastOf(x); return where(x.startsWith(RESERVE_PREFIX) ? `${x} · ${t('bal.reserve_tag')}` : x, c ? t('bal.checked_on', { d: fmtDate(c.check_date) }) : t('bal.never'), c ? c.amount : null) })}
          {where(t('acct.cash_drawer_now'), drawer ? t('bal.closed_on', { d: fmtDate(ymd(new Date(drawer.at))) }) : '', drawer ? drawer.amount : null)}
          {holders.map((h) => where(t('bal.held_by', { n: h.name }), '', h.amount))}
        </div>
      </Card>

      {children(<>
      <Group title={t('bal.g_check')}>
        <span className="text-[13px] font-semibold">{t('bal.check_title', { d: fmtDate(date) })}</span>
        <span className="text-xs text-muted">{t('bal.check_hint')}</span>
        {accounts.map((a) => (
          <Field key={a} label={a.startsWith(RESERVE_PREFIX) ? `${a} · ${t('bal.reserve_tag')}` : a}><input className={inputCls} inputMode="decimal" value={actual[a] ?? ''} onChange={(e) => setActual({ ...actual, [a]: e.target.value })} /></Field>
        ))}
        {reserveActual !== null && (
          <div className="flex flex-col gap-1 rounded-xl bg-paper p-2.5 text-sm tabular-nums">
            <Row><span>{t('bal.reserve')}</span><b>{fmtMoney(reserveActual)}</b></Row>
            <span className="text-xs text-muted">{t('bal.reserve_hint')}</span>
          </div>
        )}
        {filled && (
          <div className="flex flex-col gap-1 rounded-xl bg-paper p-2.5 text-sm tabular-nums">
            <Row><span>{t('bal.actual')}</span><b>{fmtMoney(actualTotal)}</b></Row>
            <Row><span>{t('bal.book')}</span><span>{fmtMoney(bookTotal)}</span></Row>
            <Row><span>{t('bal.diff')}</span><b className={Math.abs(diff) < 0.01 ? 'text-ok' : 'text-bad'}>{diff > 0 ? '+' : ''}{fmtMoney(diff)}</b></Row>
            {Math.abs(diff) >= 0.01 && <span className="text-xs text-muted">{t(diff < 0 ? 'bal.diff_less' : 'bal.diff_more')}</span>}
          </div>
        )}
        <Msg msg={msg} />
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy || !filled} onClick={() => saveChecks(false)}>{t('bal.save_only')}</Button>
          <Button variant="primary" disabled={busy || !filled || Math.abs(diff) < 0.01} onClick={() => saveChecks(true)}>{t('bal.save_adjust')}</Button>
        </div>
        <span className="text-xs text-muted">{t('bal.adjust_hint')}</span>
        {history.length > 0 && (
          <>
            <span className="pt-2 text-[13px] font-semibold">{t('bal.history')}</span>
            {history.map(([d, v]) => (
              <Row key={d}>
                <button type="button" className="min-h-11 text-left text-sm underline" onClick={() => { setDate(d); loadLast(d) }}>{fmtDate(d)}</button>
                <span className="text-sm tabular-nums">{fmtMoney(v)}</span>
              </Row>
            ))}
          </>
        )}
      </Group>

      <Group title={t('bal.moves')} n={moves.length || undefined}>
        <span className="text-xs text-muted">{t('bal.moves_hint')}</span>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('bal.date')}><input type="date" className={inputCls} value={nm.move_date} onChange={(e) => setNm({ ...nm, move_date: e.target.value })} /></Field>
          <Field label={t('bal.kind')}>
            <select className={inputCls} value={nm.kind} onChange={(e) => setNm({ ...nm, kind: e.target.value as Kind })}>
              {KINDS.map((k) => <option key={k} value={k}>{t(`bal.k_${k}`)}</option>)}
            </select>
          </Field>
          <Field label={nm.kind === 'adjust' ? t('bal.amount_signed') : t('bal.amount')}><input className={inputCls} inputMode="decimal" value={nm.amount} onChange={(e) => setNm({ ...nm, amount: e.target.value })} /></Field>
          <Field label={t('bal.person')}><input className={inputCls} value={nm.person} onChange={(e) => setNm({ ...nm, person: e.target.value })} /></Field>
        </div>
        <Field label={t('bal.note')}><input className={inputCls} value={nm.note} onChange={(e) => setNm({ ...nm, note: e.target.value })} /></Field>
        <Button disabled={busy || !Number(nm.amount)} onClick={addMove}>{t('bal.add')}</Button>
        {moves.length === 0 ? <Empty>{t('common.none')}</Empty> : moves.map((m) => {
          const v = moveSigned(m)
          return (
            <div key={m.id} className="flex flex-col border-b border-line py-1.5 last:border-0">
              <Row>
                <span className="min-w-0 text-sm">{fmtDate(m.move_date)} · {t(`bal.k_${m.kind}`)}{m.person ? ` · ${m.person}` : ''}</span>
                <b className={`shrink-0 tabular-nums ${v < 0 ? 'text-bad' : 'text-ok'}`}>{v > 0 ? '+' : ''}{fmtMoney(v)}</b>
              </Row>
              {m.note && <span className="text-xs text-muted">{m.note}</span>}
              {m.evidence_url && <a href={m.evidence_url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center text-xs font-semibold text-tealink underline">{t('acct.evidence')}</a>}
            </div>
          )
        })}
      </Group>
      </>)}
    </>
  )
}
