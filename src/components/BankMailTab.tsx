import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, ymd, fmtMoney, fmtDate, fmtDateTime } from '../lib/db'
import { closeIssues, closeTip, flowTip, inflows, matchTxns, missTip, moneyDate, payeeHist, type Bill, type CloseIn, type CloseIssue, type Inflow, type Led, type Sale, type Tx, type TxResult } from '../lib/bankRecon'
import { CLOSE_SALES_FROM } from '../../supabase/functions/account-sync/logic'
import { Button, Card, Empty, Field, Msg, Pill, Row, inputCls } from './ui'

/** ต่างไม่เกินนี้ถือว่าตรง (บาท) */
const TOL = 100
interface Last { at: string; ok: boolean; error?: string; found?: number; added?: number; other?: number; unread?: number; scb?: number }

/** ข้อมูล + ผลเทียบธนาคาร ใช้ทั้งการ์ดสรุปในหน้าบัญชีและหน้ารายงาน */
export function useBankRecon() {
  const [txs, setTxs] = useState<Tx[]>([])
  const [led, setLed] = useState<Led[]>([])
  const [sales, setSales] = useState<Sale[]>([])
  const [closes, setCloses] = useState<CloseIn[]>([])
  const [bills, setBills] = useState<Bill[]>([])
  const [okKeys, setOkKeys] = useState<Set<string>>(new Set())
  const [last, setLast] = useState<Last | null>(null)
  const [ready, setReady] = useState(false)

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 45 * 864e5).toISOString()
    const [tx, lg, cl, fx, rk, la, pb] = await Promise.all([
      sb.from('bank_txns').select('*').gte('occurred_at', since).order('occurred_at', { ascending: false }).limit(500),
      sb.from('ledger').select('id,entry_date,paid_on,amount,vendor,description,category,channel,doc_no,reimbursed_at,reimbursed_channel,invoice_to_hp').eq('direction', 'expense').neq('source', 'pos')
        .gte('entry_date', ymd(new Date(Date.now() - 90 * 864e5))).order('entry_date', { ascending: false }).limit(1000),
      sb.from('shift_closes').select('id,profile_id,closed_at,shift_code,bill_total,pay_qr,pay_cash,pay_card,profiles!shift_closes_profile_id_fkey(display_name)').gte('closed_at', `${CLOSE_SALES_FROM}T06:00:00+07:00`).gte('closed_at', since).order('closed_at', { ascending: false }).limit(500),
      sb.from('payment_fixes').select('shift_close_id,amount,recorded_as,actual').gte('created_at', since),
      sb.from('recon_ok').select('key'),
      sb.from('app_settings').select('value').eq('key', 'bank_mail_last').maybeSingle(),
      // บิล POS ใช้เป็นหลักฐานหาสาเหตุเท่านั้น ไม่นับเป็นยอดขาย
      sb.from('pos_bills').select('sold_at,pay_kind,received').gte('sold_at', since).order('sold_at', { ascending: false }).limit(1000),
    ])
    const fixes = (fx.data ?? []) as { shift_close_id: string | null; amount: number; recorded_as: string; actual: string }[]
    const cs = ((cl.data ?? []) as unknown as (CloseIn & { profiles?: { display_name: string } | null })[]).map((c) => ({ ...c, who: c.profiles?.display_name ?? '–', fixes: fixes.filter((f) => f.shift_close_id === c.id).map((f) => ({ ...f, amount: Number(f.amount) })) }))
    setTxs((tx.data ?? []) as Tx[])
    setLed(((lg.data ?? []) as Led[]).map((l) => ({ ...l, amount: Number(l.amount) })))
    setCloses(cs)
    // ยอดโอนจริงของแต่ละกะ = ที่ POS พิมพ์ ± ช่องทางที่กดผิด
    setSales(cs.filter((c) => c.pay_qr != null).map((c) => ({ at: c.closed_at, amount: Number(c.pay_qr) + fixes.filter((f) => f.shift_close_id === c.id).reduce((n, f) => n + (f.actual === 'qr' ? Number(f.amount) : 0) - (f.recorded_as === 'qr' ? Number(f.amount) : 0), 0) })))
    setOkKeys(new Set(((rk.data ?? []) as { key: string }[]).map((x) => x.key)))
    setLast((la.data as { value: Last } | null)?.value ?? null)
    setBills(((pb.data ?? []) as { sold_at: string; pay_kind: Bill['kind']; received: number }[]).map((b) => ({ at: b.sold_at, kind: b.pay_kind, amount: Number(b.received) })))
    setReady(true)
  }, [])
  useEffect(() => { load() }, [load])

  const view = useMemo(() => {
    const m = matchTxns(txs, led)
    // เงินขายแบบโอนเข้าบัญชีห้างบัญชีเดียว
    const flows = inflows(txs.filter((x) => x.acct.startsWith('KBank ห้าง')), sales)
    const flowBad = flows.filter((f) => Math.abs(f.diff) > TOL && !okKeys.has(f.key))
    const closeBad = closeIssues(closes).filter((x) => !okKeys.has(`close:${x.c.id}`))
    const noMail = m.noMail.filter((l) => !okKeys.has(`led:${l.id}`))
    return { ...m, flows, flowBad, closeBad, noMail, issues: m.missing.length + flowBad.length + closeBad.length }
  }, [txs, led, sales, closes, okKeys])
  return { ...view, led, closes, bills, last, ready, load }
}
export type Recon = ReturnType<typeof useBankRecon>

