import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { sb, ymd, uploadPhotos, fmtMoney, fmtTime, loadShiftTypes, getPosition, type ShiftType } from '../lib/db'
import { Button, Card, Field, Msg, Page, Pill, Row, inputCls } from '../components/ui'
import DutyList from '../components/DutyList'
import PhotoPicker from '../components/PhotoPicker'
import { currentSession, myShiftDuties, blocking, saveSession, type DutyRow, type Session } from '../lib/duties'

const PAYS = ['cash', 'qr', 'card'] as const
type Pay = typeof PAYS[number]
interface Fix { bill_no: string; amount: number; recorded_as: Pay; actual: Pay; note: string }
/** ผลต่อเงินสดในลิ้นชัก: จ่ายจริงเป็นเงินสด = เงินสดเพิ่ม, POS กดเป็นเงินสด (แต่จริงไม่ใช่) = เงินสดลด */
export const cashEffect = (fx: { amount: number; recorded_as: string; actual: string }[]) =>
  fx.reduce((s, x) => s + (x.actual === 'cash' ? x.amount : 0) - (x.recorded_as === 'cash' ? x.amount : 0), 0)
interface Move { id: string; direction: 'in' | 'out'; amount: number; reason: string; note: string | null; created_at: string }

function PayPick({ label, value, tone, onPick }: { label: string; value: Pay | ''; tone: 'bad' | 'ok'; onPick: (v: Pay) => void }) {
  const { t } = useTranslation()
  const on = tone === 'bad' ? 'border-danger bg-badbg text-bad' : 'border-teal bg-tealbg text-tealink'
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold">{label}</span>
      <div role="group" aria-label={label} className="grid grid-cols-3 gap-1.5">
        {PAYS.map((p) => (
          <button key={p} type="button" aria-pressed={value === p} onClick={() => onPick(p)}
            className={`min-h-11 rounded-xl border-[1.5px] text-[13px] font-semibold ${value === p ? on : 'border-edge bg-white text-ink'}`}>{t(`fix.p_${p}`)}</button>
        ))}
      </div>
    </div>
  )
}

