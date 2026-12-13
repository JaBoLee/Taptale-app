import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { sb, ymd, addDays, fmtMoney, fmtDateTime, fmtTime, loadSettings, loadMembers, type Member } from '../lib/db'
import { Button, Card, Field, Msg, Page, Pill, Row, inputCls } from '../components/ui'
import { loadPosMonth } from '../components/PosTab'
import OwnerDuties from '../components/OwnerDuties'
import { useAuth } from '../lib/auth'

interface Close { id: string; profile_id: string; work_date: string; shift_code: string | null; bill_count: number | null; bill_total: number | null; cash_open: number; cash_close: number; closed_at: string; cash_reviewed_at?: string | null }
interface Move { direction: 'in' | 'out'; amount: number; reason: string; created_at: string }
interface Issue { cur: Close; prev: Close; diff: number; adj: number; moves: Move[]; missing: string[] }
interface PayFix { id: string; work_date: string; shift_code: string | null; bill_no: string | null; amount: number; recorded_as: string; actual: string; note: string | null; created_by: string; created_at: string }

/** บิลประจำ: วันครบกำหนด + วิธีหาว่าเดือนนี้ลงแล้วหรือยัง (ชื่อผู้รับ/หมวด) */
const DUE = [
  { k: 'rent', day: 5, vendor: null, cat: 'rent' },
  { k: 'elec', day: 15, vendor: '%ไฟฟ้า%', cat: null },
  { k: 'water', day: 15, vendor: '%ประปา%', cat: null },
  { k: 'net', day: 15, vendor: '%ADVANCED MPAY%', cat: null },
] as const

