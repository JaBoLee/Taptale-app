import i18n from 'i18next'
import { sb, ymd, addDays, mondayOf } from './db'
import { ownerTodoCounts, type TodoKey } from './ownerTodo'

export type CheckKind = 'tick' | 'photo' | 'auto_close' | 'auto_keg' | 'auto_keg_swap' | 'auto_stock' | 'auto_leave' | 'auto_schedule' | 'auto_receipts'
  | 'auto_users' | 'auto_unpaid' | 'auto_owed' | 'auto_keg_cost' | 'auto_keg_due' | 'auto_pos' | 'auto_dupes' | 'auto_clock' | 'auto_month_report'
export const STAFF_KINDS: CheckKind[] = ['tick', 'photo', 'auto_close', 'auto_keg', 'auto_keg_swap', 'auto_stock']
export const OWNER_KINDS: CheckKind[] = ['tick', 'photo', 'auto_leave', 'auto_schedule', 'auto_receipts', 'auto_users', 'auto_unpaid', 'auto_owed',
  'auto_keg_cost', 'auto_keg_due', 'auto_pos', 'auto_dupes', 'auto_clock', 'auto_month_report']
/** หน้าที่เจ้าของแบบระบบเช็ค → เรื่องที่นับงานค้าง */
const TODO_OF: Partial<Record<CheckKind, TodoKey>> = {
  auto_leave: 'leaves', auto_receipts: 'receipts', auto_users: 'users', auto_unpaid: 'unpaid', auto_owed: 'owed', auto_keg_cost: 'keg_cost',
  auto_keg_due: 'keg_due', auto_pos: 'pos', auto_dupes: 'dupes', auto_clock: 'clock', auto_month_report: 'month_report',
}
export const isAuto = (k: CheckKind) => k.startsWith('auto_')

export interface Duty {
  id: string; title_th: string; title_en: string | null; title_my: string | null
  for_role: 'staff' | 'owner'; shift_codes: string[]; owner_id: string | null
  check_kind: CheckKind; required: boolean; weekdays: number[]; due_time: string | null
  allow_na: boolean; active: boolean; sort: number; created_at: string
}
export interface DutyLog { id: string; duty_id: string; work_date: string; status: 'done' | 'na' | 'cant'; reason: string | null; photo_path: string | null; profile_id: string; created_at: string }
export type DutyState = 'done' | 'na' | 'cant' | 'todo'
export interface DutyRow { duty: Duty; state: DutyState; by?: string | null; late: boolean; count?: number }

export const dutyTitle = (d: Pick<Duty, 'title_th' | 'title_en' | 'title_my'>) => {
  const l = i18n.language
  return (l === 'en' && d.title_en) || (l === 'my' && d.title_my) || d.title_th
}

/** วันทำงาน: ตัดวันตอน 06:00 (กะดึกหลังเที่ยงคืนนับเป็นวันก่อน) */
export const bizDate = (at: Date = new Date()) => ymd(new Date(at.getTime() - 6 * 3600e3))
const weekday = (date: string) => new Date(`${date}T12:00:00+07:00`).getUTCDay()
export const onDay = (d: Duty, date: string) => !d.weekdays.length || d.weekdays.includes(weekday(date))
export const forShifts = (d: Duty, codes: string[]) => !d.shift_codes.length || d.shift_codes.some((c) => codes.includes(c))

