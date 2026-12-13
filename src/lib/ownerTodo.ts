import { sb, ymd, addDays } from './db'
import { loadPosMonth } from '../components/PosTab'

export interface KegCredit { default_days: number; brands: Record<string, number> }
export async function loadKegCredit(): Promise<KegCredit> {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'keg_credit').maybeSingle()
  const v = (data as { value: Partial<KegCredit> } | null)?.value ?? {}
  return { default_days: Number(v.default_days) || 20, brands: v.brands ?? {} }
}
/** วันเครดิตของแบรนด์ (จับชื่อแบบไม่สนตัวพิมพ์/ช่องว่าง) */
export function creditDays(c: KegCredit, brand: string | null | undefined) {
  const key = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const b = key(brand ?? '')
  const hit = Object.entries(c.brands).find(([k]) => b && key(k) && (b.includes(key(k)) || key(k).includes(b)))
  return hit ? Number(hit[1]) || c.default_days : c.default_days
}

export interface DueBeer { id: string; vendor: string | null; description: string | null; amount: number; entry_date: string; due: string }
/** ค่าเบียร์ที่ยังไม่จ่าย และครบกำหนดภายใน 3 วัน (หรือเลยแล้ว) */
export async function kegDue(): Promise<DueBeer[]> {
  const [c, { data }] = await Promise.all([
    loadKegCredit(),
    sb.from('ledger').select('id, vendor, description, amount, entry_date').eq('source', 'keg').eq('direction', 'expense').is('channel', null).order('entry_date'),
  ])
  const soon = addDays(ymd(), 3)
  return ((data as Omit<DueBeer, 'due'>[]) ?? []).map((x) => ({ ...x, amount: Number(x.amount), due: addDays(x.entry_date, creditDays(c, x.vendor)) })).filter((x) => x.due <= soon)
}

export type TodoKey = 'users' | 'leaves' | 'receipts' | 'unpaid' | 'owed' | 'keg_cost' | 'keg_due' | 'pos' | 'dupes' | 'clock' | 'month_report' | 'schedule'

/** เดือนก่อน (YYYY-MM) */
export const prevMonth = () => addDays(ymd().slice(0, 8) + '01', -1).slice(0, 7)

/** งานค้างของเจ้าของ: นับแต่ละเรื่อง (0 = เรียบร้อย) */
export async function ownerTodoCounts(keys: Set<TodoKey>): Promise<Partial<Record<TodoKey, number>>> {
  const out: Partial<Record<TodoKey, number>> = {}
  const jobs: Promise<void>[] = []
  const add = (k: TodoKey, f: () => Promise<number>) => { if (keys.has(k)) jobs.push(f().then((n) => { out[k] = n }).catch(() => { out[k] = 0 })) }
  const cnt = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0

  add('users', () => cnt(sb.from('profiles').select('id', { count: 'exact', head: true }).eq('active', false).is('approved_at', null)))
  add('leaves', () => cnt(sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending')))
  add('receipts', () => cnt(sb.from('receipts').select('id', { count: 'exact', head: true }).eq('status', 'pending')))
  add('unpaid', () => cnt(sb.from('ledger').select('id', { count: 'exact', head: true }).eq('direction', 'expense').is('channel', null).in('source', ['manual', 'receipt']).gte('entry_date', '2026-11-01')))
  add('owed', () => cnt(sb.from('ledger').select('id', { count: 'exact', head: true }).eq('channel', 'partner').is('reimbursed_at', null)))
  add('keg_cost', () => cnt(sb.from('kegs').select('id', { count: 'exact', head: true }).is('cost', null).neq('status', 'cleared').gte('received_at', '2026-12-05T00:00:00+07:00')))
  add('keg_due', async () => (await kegDue()).length)
  add('dupes', async () => { const { data, error } = await sb.rpc('possible_dup_expenses', { p_days: 60 }); return error ? 0 : ((data as unknown[]) ?? []).length })
  add('clock', async () => {
    // ลงเวลาเข้าไว้เกิน 12 ชม. แล้วยังไม่ออก = ลืม
    const { data } = await sb.from('attendance').select('profile_id, kind, at').gte('at', new Date(Date.now() - 48 * 3600e3).toISOString()).order('at')
    const last = new Map<string, { kind: string; at: string }>()
    for (const a of (data as { profile_id: string; kind: string; at: string }[]) ?? []) last.set(a.profile_id, a)
    return [...last.values()].filter((v) => v.kind === 'in' && Date.now() - Date.parse(v.at) > 12 * 3600e3).length
  })
  add('month_report', async () => {
    if (Number(ymd().slice(8, 10)) > 7) return 0
    const { data } = await sb.from('app_settings').select('value').eq('key', 'month_report').maybeSingle()
    return (data as { value: { last?: string } } | null)?.value?.last === prevMonth() ? 0 : 1
  })
  add('pos', async () => {
    const from = addDays(ymd(), -7)
    const pm = await loadPosMonth(from, addDays(ymd(), 1))
    const tol = Number(pm.cfg.tolerance ?? 100)
    const mismatch = pm.days.filter((d) => d.diff != null && Math.abs(d.diff) > tol).length
    // บิลกดวิธีชำระผิดที่ยังจับคู่ไม่ได้ (เฉพาะวันที่มีข้อมูล POS แล้ว)
    const { data: of } = await sb.from('payment_fixes').select('work_date').is('applied_at', null).gte('work_date', addDays(ymd(), -60))
    const fs = (of as { work_date: string }[] | null) ?? []
    let fixes = 0
    if (fs.length) {
      const fd = [...new Set(fs.map((f) => f.work_date))]
      const { data: pb } = await sb.from('pos_bills').select('business_date').in('business_date', fd.flatMap((d) => [addDays(d, -1), d, addDays(d, 1)]))
      const have = new Set(((pb as { business_date: string }[] | null) ?? []).map((b) => b.business_date))
      fixes = fs.filter((f) => [-1, 0, 1].some((k) => have.has(addDays(f.work_date, k)))).length
    }
    return mismatch + fixes
  })
  await Promise.all(jobs)
  return out
}