export default function ShiftClose() {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const navigate = useNavigate()
  const fromClockOut = !!(useLocation().state as { clockOut?: boolean } | null)?.clockOut
  // ยังลงเวลาเข้าอยู่ (ยังไม่ออก) → ปิดกะแล้วลงเวลาออกให้ด้วย
  const [onDuty, setOnDuty] = useState(false)
  const [outFailed, setOutFailed] = useState(false)
  // ปิดกะไปแล้ว (หลังลงเวลาเข้าครั้งล่าสุด) แต่ยังไม่ได้ลงเวลาออก → เหลือแค่ปุ่มลงเวลาออก ไม่ต้องกรอกใหม่
  const [closedDone, setClosedDone] = useState(false)
  const [tried, setTried] = useState(false)
  const [types, setTypes] = useState<ShiftType[]>([])
  const [f, setF] = useState({ work_date: ymd(), shift_code: '', bill_count: '', bill_total: '', pay_qr: '', pay_cash: '', pay_card: '', cash_open: '', cash_close: '' })
  const [files, setFiles] = useState<File[]>([])
  const [moves, setMoves] = useState<Move[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [fixes, setFixes] = useState<Fix[]>([])
  const [fx, setFx] = useState({ bill_no: '', amount: '', recorded_as: '' as Pay | '', actual: '' as Pay | '', note: '' })
  const [fixMsg, setFixMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [fixReady, setFixReady] = useState(false)
  const [sess, setSess] = useState<Session | null>(null)
  const [duties, setDuties] = useState<DutyRow[]>([])
  const [handover, setHandover] = useState('')

  const load = useCallback(async () => {
    if (!profile) return
    const [ty, probe, { data: asg }, { data: mv }] = await Promise.all([
      loadShiftTypes(),
      sb.from('payment_fixes').select('id', { count: 'exact', head: true }).limit(1),
      sb.from('shift_assignments').select('shift_code').eq('profile_id', profile.id).eq('work_date', ymd()).maybeSingle(),
      // เงินที่จ่ายจากลิ้นชักในกะนี้ (ลงจากหน้า "รับของ") — 14 ชม.ที่ผ่านมา เพราะกะข้ามเที่ยงคืนได้
      sb.from('cash_movements').select('*').eq('created_by', profile.id).gte('created_at', new Date(Date.now() - 14 * 3600e3).toISOString()).order('created_at', { ascending: false }),
    ])
    setTypes(ty)
    setFixReady(!probe.error) // ตารางยังไม่ถูกสร้าง → ซ่อนส่วนนี้ไว้ก่อน
    setMoves((mv as Move[]) ?? [])
    const { data: la } = await sb.from('attendance').select('kind, at').eq('profile_id', profile.id).gte('at', new Date(Date.now() - 20 * 3600e3).toISOString()).order('at', { ascending: false }).limit(1)
    const last = (la as { kind: string; at: string }[] | null)?.[0]
    const duty = profile.role !== 'owner' && last?.kind === 'in'
    setOnDuty(duty)
    if (duty && last) {
      const { data: sc } = await sb.from('shift_closes').select('id').eq('profile_id', profile.id).gte('created_at', last.at).limit(1)
      setClosedDone(!!sc?.length)
      const se = await currentSession(profile.id)
      setSess(se)
      setDuties(se ? await myShiftDuties(profile.id, se) : [])
    }
    // ไม่เติมเงินเปิดกะจากกะก่อน: พนักงานต้องนับและกรอกเอง แล้วระบบเทียบให้เจ้าของดู
    setF((p) => ({ ...p, shift_code: p.shift_code || (asg as { shift_code: string | null } | null)?.shift_code || '' }))
  }, [profile])
  useEffect(() => { load() }, [load])

  const missing = { photo: false, shift: !f.shift_code, bills: f.bill_count === '', total: f.bill_total === '', qr: f.pay_qr === '', cash: f.pay_cash === '', card: f.pay_card === '', open: f.cash_open === '', close: f.cash_close === '' }
  const bad = (k: keyof typeof missing) => (tried && missing[k] ? ' !border-bad' : '')
  /** ลงเวลาออกหลังปิดกะ (ต้องอยู่ในร้านตาม GPS) */
  const clockOut = async () => {
    // หน้าที่บังคับต้องครบก่อนลงเวลาออก
    if (sess && profile) {
      const fresh = await myShiftDuties(profile.id, sess)
      setDuties(fresh)
      if (blocking(fresh).length) { setMsg({ ok: false, text: t('duty.need_first') }); return false }
      await saveSession(profile.id, sess).catch(() => undefined)
    }
    // ไม่บังคับ GPS: ลองขอพิกัดแค่ไม่กี่วินาที ไม่ได้ก็ลงเวลาออกโดยไม่มีพิกัด
    let lat: number | null = null, lng: number | null = null
    try {
      const pos = await Promise.race([getPosition(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('t')), 6000))])
      lat = pos.coords.latitude; lng = pos.coords.longitude
    } catch { /* ไม่มีพิกัดก็ไปต่อ */ }
    const { error } = await sb.rpc('clock_out_close', { p_lat: lat, p_lng: lng })
    if (error) { setOutFailed(true); setMsg({ ok: false, text: t('close.out_failed', { why: t('clock.failed') }) }); return false }
    setOutFailed(false); setOnDuty(false); return true
  }
  const close = async () => {
    setTried(true)
    if (Object.values(missing).some(Boolean)) { setMsg({ ok: false, text: t('close.need_all') }); return }
    if (onDuty && dutyLeft.length) { setMsg({ ok: false, text: t('duty.need_first') }); return }
    setBusy(true)
    try {
      const photos = files.length ? await uploadPhotos(files, 'shift-close') : []
      const { data: sc, error } = await sb.from('shift_closes').insert({
        profile_id: profile?.id, work_date: f.work_date, shift_code: f.shift_code || null,
        bill_count: f.bill_count ? Number(f.bill_count) : null, bill_total: f.bill_total ? Number(f.bill_total) : null,
        pay_qr: Number(f.pay_qr), pay_cash: Number(f.pay_cash), pay_card: Number(f.pay_card),
        cash_open: Number(f.cash_open), cash_close: Number(f.cash_close), photo_path: photos[0] ?? null, photo_paths: photos,
        ...(handover.trim() ? { handover_note: handover.trim() } : {}),
      }).select('id').single()
      if (error) throw error
      let fixFailed = false
      if (fixes.length && fixReady) {
        const { error: e2 } = await sb.from('payment_fixes').insert(fixes.map((x) => ({
          shift_close_id: (sc as { id: string }).id, work_date: f.work_date, shift_code: f.shift_code || null,
          bill_no: x.bill_no || null, amount: x.amount, recorded_as: x.recorded_as, actual: x.actual, note: x.note || null, created_by: profile?.id,
        })))
        fixFailed = !!e2
      }
      setF({ ...f, bill_count: '', bill_total: '', pay_qr: '', pay_cash: '', pay_card: '', cash_open: '', cash_close: '' }); setFiles([])
      setFixes([]); setTried(false); setHandover('')
      if (onDuty) {
        setClosedDone(true)
        if (await clockOut()) { setBusy(false); navigate('/', { state: { closedOut: true } }); return }
      } else setMsg(fixFailed ? { ok: false, text: t('fix.save_failed') } : { ok: true, text: t('close.saved') })
    } catch { setMsg({ ok: false, text: t('common.save_failed') }) }
    setBusy(false)
  }

  const addFix = () => {
    const amount = Number(fx.amount)
    if (!amount || amount <= 0 || !fx.recorded_as || !fx.actual) { setFixMsg({ ok: false, text: t('fix.need') }); return }
    if (fx.recorded_as === fx.actual) { setFixMsg({ ok: false, text: t('fix.same') }); return }
    setFixes([...fixes, { bill_no: fx.bill_no.trim(), amount, recorded_as: fx.recorded_as, actual: fx.actual, note: fx.note.trim() }])
    setFx({ bill_no: '', amount: '', recorded_as: '', actual: '', note: '' })
    setFixMsg(null)
  }
  const effect = cashEffect(fixes)
  const dutyLeft = blocking(duties)
  const reloadDuties = async () => { if (sess && profile) setDuties(await myShiftDuties(profile.id, sess)) }
  const moveNet = moves.reduce((n, x) => n + (x.direction === 'in' ? 1 : -1) * Number(x.amount), 0)
  // เช็คตัวเลขที่กรอกเอง (เตือนเฉย ๆ ไม่บล็อก): ยอดแยกช่องทางรวม = ยอดบิลรวม · เงินปิด = เงินเปิด + ขายเงินสด ± จ่ายลิ้นชัก ± แก้ช่องทาง
  const paySum = (Number(f.pay_qr) || 0) + (Number(f.pay_cash) || 0) + (Number(f.pay_card) || 0)
  const paySumWarn = f.bill_total !== '' && f.pay_qr !== '' && f.pay_cash !== '' && f.pay_card !== '' && Math.abs(paySum - Number(f.bill_total)) > 1
  const cashExpect = (Number(f.cash_open) || 0) + (Number(f.pay_cash) || 0) + moveNet + effect
  const cashDiff = (Number(f.cash_close) || 0) - cashExpect
  const cashWarn = f.cash_open !== '' && f.cash_close !== '' && f.pay_cash !== '' && Math.abs(cashDiff) > 1
  // ยอดจริงต่อช่องทางหลังแก้ที่กดผิด
  const real = { qr: Number(f.pay_qr) || 0, cash: Number(f.pay_cash) || 0, card: Number(f.pay_card) || 0 }
  for (const x of fixes) { real[x.recorded_as === 'qr' ? 'qr' : x.recorded_as === 'cash' ? 'cash' : 'card'] -= x.amount; real[x.actual === 'qr' ? 'qr' : x.actual === 'cash' ? 'cash' : 'card'] += x.amount }

  return (
    <Page title={t('close.title')} back="/">
      {(fromClockOut || onDuty) && !closedDone && <div className="rounded-2xl bg-amberbg px-4 py-3 text-sm font-semibold text-amberink">{t('close.after_clockout')}</div>}
      {onDuty && duties.length > 0 && (
        <Card tone={dutyLeft.length ? 'warn' : undefined}>
          <Row>
            <span className="text-[15px] font-bold">{t('duty.before_out')}</span>
            {dutyLeft.length ? <Pill tone="bad">{t('duty.left', { n: dutyLeft.length })}</Pill> : <Pill tone="ok">{t('duty.all_done')}</Pill>}
          </Row>
          <DutyList rows={duties.filter((r) => r.duty.check_kind !== 'auto_close')} date={sess?.date ?? ymd()} onChange={reloadDuties} allowCant />
          {dutyLeft.length > 0 && <span className="text-xs text-amberink">{t('duty.cant_hint')}</span>}
        </Card>
      )}
      {closedDone && onDuty && (
        <Card>
          <span className="text-[15px] font-semibold">{t('close.done_need_out')}</span>
          <Msg msg={msg} />
          <Button variant="primary" disabled={busy || dutyLeft.length > 0} onClick={async () => { setBusy(true); setMsg(null); if (await clockOut()) navigate('/', { state: { closedOut: true } }); setBusy(false) }}>{busy ? t('clock.locating') : t('clock.clock_out')}</Button>
        </Card>
      )}
      {!(closedDone && onDuty) && <Card>
        <span className="text-[15px] font-semibold">{t('close.close_shift')}</span>
        <Field label={t('close.photo')} hint={t('close.photo_hint')}>
          <PhotoPicker files={files} onChange={setFiles} invalid={tried && missing.photo} />
        </Field>
        <div className="grid grid-cols-2 gap-2.5">
          <Field label={t('common.date')}><input type="date" className={inputCls} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
          <Field label={`${t('clock.shift')} *`}>
            <select className={inputCls + bad('shift')} value={f.shift_code} onChange={(e) => setF({ ...f, shift_code: e.target.value })}>
              <option value="">–</option>{types.map((s) => <option key={s.code} value={s.code}>{s.code}</option>)}
            </select>
          </Field>
          <Field label={`${t('close.bills')} *`}><input className={inputCls + bad('bills')} inputMode="numeric" value={f.bill_count} onChange={(e) => setF({ ...f, bill_count: e.target.value })} /></Field>
          <Field label={`${t('close.bill_total')} *`}><input className={inputCls + bad('total')} inputMode="decimal" value={f.bill_total} onChange={(e) => setF({ ...f, bill_total: e.target.value })} /></Field>
          <div className="col-span-2 flex flex-col gap-1.5">
            <span className="text-xs text-muted">{t('close.pay_hint')}</span>
            <div className="grid grid-cols-3 gap-2">
              <Field label={`${t('close.pay_qr')} *`}><input className={inputCls + bad('qr')} inputMode="decimal" value={f.pay_qr} onChange={(e) => setF({ ...f, pay_qr: e.target.value })} /></Field>
              <Field label={`${t('close.pay_cash')} *`}><input className={inputCls + bad('cash')} inputMode="decimal" value={f.pay_cash} onChange={(e) => setF({ ...f, pay_cash: e.target.value })} /></Field>
              <Field label={`${t('close.pay_card')} *`}><input className={inputCls + bad('card')} inputMode="decimal" value={f.pay_card} onChange={(e) => setF({ ...f, pay_card: e.target.value })} /></Field>
            </div>
            {paySumWarn && <span className="text-xs font-semibold text-amberink">{t('close.pay_sum_diff', { sum: fmtMoney(paySum), total: fmtMoney(Number(f.bill_total)) })}</span>}
            {cashWarn && <span className="text-xs font-semibold text-amberink">{t('close.cash_diff', { exp: fmtMoney(cashExpect), diff: fmtMoney(Math.abs(cashDiff)), dir: t(cashDiff > 0 ? 'close.cash_more' : 'close.cash_less') })}</span>}
          </div>
          <Field label={`${t('close.cash_open')} *`} hint={t('close.cash_open_hint')}><input className={inputCls + bad('open')} inputMode="decimal" value={f.cash_open} onChange={(e) => setF({ ...f, cash_open: e.target.value })} /></Field>
          <Field label={`${t('close.cash_close')} *`}><input className={inputCls + bad('close')} inputMode="decimal" value={f.cash_close} onChange={(e) => setF({ ...f, cash_close: e.target.value })} /></Field>
        </div>
        {fixReady && (
          <div className="flex flex-col gap-2.5 border-t border-line pt-3">
            <Row><span className="text-[15px] font-bold">{t('fix.title')}</span>{fixes.length > 0 && <Pill tone="warn">{t('fix.count', { n: fixes.length })}</Pill>}</Row>
            <span className="text-xs text-muted">{t('fix.hint')}</span>
            {fixes.map((x, i) => (
              <div key={i} className="flex items-center justify-between gap-2 rounded-xl bg-field py-1.5 pl-3 pr-1">
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-sm font-semibold">{x.bill_no ? `#${x.bill_no} · ` : ''}{fmtMoney(x.amount)}</span>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Pill tone="bad">{t('fix.was', { p: t(`fix.p_${x.recorded_as}`) })}</Pill><span aria-hidden="true">→</span><Pill tone="ok">{t('fix.real', { p: t(`fix.p_${x.actual}`) })}</Pill>
                  </span>
                  {x.note && <span className="text-xs text-muted">{x.note}</span>}
                </span>
                <button type="button" aria-label={t('fix.remove')} onClick={() => setFixes(fixes.filter((_, j) => j !== i))}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </div>
            ))}
            <div className="flex flex-col gap-2.5 rounded-2xl border-[1.5px] border-dashed border-edge p-3">
              <div className="grid grid-cols-2 gap-2">
                <Field label={t('fix.bill_no')}><input className={inputCls} inputMode="numeric" value={fx.bill_no} onChange={(e) => setFx({ ...fx, bill_no: e.target.value })} /></Field>
                <Field label={t('common.amount')}><input className={inputCls} inputMode="decimal" value={fx.amount} onChange={(e) => setFx({ ...fx, amount: e.target.value })} /></Field>
              </div>
              <PayPick label={t('fix.recorded')} value={fx.recorded_as} tone="bad" onPick={(v) => setFx({ ...fx, recorded_as: v })} />
              <PayPick label={t('fix.actual')} value={fx.actual} tone="ok" onPick={(v) => setFx({ ...fx, actual: v })} />
              <Field label={t('common.note')}><input className={inputCls} value={fx.note} onChange={(e) => setFx({ ...fx, note: e.target.value })} /></Field>
              <Msg msg={fixMsg} />
              <Button onClick={addFix} className="!border-teal !text-tealink">+ {t('fix.add')}</Button>
            </div>
            {fixes.length > 0 && (
              <div className="flex flex-col gap-1 rounded-2xl bg-ink p-3.5 text-white">
                <Row><span className="text-herosub">{t('fix.effect')}</span><b className="text-amber">{effect > 0 ? '+' : ''}{fmtMoney(effect)}</b></Row>
                <span className="text-xs text-herosub">{t('fix.effect_hint')}</span>
                <span className="pt-1 text-xs text-herosub">{t('fix.real_after')}: {t('fix.p_qr')} <b className="text-white">{fmtMoney(real.qr)}</b> · {t('fix.p_cash')} <b className="text-white">{fmtMoney(real.cash)}</b> · {t('fix.p_card')} <b className="text-white">{fmtMoney(real.card)}</b></span>
              </div>
            )}
          </div>
        )}
        {sess && <Field label={t('duty.handover')} hint={t('duty.handover_hint')}>
          <textarea className={inputCls + ' h-20 py-2'} value={handover} onChange={(e) => setHandover(e.target.value)} />
        </Field>}
        <Msg msg={msg} />
        {outFailed && <Button disabled={busy} onClick={async () => { setBusy(true); if (await clockOut()) navigate('/', { state: { closedOut: true } }); setBusy(false) }}>{t('close.retry_out')}</Button>}
        <Button variant="primary" disabled={busy || (onDuty && dutyLeft.length > 0)} onClick={close}>{t(onDuty ? 'close.save_out' : 'close.save')}</Button>
      </Card>}

      <Card>
        <Row><span id="drawer" className="scroll-mt-4 text-[15px] font-bold">{t('close.drawer')}</span>{moves.length > 0 && <Pill tone="warn">{t('close.moves_today', { n: moves.length })}</Pill>}</Row>
        {moves.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {moves.map((x) => (
              <div key={x.id} className="flex min-h-11 items-center justify-between gap-2 rounded-xl bg-field px-3 py-1.5 text-sm">
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">{t(`close.r_${x.reason}`)}{x.note ? ` · ${x.note}` : ''}</span>
                  <span className="text-xs text-muted">{fmtTime(x.created_at)}</span>
                </span>
                <b className={x.direction === 'out' ? 'text-bad' : 'text-tealink'}>{x.direction === 'out' ? '−' : '+'}{fmtMoney(Number(x.amount))}</b>
              </div>
            ))}
            <Row className="px-1 pt-1">
              <span className="text-muted">{t('close.moves_total')}</span>
              <b>{moveNet > 0 ? '+' : moveNet < 0 ? '−' : ''}{fmtMoney(Math.abs(moveNet))}</b>
            </Row>
          </div>
        )}
        {moves.length === 0 && <span className="text-sm text-muted">{t('close.no_moves')}</span>}
        <span className="text-xs text-muted">{t('close.moves_from_receive')}</span>
        <Link to="/receipt?pay=drawer" className="flex min-h-11 items-center justify-center rounded-xl border-[1.5px] border-edge text-sm font-semibold">+ {t('close.add_drawer')}</Link>
      </Card>
    </Page>
  )
}