/** แถบในหน้าบัญชี: มีเรื่องต้องตรวจกี่เรื่อง → เปิดรายงาน */
export function BankAlert({ r, onOpen }: { r: Recon; onOpen: () => void }) {
  const { t } = useTranslation()
  if (!r.ready || !r.issues) return null
  return (
    <button type="button" onClick={onOpen} className="flex min-h-12 items-center justify-between gap-2 rounded-[18px] bg-amberbg px-4 py-3 text-left">
      <span className="flex flex-col"><b className="text-[15px] text-amberink">{t('bank.alert', { n: r.issues })}</b>
        <span className="text-xs text-ink2">{t('bank.alert_sub', { a: r.missing.length, b: r.flowBad.length, c: r.closeBad.length })}</span></span>
      <span className="shrink-0 text-sm font-bold text-amberink">{t('bank.open')}</span>
    </button>
  )
}

/** กล่องคำแนะนำ: ระบบคิดว่าเกิดจากอะไร + ควรกดอะไร */
const Tip = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation()
  return <span className="rounded-xl bg-tealbg px-3 py-2 text-xs leading-relaxed text-tealink"><b>{t('bank.tip')}</b> {children}</span>
}

function MissingRow({ x, led, onDone }: { x: TxResult; led: Led[]; onDone: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(false)
  const { tx } = x
  const day = ymd(new Date(tx.occurred_at)), total = Number(tx.amount) + Number(tx.fee)
  const hist = payeeHist(tx.payee, led)[0]
  const tip = missTip(x, led)
  const finish = async (status: Tx['status'], ledger_id: string | null) => {
    const { error } = await sb.from('bank_txns').update({ status, ledger_id }).eq('id', tx.id)
    setErr(!!error); setBusy(false); if (!error) onDone()
  }
  const link = async (l: Led) => {
    setBusy(true)
    const { error } = await sb.from('ledger').update({ channel: 'transfer', paid_on: day, needs_check: null }).eq('id', l.id).is('channel', null)
    if (error) { setErr(true); setBusy(false); return }
    await finish('posted', l.id)
  }
  // โอนคืนหุ้นส่วนที่สำรองจ่าย → ปิดรายการค้างคืน ไม่ลงรายจ่ายซ้ำ
  const repay = async (ids: string[]) => {
    setBusy(true)
    const { data: u } = await sb.auth.getUser()
    const { error } = await sb.from('ledger').update({ reimbursed_at: tx.occurred_at, reimbursed_by: u.user?.id ?? null, reimbursed_channel: 'transfer' }).in('id', ids).is('reimbursed_at', null)
    if (error) { setErr(true); setBusy(false); return }
    await finish('posted', ids[0])
  }
  const create = async () => {
    setBusy(true)
    const { data, error } = await sb.from('ledger').insert({
      entry_date: day, paid_on: day, direction: 'expense', amount: total, category: hist?.category ?? 'other', vendor: hist?.vendor ?? tx.payee, doc_no: tx.ref_no,
      description: t('bank.desc', { a: tx.acct }), source: 'manual', channel: 'transfer', invoice_to_hp: false, needs_check: t('bank.check'),
    }).select('id').single()
    if (error || !data) { setErr(true); setBusy(false); return }
    await finish('posted', (data as { id: string }).id)
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-field p-3 text-sm">
      <Row><b className="min-w-0">{tx.payee || '–'}</b><b className="shrink-0 tabular-nums">−{fmtMoney(total)}</b></Row>
      <span className="text-xs text-muted">{fmtDateTime(tx.occurred_at)} · {tx.acct}</span>
      <Tip>{t(`bank.m_${tip.k}`, { n: tip.n, l: tip.list, c: tip.cat ? t(`acct.c_${tip.cat}`, { defaultValue: tip.cat }) : '' })}</Tip>
      {tip.k === 'owed' && <Button small variant="primary" disabled={busy} onClick={() => repay(tip.ids!)}>{t('bank.do_owed')}</Button>}
      {x.near.slice(0, 3).map((l) => <Button key={l.id} small variant="primary" disabled={busy} onClick={() => link(l)}>{t('bank.link', { v: l.vendor || l.description || '–', d: fmtDate(l.entry_date) })}</Button>)}
      {err && <Msg msg={{ ok: false, text: t('common.save_failed') }} />}
      <div className="grid grid-cols-2 gap-2">
        <Button small variant={x.near.length || tip.k === 'owed' ? 'ghost' : 'primary'} disabled={busy} onClick={create}>{t('bank.create')}</Button>
        <Button small disabled={busy} onClick={() => { setBusy(true); finish('ignored', null) }}>{t('bank.ignore')}</Button>
      </div>
    </div>
  )
}

/** กด "ตรวจแล้ว" → ไม่ขึ้นอีก */
function Checked({ k, onDone }: { k: string; onDone: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  return <Button small disabled={busy} onClick={async () => { setBusy(true); await sb.from('recon_ok').upsert({ key: k }, { onConflict: 'key' }); setBusy(false); onDone() }}>{t('acct.mark_checked')}</Button>
}

/** ปรับยอดคงเหลือตามบัญชีให้เท่าธนาคาร + บันทึกว่ายอดผิดพลาด (กดสองครั้งกันพลาด) */
function Adjust({ f, label, onDone }: { f: Inflow; label: string; onDone: () => void }) {
  const { t } = useTranslation()
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const amt = `${f.diff > 0 ? '+' : ''}${fmtMoney(f.diff)}`
  const go = async () => {
    if (!sure) { setSure(true); return }
    setBusy(true)
    const note = t('bank.adjust_note', { d: label, b: fmtMoney(f.bank), a: fmtMoney(f.app) })
    // ลงคีย์ก่อน (insert) → กดพร้อมกันสองคนไม่ปรับซ้ำ
    const { error } = await sb.from('recon_ok').insert({ key: f.key, note: `${note} · ${amt}` })
    if (!error) { const { error: e2 } = await sb.from('capital_moves').insert({ move_date: f.days[1], kind: 'adjust', amount: f.diff, note }); if (e2) await sb.from('recon_ok').delete().eq('key', f.key) }
    setBusy(false); setSure(false); onDone()
  }
  return <Button small variant="primary" disabled={busy} onClick={go}>{sure ? t('bank.adjust_sure', { a: amt }) : t('bank.adjust')}</Button>
}

function CloseRow({ x, r, onDone }: { x: CloseIssue; r: Recon; onDone: () => void }) {
  const { t } = useTranslation()
  const { c } = x
  const s = (n: number | null) => (n == null ? '' : String(Number(n)))
  const [f, setF] = useState<{ total: string; qr: string; cash: string; card: string } | null>(null)
  const [err, setErr] = useState(false)
  const total = Number(f ? f.total || 0 : c.bill_total ?? 0)
  const sum = f ? Number(f.qr || 0) + Number(f.cash || 0) + Number(f.card || 0) : 0
  const tip = closeTip(x, r.closes, r.bills)
  const save = async (v = f) => {
    if (!v) return
    // เก็บค่าเดิมไว้ใน recon_ok ก่อนแก้
    const { error: e1 } = await sb.from('recon_ok').upsert({ key: `close:${c.id}`, note: `${t('bank.was')} ${s(c.bill_total) || '-'} = ${s(c.pay_qr) || '-'} / ${s(c.pay_cash) || '-'} / ${s(c.pay_card) || '-'}` }, { onConflict: 'key' })
    const { error } = e1 ? { error: e1 } : await sb.from('shift_closes').update({ bill_total: Number(v.total || 0), pay_qr: Number(v.qr || 0), pay_cash: Number(v.cash || 0), pay_card: Number(v.card || 0) }).eq('id', c.id)
    if (error) setErr(true); else onDone()
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-field p-3 text-sm">
      <Row><b>{c.who} · {t('clock.shift')} {c.shift_code ?? '–'}</b><b className="tabular-nums text-bad">{x.twice ? '' : x.sum == null ? t('bank.no_split') : `${x.diff > 0 ? '+' : ''}${fmtMoney(x.diff)}`}</b></Row>
      <span className="text-xs text-muted">{fmtDateTime(c.closed_at)} · {t('bank.close_line', { b: fmtMoney(total), s: x.sum == null ? '–' : fmtMoney(x.sum) })}</span>
      {x.sum != null && <span className="text-xs text-ink2">{t('close.pay_qr')} {fmtMoney(Number(c.pay_qr))} · {t('close.pay_cash')} {fmtMoney(Number(c.pay_cash))} · {t('close.pay_card')} {fmtMoney(Number(c.pay_card))}</span>}
      {x.twice && <span className="text-xs font-semibold text-bad">{t('bank.twice', { l: (c.fixes ?? []).map((y) => `${t(`fix.p_${y.recorded_as}`)} → ${t(`fix.p_${y.actual}`)} ${fmtMoney(y.amount)}`).join(', ') })}</span>}
      {!f && <Tip>{tip ? t(`bank.c_${tip.k}`, { t: fmtMoney(tip.to.total), q: fmtMoney(tip.to.qr), c: fmtMoney(tip.to.cash), k: fmtMoney(tip.to.card) }) : t('bank.c_none')}</Tip>}
      {!f && tip && <Button small variant="primary" onClick={() => save({ total: String(tip.to.total), qr: String(tip.to.qr), cash: String(tip.to.cash), card: String(tip.to.card) })}>{t('bank.do_tip')}</Button>}
      {!f && err && <Msg msg={{ ok: false, text: t('common.save_failed') }} />}
      {f ? (
        <>
          <Field label={t('close.bill_total')}><input className={inputCls} inputMode="decimal" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></Field>
          <div className="grid grid-cols-3 gap-2">
            {(['qr', 'cash', 'card'] as const).map((k) => <Field key={k} label={t(`close.pay_${k}`)}><input className={inputCls} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}
          </div>
          <span className={`text-xs font-semibold ${Math.abs(sum - total) <= 1 ? 'text-ok' : 'text-bad'}`}>{t('bank.close_line', { b: fmtMoney(total), s: fmtMoney(sum) })}</span>
          {err && <Msg msg={{ ok: false, text: t('common.save_failed') }} />}
          <div className="grid grid-cols-2 gap-2"><Button small onClick={() => setF(null)}>{t('common.back')}</Button><Button small variant="primary" disabled={Math.abs(sum - total) > 1} onClick={() => save()}>{t('common.save')}</Button></div>
        </>
      ) : <div className="grid grid-cols-2 gap-2"><Button small variant={tip ? 'ghost' : 'primary'} onClick={() => setF({ total: s(c.bill_total), qr: s(c.pay_qr), cash: s(c.pay_cash), card: s(c.pay_card) })}>{t('bank.fix_close')}</Button><Checked k={`close:${c.id}`} onDone={onDone} /></div>}
    </div>
  )
}

const Head = ({ title, n, hint }: { title: string; n: number; hint?: string }) => (
  <div className="flex flex-col gap-0.5"><Row><span className="text-[15px] font-bold">{title}</span><Pill tone={n ? 'warn' : 'ok'}>{n || '✓'}</Pill></Row>{hint && <span className="text-xs text-muted">{hint}</span>}</div>
)
const more = 'flex min-h-11 cursor-pointer items-center text-sm font-semibold text-ink2'

export function BankMailTab({ r, onDone }: { r: Recon; onDone: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const done = () => { r.load(); onDone() }
  const errText = (e?: string) => (e === 'not_configured' || e === 'login_failed' ? t(`bank.e_${e}`) : t('bank.failed', { e: e ?? '' }))
  const pull = async () => {
    setBusy(true); setMsg(null)
    const { data, error } = await sb.functions.invoke('bank-mail', { body: {} })
    const x = data as Last | null
    setMsg(error || !x ? { ok: false, text: errText(error?.message) } : x.ok ? { ok: true, text: t('bank.pulled', { n: x.added ?? 0 }) } : { ok: false, text: errText(x.error) })
    await r.load(); setBusy(false)
  }
  const days = (d: [string, string]) => (d[0] >= d[1] ? fmtDate(d[0]) : `${fmtDate(d[0])} – ${fmtDate(d[1])}`)
  const ledRow = (l: Led) => <span className="min-w-0"><span className="block truncate">{l.vendor || l.description || '–'}</span><span className="text-xs text-muted">{fmtDate(moneyDate(l) ?? l.entry_date)}</span>{l.description?.startsWith('บิลประจำ') && <span className="block text-xs text-warn">{t('bank.n_recurring')}</span>}</span>
  return (
    <>
      <Card>
        <span className="text-[15px] font-bold">{t('bank.title')}</span>
        <span className="text-xs text-muted">{t('bank.hint')}</span>
        {r.last && <span className={`text-xs font-semibold ${r.last.ok ? 'text-tealink' : 'text-bad'}`}>{t('bank.last', { at: fmtDateTime(r.last.at) })}{r.last.ok ? ` · ${t('bank.last_ok', { n: r.last.added ?? 0 })}` : ` · ${errText(r.last.error)}`}</span>}
        <Msg msg={msg} />
        <Button variant="primary" onClick={pull} disabled={busy}>{busy ? t('bank.busy') : t('bank.pull')}</Button>
      </Card>

      <Card>
        <Head title={t('bank.s_missing')} n={r.missing.length} hint={t('bank.s_missing_hint')} />
        {r.missing.map((x) => <MissingRow key={x.tx.id} x={x} led={r.led} onDone={done} />)}
        {r.ok.length > 0 && (
          <details><summary className={more}>{t('bank.s_ok', { n: r.ok.length })}</summary>
            {r.ok.map(({ tx, ledgers }) => <Row key={tx.id} className="border-t border-line py-1.5"><span className="min-w-0"><span className="block truncate">✓ {tx.payee}</span><span className="block truncate text-xs text-muted">{fmtDateTime(tx.occurred_at)} → {ledgers.map((l) => l.vendor || l.description).join(' + ')}</span></span><span className="shrink-0 tabular-nums">{fmtMoney(Number(tx.amount) + Number(tx.fee))}</span></Row>)}
          </details>
        )}
      </Card>

      <Card>
        <Head title={t('bank.s_in')} n={r.flowBad.length} hint={t('bank.s_in_hint', { n: TOL })} />
        {r.flows.length === 0 && <Empty>{t('bank.none')}</Empty>}
        {r.flows.map((f) => {
          const bad = r.flowBad.includes(f)
          const tip = bad ? flowTip(f, r.bills, r.closes) : null
          return (
            <div key={f.key} className="flex flex-col gap-1 border-t border-line pt-2 text-sm tabular-nums">
              <Row><b>{days(f.days)}</b><b className={bad ? 'text-bad' : 'text-ok'}>{f.diff > 0 ? '+' : ''}{fmtMoney(f.diff)}</b></Row>
              <span className="text-xs text-muted">{t('bank.in_line', { b: fmtMoney(f.bank), a: fmtMoney(f.app) })}</span>
              {bad && <Tip>{tip ? t(`bank.f_${tip.k}`, { a: fmtMoney(Math.abs(tip.amount)), b: tip.bills, w: tip.who }) : t(f.diff < 0 ? 'bank.in_less' : 'bank.in_more')}</Tip>}
              {bad && <div className="grid grid-cols-2 gap-2"><Adjust f={f} label={days(f.days)} onDone={done} /><Checked k={f.key} onDone={done} /></div>}
            </div>
          )
        })}
      </Card>

      <Card>
        <Head title={t('bank.s_close')} n={r.closeBad.length} hint={t('bank.s_close_hint')} />
        {r.closeBad.map((x) => <CloseRow key={x.c.id} x={x} r={r} onDone={done} />)}
      </Card>

      {r.noMail.length > 0 && (
        <Card>
          <details><summary className={more}>{t('bank.s_nomail', { n: r.noMail.length })}</summary>
            <span className="text-xs text-muted">{t('bank.s_nomail_hint')}</span>
            {r.noMail.map((l) => <Row key={l.id} className="border-t border-line py-1.5">{ledRow(l)}<span className="flex shrink-0 items-center gap-2 tabular-nums">{fmtMoney(l.amount)}<Checked k={`led:${l.id}`} onDone={done} /></span></Row>)}
          </details>
        </Card>
      )}
    </>
  )
}