export default function OwnerHome() {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const [issues, setIssues] = useState<Issue[]>([])
  const [gAuth, setGAuth] = useState(false)
  const [inside, setInside] = useState<{ name: string; at: string }[]>([])
  const [counts, setCounts] = useState({ receipts: 0, leaves: 0, pending: 0, mixed: 0, mismatch: 0, fixes: 0, unpaid: 0, owed: 0, kegCost: 0 })
  const [owners, setOwners] = useState<Member[]>([])
  const [due, setDue] = useState<string[]>([])
  useEffect(() => {
    // เตือนจ่ายบิล: ค่าเช่าตั้งแต่วันที่ 5 · น้ำ ไฟ เน็ต ตั้งแต่วันที่ 15 จนกว่าจะลงรายจ่ายของเดือนนี้
    const d = ymd(), day = Number(d.slice(8, 10)), m0 = d.slice(0, 8) + '01'
    const list = DUE.filter((b) => day >= b.day)
    if (!list.length) return
    Promise.all(list.map((b) => {
      let q = sb.from('ledger').select('id', { count: 'exact', head: true }).eq('direction', 'expense').gte('entry_date', m0)
      q = b.vendor ? q.ilike('vendor', b.vendor) : q.eq('category', b.cat!)
      return q.then(({ count }) => (count ? null : b.k))
    })).then((ks) => setDue(ks.filter(Boolean) as string[]))
  }, [])
  const [keep, setKeep] = useState<{ open: boolean; amount: string; holder: string; busy: boolean; msg: { ok: boolean; text: string } | null }>({ open: false, amount: '', holder: '', busy: false, msg: null })
  /** เจ้าของนำเงินจากลิ้นชักไปเก็บ = ย้ายเงิน ไม่ใช่รายจ่าย */
  const keepLock = useRef(false)
  const saveKeep = async () => {
    if (keepLock.current) return
    const amount = Number(keep.amount)
    if (!amount || !keep.holder) { setKeep({ ...keep, msg: { ok: false, text: t('owner.keep_need') } }); return }
    setKeep({ ...keep, busy: true }); keepLock.current = true
    const { data: u } = await sb.auth.getUser()
    const holderId = keep.holder !== 'bank' ? keep.holder : null
    const note = keep.holder === 'bank' ? t('close.bank') : owners.find((o) => o.id === keep.holder)?.display_name ?? ''
    const { error } = await sb.from('cash_movements').insert({ direction: 'out', amount, reason: 'safekeep', note, holder_id: holderId, created_by: u.user?.id })
    keepLock.current = false
    setKeep({ open: !!error, amount: error ? keep.amount : '', holder: '', busy: false, msg: error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('owner.keep_saved', { amount: fmtMoney(amount), who: note }) } })
  }
  const [names, setNames] = useState<Record<string, string>>({})
  const [fixes, setFixes] = useState<PayFix[]>([])
  const [range, setRange] = useState(() => ({ from: ymd(), to: ymd() }))
  const [sales, setSales] = useState<{ total: number; closes: number; bills: number } | null>(null)
  const [review, setReview] = useState<{ id: string; note: string; err?: boolean } | null>(null)
  const markReviewed = async () => {
    if (!review) return
    const { data: u } = await sb.auth.getUser()
    const { error } = await sb.from('shift_closes').update({ cash_reviewed_at: new Date().toISOString(), cash_reviewed_by: u.user?.id ?? null, cash_review_note: review.note.trim() || null }).eq('id', review.id)
    if (!error) { setIssues((xs) => xs.filter((x) => x.cur.id !== review.id)); setReview(null) } else setReview({ ...review, err: true })
  }

  useEffect(() => {
    const from = range.from <= range.to ? range.from : range.to
    const to = range.from <= range.to ? range.to : range.from
    setSales(null)
    sb.from('shift_closes').select('bill_total, bill_count').gte('work_date', from).lte('work_date', to).then(({ data }) => {
      const rows = (data as { bill_total: number | null; bill_count: number | null }[]) ?? []
      setSales({ total: rows.reduce((a, c) => a + (Number(c.bill_total) || 0), 0), closes: rows.length,
        bills: rows.reduce((a, c) => a + (Number(c.bill_count) || 0), 0) })
    })
  }, [range])

  const today = ymd()
  const monthStart = today.slice(0, 8) + '01'
  const presets = [
    { k: 'today', from: today, to: today },
    { k: 'yesterday', from: addDays(today, -1), to: addDays(today, -1) },
    { k: 'd7', from: addDays(today, -6), to: today },
    { k: 'month', from: monthStart, to: today },
  ]

  useEffect(() => {
    (async () => {
      const since = addDays(ymd(), -14)
      const [{ data: closes }, { data: moves }, s, members, { data: att }, r, l, p, fx] = await Promise.all([
        sb.from('shift_closes').select('*').gte('work_date', since).order('closed_at'),
        sb.from('cash_movements').select('direction, amount, reason, created_at').gte('created_at', since + 'T00:00:00+07:00'),
        loadSettings(), loadMembers(),
        sb.from('attendance').select('profile_id, kind, at').gte('at', new Date(Date.now() - 16 * 3600e3).toISOString()).order('at'),
        sb.from('receipts').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
        sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
        sb.from('profiles').select('id', { count: 'exact', head: true }).eq('active', false).is('approved_at', null),
        sb.from('payment_fixes').select('*').gte('work_date', since).order('created_at', { ascending: false }).limit(30),
      ])
      // คนที่ลงเวลาออกระหว่างสองใบปิดกะ แต่ไม่ได้ส่งใบปิดกะ → การเทียบข้ามกะของคนนั้นไป
      const { data: outs14 } = await sb.from('attendance').select('profile_id, at').eq('kind', 'out').gte('at', since + 'T00:00:00+07:00')
      const outs = (outs14 as { profile_id: string; at: string }[]) ?? []
      // จับคู่ตามเวลาส่งใบปิดกะ (เรียงตาม closed_at) — กะดึกส่งหลังเที่ยงคืน work_date จะเป็นวันถัดไป จึงใช้ work_date เรียงไม่ได้
      if (!fx.error) setFixes(((fx.data as PayFix[]) ?? []).map((x) => ({ ...x, amount: Number(x.amount) })))
      const nm: Record<string, string> = {}
      for (const m of members) nm[m.id] = m.display_name
      setOwners(members.filter((m) => m.role === 'owner'))
      // รายจ่ายที่ยังไม่ได้เลือกว่าจ่ายจากไหน + ค้างคืนหุ้นส่วน (ถ้ายังไม่รัน 0021 ก็ข้าม)
      Promise.all([
        sb.from('ledger').select('id', { count: 'exact', head: true }).eq('direction', 'expense').is('channel', null).in('source', ['manual', 'receipt']).gte('entry_date', '2026-11-01'),
        sb.from('ledger').select('id', { count: 'exact', head: true }).eq('channel', 'partner').is('reimbursed_at', null),
        sb.from('kegs').select('id', { count: 'exact', head: true }).is('cost', null).neq('status', 'cleared').gte('received_at', '2026-12-05T00:00:00+07:00'),
      ]).then(([a, b, k]) => setCounts((c) => ({ ...c, unpaid: a.count ?? 0, owed: b.error ? 0 : b.count ?? 0, kegCost: k.count ?? 0 })))
      setNames(nm)
      sb.from('app_settings').select('value').eq('key', 'receipt_inbox_last').maybeSingle().then(({ data }) => setGAuth(!!(data as { value?: { google_auth?: boolean } } | null)?.value?.google_auth))
      const tol = s.cash_tolerance?.amount ?? 0
      const C = ((closes as Close[]) ?? []).map((c) => ({ ...c, cash_open: Number(c.cash_open), cash_close: Number(c.cash_close) }))
      const M = ((moves as Move[]) ?? []).map((m) => ({ ...m, amount: Number(m.amount) }))
      const iss: Issue[] = []
      for (let i = 1; i < C.length; i++) {
        // เงินที่เจ้าของนำไปเก็บ/เติมเข้าลิ้นชักระหว่างกะ → หักออกก่อนเทียบ (ซื้อของระหว่างกะเกิดหลังนับเงินเปิดกะ ไม่นับ)
        const moves = M.filter((m) => m.created_at > C[i - 1].closed_at && m.created_at <= C[i].closed_at && (m.reason === 'safekeep' || m.direction === 'in'))
        const adj = moves.reduce((n, m) => n + (m.direction === 'in' ? m.amount : -m.amount), 0)
        const diff = C[i].cash_open - (C[i - 1].cash_close + adj)
        const a = C[i - 1].closed_at, b = C[i].closed_at
        const missing = [...new Set(outs.filter((o) => o.at > a && o.at < b && o.profile_id !== C[i].profile_id && o.profile_id !== C[i - 1].profile_id
          && !C.some((c) => c.profile_id === o.profile_id && Math.abs(Date.parse(c.closed_at) - Date.parse(o.at)) < 3 * 3600e3)).map((o) => o.profile_id))]
        if (Math.abs(diff) > tol && !C[i].cash_reviewed_at) iss.push({ cur: C[i], prev: C[i - 1], diff, adj, moves, missing })
      }
      setIssues(iss.reverse())
      const last: Record<string, { kind: string; at: string }> = {}
      for (const a of (att as { profile_id: string; kind: string; at: string }[]) ?? []) last[a.profile_id] = a
      setInside(Object.entries(last).filter(([, v]) => v.kind === 'in').map(([id, v]) => ({ name: nm[id] ?? '–', at: v.at })))
      setCounts((c) => ({ ...c, receipts: r.count ?? 0, leaves: l.count ?? 0, pending: p.count ?? 0 }))
      // ยอด POS: บิลจ่ายผสมที่ยังไม่แบ่ง + วันที่ไม่ตรงใบปิดกะ (7 วันล่าสุด) — ถ้ายังไม่ได้รัน 0017 ก็ข้ามไป
      try {
        const from = addDays(ymd(), -7)
        const [{ count: mx }, pm] = await Promise.all([
          sb.from('pos_bills').select('receipt_no', { count: 'exact', head: true }).eq('pay_kind', 'mixed').is('split', null),
          loadPosMonth(from, addDays(ymd(), 1)),
        ])
        const tolP = Number(pm.cfg.tolerance ?? 100)
        // บิลกดวิธีชำระผิดที่ยังจับคู่ไม่ได้ (เฉพาะวันที่มีข้อมูล POS แล้ว)
        const { data: of } = await sb.from('payment_fixes').select('work_date').is('applied_at', null).gte('work_date', addDays(ymd(), -60))
        const fd = [...new Set(((of as { work_date: string }[] | null) ?? []).map((f) => f.work_date))]
        let fixes = 0
        if (fd.length) {
          const { data: pb } = await sb.from('pos_bills').select('business_date').in('business_date', fd.flatMap((d) => [addDays(d, -1), d, addDays(d, 1)]))
          const have = new Set(((pb as { business_date: string }[] | null) ?? []).map((b) => b.business_date))
          fixes = ((of as { work_date: string }[]) ?? []).filter((f) => [-1, 0, 1].some((k) => have.has(addDays(f.work_date, k)))).length
        }
        setCounts((c) => ({ ...c, fixes, mixed: mx ?? 0, mismatch: pm.days.filter((d) => d.diff != null && Math.abs(d.diff) > tolP).length }))
      } catch { /* ignore */ }
    })()
  }, [])

  return (
    <Page title={t('nav.today')}>
      {profile && <OwnerDuties me={profile.id} />}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="col-span-2 flex flex-col gap-2 rounded-[18px] bg-ink p-3.5 text-white">
          <span className="text-xs text-herosub">{range.from === today && range.to === today ? t('owner.kpi_sales') : t('owner.sales_range')}</span>
          <span className="text-[26px] font-bold text-amber">{sales ? fmtMoney(sales.total) : '…'}</span>
          <span className="text-xs text-herosub">{t('owner.sales_meta', { n: sales?.closes ?? 0, b: sales?.bills ?? 0 })}</span>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs text-herosub">{t('owner.from')}
              <input type="date" className="h-11 rounded-xl bg-paper px-2.5 text-sm font-semibold text-ink" value={range.from} max={today} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} /></label>
            <label className="flex flex-col gap-1 text-xs text-herosub">{t('owner.to')}
              <input type="date" className="h-11 rounded-xl bg-paper px-2.5 text-sm font-semibold text-ink" value={range.to} max={today} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} /></label>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => {
              const on = range.from === p.from && range.to === p.to
              return <button key={p.k} type="button" aria-pressed={on} onClick={() => setRange({ from: p.from, to: p.to })}
                className={`min-h-11 rounded-xl px-3 text-xs font-semibold ${on ? 'bg-amber text-ink' : 'bg-white/10 text-white'}`}>{t(`owner.r_${p.k}`)}</button>
            })}
          </div>
        </div>
        <span className="col-span-2 truncate px-1 text-xs text-muted">{t('owner.inside')}: {inside.map((x) => x.name).join(', ') || t('owner.nobody')}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Link to="/accounting?new=1" className="flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl bg-amber px-1 text-center text-[13px] font-bold text-ink"><span aria-hidden="true" className="text-2xl leading-none">+</span>{t('owner.q_expense')}</Link>
        <Link to="/kegs" className="flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl bg-tealbg px-1 text-center text-[13px] font-bold text-tealink">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 4h12l-1 16H7z" /><path d="M6.5 9h11" /></svg>{t('owner.q_keg')}</Link>
        <button type="button" aria-expanded={keep.open} onClick={() => setKeep({ ...keep, open: !keep.open, msg: null })} className="flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl bg-white px-1 text-center text-[13px] font-bold shadow-[0_1px_0_var(--color-line)]">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="7" width="18" height="12" rx="2" /><path d="M12 10v6M9 13h6" /></svg>{t('owner.q_keep')}</button>
      </div>
      {keep.open && (
        <Card>
          <span className="text-[15px] font-semibold">{t('owner.q_keep')}</span>
          <span className="text-xs text-muted">{t('close.hint_safekeep')}</span>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('common.amount')}><input className={inputCls} inputMode="decimal" value={keep.amount} onChange={(e) => setKeep({ ...keep, amount: e.target.value })} /></Field>
            <Field label={t('close.who')}>
              <select className={inputCls} value={keep.holder} onChange={(e) => setKeep({ ...keep, holder: e.target.value })}>
                <option value="">{t('common.choose')}</option>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
                <option value="bank">{t('close.bank')}</option>
              </select>
            </Field>
          </div>
          <Button variant="primary" disabled={keep.busy} onClick={saveKeep}>{t('common.save')}</Button>
        </Card>
      )}
      <Msg msg={keep.msg} />
      {(counts.pending > 0 || counts.leaves > 0 || counts.receipts > 0 || counts.mixed > 0 || counts.mismatch > 0 || counts.fixes > 0 || counts.unpaid > 0 || counts.owed > 0 || counts.kegCost > 0 || due.length > 0) && (
        <Card tone="warn">
          <span className="text-[15px] font-semibold">{t('owner.todo')}</span>
          {counts.pending > 0 && <Link to="/users" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_pending', { n: counts.pending })}</span><b>›</b></Link>}
          {counts.leaves > 0 && <Link to="/team" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_leaves', { n: counts.leaves })}</span><b>›</b></Link>}
          {counts.receipts > 0 && <Link to="/accounting" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_receipts', { n: counts.receipts })}</span><b>›</b></Link>}
          {due.map((k) => <Link key={k} to={`/accounting?new=1&bill=${k}`} className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_due', { what: t(`acct.b_${k}`) })}</span><b>›</b></Link>)}
          {counts.unpaid > 0 && <Link to="/accounting" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_unpaid', { n: counts.unpaid })}</span><b>›</b></Link>}
          {counts.kegCost > 0 && <Link to="/kegs" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_keg_cost', { n: counts.kegCost })}</span><b>›</b></Link>}
          {counts.owed > 0 && <Link to="/accounting" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.t_owed', { n: counts.owed })}</span><b>›</b></Link>}
          {counts.mixed > 0 && <Link to="/accounting?tab=pos" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.pos_mixed')} ({counts.mixed})</span><b>›</b></Link>}
          {counts.fixes > 0 && <Link to="/accounting?tab=pos" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.pos_fixes')} ({counts.fixes})</span><b>›</b></Link>}
          {counts.mismatch > 0 && <Link to="/accounting?tab=pos" className="flex min-h-10 items-center justify-between text-sm"><span>{t('owner.pos_mismatch')} ({counts.mismatch})</span><b>›</b></Link>}
        </Card>
      )}

      <StillIn />
      {gAuth && <Card tone="bad"><span className="text-sm font-semibold text-bad">⚠ {t('owner.google_auth')}</span></Card>}
      {issues.length > 0 && (
        <Card tone="bad">
          <Row><span className="text-[15px] font-bold text-bad">{t('owner.cash_issues', { n: issues.length })}</span><span className="rounded-full bg-bad px-2.5 py-0.5 text-xs font-bold text-white">{t('owner.only_owner')}</span></Row>
          {issues.slice(0, 5).map((x) => (
            <div key={x.cur.id} className="flex flex-col gap-0.5 border-t border-badline pt-2 text-sm">
              <Row><span>{t('owner.cash_line', { prev: `${names[x.prev.profile_id] ?? '–'} (${fmtDateTime(x.prev.closed_at)})`, cur: `${names[x.cur.profile_id] ?? '–'} (${fmtDateTime(x.cur.closed_at)})` })}</span><b className="text-bad">{x.diff > 0 ? '+' : ''}{fmtMoney(x.diff)}</b></Row>
              <span className="text-xs text-muted">{t('owner.cash_detail', { close: fmtMoney(x.prev.cash_close), open: fmtMoney(x.cur.cash_open), when: fmtDateTime(x.cur.closed_at) })}</span>
              {x.missing.length > 0 && <span className="text-xs font-semibold text-amberink">⚠ {t('owner.cash_missing', { who: x.missing.map((id) => names[id] ?? '–').join(', ') })}</span>}
              {x.adj !== 0 && <span className="text-xs text-muted">{t('owner.cash_expect', { n: fmtMoney(x.prev.cash_close + x.adj) })}</span>}
              {x.moves.length > 0 && <span className="text-xs text-muted">{t('owner.cash_moves', { list: x.moves.map((m) => `${m.direction === 'out' ? '−' : '+'}${fmtMoney(m.amount)}`).join(', ') })}</span>}
              {review?.id === x.cur.id ? (
                <div className="mt-1 flex flex-col gap-1.5">
                  <input className="h-11 rounded-xl border-[1.5px] border-edge bg-white px-3 text-sm" placeholder={t('owner.cash_review_note')} value={review.note} onChange={(e) => setReview({ ...review, note: e.target.value })} />
                  {review.err && <span className="text-xs font-semibold text-bad">{t('common.save_failed')}</span>}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button type="button" className="min-h-11 rounded-xl border-[1.5px] border-edge bg-white text-sm font-semibold" onClick={() => setReview(null)}>{t('common.cancel')}</button>
                    <button type="button" className="min-h-11 rounded-xl bg-ink text-sm font-semibold text-white" onClick={markReviewed}>{t('owner.cash_review_ok')}</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="mt-1 min-h-11 self-start rounded-xl border-[1.5px] border-badline bg-white px-4 text-sm font-semibold text-bad" onClick={() => setReview({ id: x.cur.id, note: '' })}>✓ {t('owner.cash_review')}</button>
              )}
            </div>
          ))}
        </Card>
      )}

      {fixes.length > 0 && (
        <Card tone="warn">
          <Row><span className="text-[15px] font-bold text-amberink">{t('fix.owner_title')}</span><Pill tone="warn">{fixes.length}</Pill></Row>
          {fixes.map((x) => (
            <div key={x.id} className="flex flex-col gap-1 border-t border-warnline pt-2 text-sm">
              <Row>
                <span className="font-semibold">{x.bill_no ? `#${x.bill_no} · ` : ''}{fmtMoney(x.amount)}</span>
                <span className="flex items-center gap-1 text-xs"><Pill tone="bad">{t(`fix.p_${x.recorded_as}`)}</Pill>→<Pill tone="ok">{t(`fix.p_${x.actual}`)}</Pill></span>
              </Row>
              <span className="text-xs text-muted">{x.shift_code ? `${t('clock.shift')} ${x.shift_code} · ` : ''}{t('fix.by', { name: names[x.created_by] ?? '–', when: fmtDateTime(x.created_at) })}{x.note ? ` · ${x.note}` : ''}</span>
            </div>
          ))}
        </Card>
      )}

      {inside.length > 0 && (
        <Card>
          {inside.map((x, i) => <Row key={i}><span>{x.name}</span><Pill tone="ok">{t('owner.in_since', { time: fmtTime(x.at) })}</Pill></Row>)}
        </Card>
      )}

      <p className="text-xs text-muted">{t('owner.integrations')}</p>
    </Page>
  )
}

/** พนักงานที่ยังลงเวลาเข้าอยู่ (ยังไม่ลงเวลาออก) → เจ้าของลงเวลาออกแทนได้ (เช่น กลับบ้านไปแล้วลืม/ลงไม่ได้) */
function StillIn() {
  const { t } = useTranslation()
  const [rows, setRows] = useState<{ id: string; name: string; at: string }[]>([])
  const [when, setWhen] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const load = async () => {
    const [{ data }, ms] = await Promise.all([
      sb.from('attendance').select('profile_id, kind, at').gte('at', new Date(Date.now() - 36 * 3600e3).toISOString()).order('at'),
      loadMembers(),
    ])
    const last = new Map<string, { kind: string; at: string }>()
    for (const a of (data as { profile_id: string; kind: string; at: string }[]) ?? []) last.set(a.profile_id, a)
    const nm = Object.fromEntries(ms.map((m) => [m.id, m.display_name]))
    const out: { id: string; name: string; at: string }[] = []
    last.forEach((v, id) => { if (v.kind === 'in') out.push({ id, name: nm[id] ?? '–', at: v.at }) })
    setRows(out)
  }
  useEffect(() => { load() }, [])
  if (!rows.length) return null
  const local = (d: Date) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 16)
  const save = async (id: string) => {
    const v = when[id] || local(new Date())
    setBusy(true)
    const { error } = await sb.from('attendance').insert({ profile_id: id, kind: 'out', at: new Date(v + ':00+07:00').toISOString(), within_radius: false })
    setBusy(false)
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('owner.out_saved') })
    if (!error) load()
  }
  return (
    <Card>
      <span className="text-[15px] font-bold">{t('owner.still_in', { n: rows.length })}</span>
      <span className="text-xs text-muted">{t('owner.still_in_hint')}</span>
      {rows.map((r) => (
        <div key={r.id} className="flex flex-col gap-1.5 border-t border-line pt-2">
          <Row><b>{r.name}</b><span className="text-xs text-muted">{t('owner.in_since', { at: fmtDateTime(r.at) })}</span></Row>
          <div className="flex items-center gap-2">
            <input type="datetime-local" className={inputCls} value={when[r.id] ?? local(new Date())} onChange={(e) => setWhen({ ...when, [r.id]: e.target.value })} />
            <Button small disabled={busy} onClick={() => save(r.id)}>{t('owner.out_for')}</Button>
          </div>
        </div>
      ))}
      <Msg msg={msg} />
    </Card>
  )
}