/** เลยเวลาที่ควรเสร็จ (เวลาไทย) */
function isLate(d: Duty, date: string) {
  if (!d.due_time) return false
  const [h, m] = d.due_time.split(':').map(Number)
  const due = new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+07:00`)
  if (h < 6) due.setUTCDate(due.getUTCDate() + 1)
  return Date.now() > due.getTime()
}

export async function loadDuties(role: 'staff' | 'owner'): Promise<Duty[]> {
  const { data } = await sb.from('duties').select('*').eq('for_role', role).eq('active', true).order('sort')
  return (data as Duty[]) ?? []
}

/** ตรวจหน้าที่ที่ระบบเช็คเองได้ · since = เวลาลงเวลาเข้า (พนักงาน) หรือเริ่มวันทำงาน */
async function autoChecks(kinds: Set<CheckKind>, since: string, me: string, date: string, counts: Partial<Record<CheckKind, number>> = {}): Promise<Partial<Record<CheckKind, boolean>>> {
  const out: Partial<Record<CheckKind, boolean>> = {}
  // หน้าที่เจ้าของที่นับงานค้าง (ยกเว้นตรวจใบเสร็จที่ใช้เกณฑ์ค้างเกิน 2 วัน)
  const todo = new Set([...kinds].map((k) => (k !== 'auto_receipts' && k !== 'auto_leave' ? TODO_OF[k] : undefined)).filter(Boolean) as TodoKey[])
  const todoJob = todo.size ? ownerTodoCounts(todo).then((c) => {
    for (const [k, v] of Object.entries(TODO_OF)) if (v && c[v] != null && kinds.has(k as CheckKind)) { counts[k as CheckKind] = c[v]!; if (k !== 'auto_receipts' && k !== 'auto_leave') out[k as CheckKind] = c[v] === 0 }
  }) : null
  const dayStart = new Date(`${date}T06:00:00+07:00`).toISOString()
  const jobs: Promise<void>[] = []
  if (kinds.has('auto_close')) jobs.push((async () => {
    const { count } = await sb.from('shift_closes').select('id', { count: 'exact', head: true }).eq('profile_id', me).gte('created_at', since)
    out.auto_close = (count ?? 0) > 0
  })())
  if (kinds.has('auto_keg')) jobs.push((async () => {
    const { data: taps } = await sb.from('kegs').select('id, tapped_at').eq('status', 'on_tap')
    const list = (taps as { id: string; tapped_at: string | null }[]) ?? []
    const ids = list.map((k) => k.id)
    if (!ids.length) { out.auto_keg = true; return }
    const { data: rd } = await sb.from('keg_readings').select('keg_id').in('keg_id', ids).gte('created_at', since)
    // ถังที่เพิ่งจั้มในกะนี้ (ตัวนับเริ่ม 0) ถือว่าอัปเดตแล้ว
    const seen = new Set([...((rd as { keg_id: string }[]) ?? []).map((r) => r.keg_id), ...list.filter((k) => k.tapped_at && new Date(k.tapped_at) >= new Date(since)).map((k) => k.id)])
    out.auto_keg = ids.every((id) => seen.has(id))
  })())
  if (kinds.has('auto_keg_swap')) jobs.push((async () => {
    const [{ count: emptied }, { count: tapped }, { count: spare }] = await Promise.all([
      sb.from('kegs').select('id', { count: 'exact', head: true }).gte('emptied_at', since),
      sb.from('kegs').select('id', { count: 'exact', head: true }).eq('status', 'on_tap').gte('tapped_at', since),
      sb.from('kegs').select('id', { count: 'exact', head: true }).eq('status', 'stock'),
    ])
    out.auto_keg_swap = (tapped ?? 0) >= (emptied ?? 0) || (spare ?? 0) === 0
  })())
  if (kinds.has('auto_stock')) jobs.push((async () => {
    const { count } = await sb.from('stock_events').select('id', { count: 'exact', head: true }).eq('kind', 'count').gte('created_at', dayStart)
    out.auto_stock = (count ?? 0) > 0
  })())
  if (kinds.has('auto_leave')) jobs.push((async () => {
    const { count } = await sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending')
    out.auto_leave = (count ?? 0) === 0; counts.auto_leave = count ?? 0
  })())
  if (kinds.has('auto_schedule')) jobs.push((async () => {
    const from = addDays(mondayOf(ymd()), 7)
    const { data } = await sb.from('shift_assignments').select('published').gte('work_date', from).lte('work_date', addDays(from, 6))
    const rows = (data as { published: boolean }[]) ?? []
    out.auto_schedule = rows.length > 0 && rows.every((r) => r.published)
  })())
  if (kinds.has('auto_receipts')) jobs.push((async () => {
    const { count } = await sb.from('receipts').select('id', { count: 'exact', head: true }).eq('status', 'pending').lt('created_at', new Date(Date.now() - 2 * 86400e3).toISOString())
    out.auto_receipts = (count ?? 0) === 0; counts.auto_receipts = count ?? 0
  })())
  if (todoJob) jobs.push(todoJob)
  await Promise.all(jobs)
  return out
}

/** สถานะหน้าที่ของวันนี้ · หน้าที่ที่ผู้ใช้ติ๊ก/ถ่ายรูป นับจากบันทึกของวันทำงานนั้น (ใครทำก็ได้) */
export async function evaluate(duties: Duty[], opts: { since: string; me: string; date: string }): Promise<DutyRow[]> {
  const ids = duties.map((d) => d.id)
  const counts: Partial<Record<CheckKind, number>> = {}
  const [logsRes, auto] = await Promise.all([
    ids.length ? sb.from('duty_logs').select('*').in('duty_id', ids).eq('work_date', opts.date).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    autoChecks(new Set(duties.map((d) => d.check_kind).filter(isAuto)), opts.since, opts.me, opts.date, counts),
  ])
  const logs = (logsRes.data as DutyLog[]) ?? []
  return duties.map((duty) => {
    const log = logs.find((l) => l.duty_id === duty.id && (l.status === 'done' || l.status === 'na'))
      ?? logs.find((l) => l.duty_id === duty.id && l.status === 'cant' && l.profile_id === opts.me)
    let state: DutyState = 'todo'
    if (isAuto(duty.check_kind) && auto[duty.check_kind]) state = 'done'
    else if (log) state = log.status
    return { duty, state, by: log?.profile_id ?? null, late: state === 'todo' && isLate(duty, opts.date), count: state === 'todo' ? counts[duty.check_kind] : undefined }
  })
}

export async function logDuty(duty_id: string, date: string, status: 'done' | 'na' | 'cant', extra: { reason?: string; photo_path?: string } = {}) {
  return sb.from('duty_logs').insert({ duty_id, work_date: date, status, reason: extra.reason ?? null, photo_path: extra.photo_path ?? null })
}

/** หน้าที่ข้อนี้พาไปหน้าไหน */
export const dutyLink: Partial<Record<CheckKind, string>> = {
  auto_close: '/shift-close', auto_keg: '/kegs', auto_keg_swap: '/kegs', auto_stock: '/stock',
  auto_leave: '/team', auto_schedule: '/team', auto_receipts: '/accounting', auto_users: '/users', auto_unpaid: '/accounting',
  auto_owed: '/accounting', auto_keg_cost: '/kegs', auto_keg_due: '/accounting?due=1', auto_pos: '/accounting?tab=pos',
  auto_dupes: '/accounting?dupes=1', auto_month_report: '/accounting?export=prev',
}

/** การลงเวลาเข้าที่ยังไม่ออก + กะที่ทำ */
export interface Session { in_at: string; codes: string[]; date: string }
export async function currentSession(me: string): Promise<Session | null> {
  const { data } = await sb.from('attendance').select('kind, at, shift_codes').eq('profile_id', me)
    .gte('at', new Date(Date.now() - 20 * 3600e3).toISOString()).order('at', { ascending: false }).limit(1)
  const last = (data as { kind: string; at: string; shift_codes: string[] | null }[] | null)?.[0]
  if (!last || last.kind !== 'in') return null
  const date = bizDate(new Date(last.at))
  let codes = last.shift_codes ?? []
  if (!codes.length) {
    const { data: asg } = await sb.from('shift_assignments').select('shift_code, status').eq('profile_id', me).eq('work_date', date).maybeSingle()
    const a = asg as { shift_code: string | null; status: string } | null
    if (a?.status === 'work' && a.shift_code) codes = [a.shift_code]
  }
  return { in_at: last.at, codes, date }
}

/** หน้าที่ของกะนี้ทั้งหมด (ข้อบังคับก่อน) */
export async function myShiftDuties(me: string, s: Session): Promise<DutyRow[]> {
  const all = await loadDuties('staff')
  const mine = all.filter((d) => forShifts(d, s.codes) && onDay(d, s.date))
  const rows = await evaluate(mine, { since: s.in_at, me, date: s.date })
  return rows.sort((a, b) => Number(b.duty.required) - Number(a.duty.required) || a.duty.sort - b.duty.sort)
}

/** ข้อบังคับที่ยังค้าง (ไม่นับใบปิดกะ เพราะกำลังส่ง) */
export const blocking = (rows: DutyRow[], ignoreClose = true) =>
  rows.filter((r) => r.duty.required && r.state === 'todo' && !(ignoreClose && r.duty.check_kind === 'auto_close'))

/** บันทึกผลหน้าที่ตอนลงเวลาออก (ใช้ทำรายงาน %) */
export async function saveSession(me: string, s: Session) {
  const rows = await myShiftDuties(me, s)
  const items = rows.map((r) => ({ duty_id: r.duty.id, title: r.duty.title_th, required: r.duty.required,
    status: r.state === 'todo' ? (r.duty.check_kind === 'auto_close' ? 'done' : 'missed') : r.state }))
  await sb.from('duty_sessions').insert({ profile_id: me, in_at: s.in_at, work_date: s.date, shift_codes: s.codes, items })
}
