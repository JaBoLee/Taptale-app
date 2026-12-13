// Edge Function: Sheet บัญชี "Tap&Tale บัญชี" (ไฟล์แยกจากไฟล์สำรอง อยู่ในโฟลเดอร์ Tap&Tale เดียวกัน)
// - pull: อ่านแท็บ "POS บิล" / "POS สินค้า" (Claude ของหุ้นส่วนวางข้อมูลดิบ) → pos_bills / pos_items (กันซ้ำด้วยเลขที่ใบเสร็จ)
// - push: เขียนแท็บที่แอปดูแล (รายการบัญชีที่ยืนยันแล้ว, รายละเอียดสินค้า, ยอดขายรายวัน, เงินสดรับ-จ่าย 2 ชุด, สรุปรายเดือน)
// โหมด: all (cron วันละครั้ง) | pull | push | setup · เรียกได้โดย cron token, service role, หรือเจ้าของ
// secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN (scope drive.file)
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

// ───────── logic.ts (รวมไว้ในไฟล์เดียว) ─────────
// ส่วนคำนวณล้วน (ไม่เรียก Google / ฐานข้อมูล) — ทดสอบได้ด้วย node --experimental-strip-types

type Entity = 'hp' | 'iew'
type PayKind = 'transfer' | 'cash' | 'card' | 'mixed' | 'other'
interface Rule { channel: string; from_date: string; entity: Entity }
interface PosBill {
  receipt_no: string; order_no: string | null; sold_at: string; business_date: string; sales_channel: string | null
  gross: number; discount: number; net: number; received: number; tip: number; service: number; qty: number | null
  items: string | null; payment: string | null; pay_kind: PayKind
}
interface PosItem { receipt_no: string; line: number; sold_at: string; business_date: string; name: string; qty: number; amount: number; discount: number }

const ENTITY_TH: Record<Entity, string> = { hp: 'ห้างหุ้นส่วน', iew: 'อิ้ว' }
const CAT_TH: Record<string, string> = {
  food: 'วัตถุดิบอาหาร', beer: 'เบียร์', supplies: 'ของใช้ในร้าน', utilities: 'ค่าน้ำค่าไฟ', rent: 'ค่าเช่า', wages: 'ค่าแรง',
  transport: 'ค่าขนส่ง', marketing: 'การตลาด', repair: 'ซ่อมบำรุง', fees: 'ค่าธรรมเนียม', equipment: 'อุปกรณ์',
  sales: 'ยอดขาย', keg_sale: 'ขายถัง', other: 'อื่น ๆ',
}
const CH_TH: Record<string, string> = { transfer: 'โอน/QR', cash: 'เงินสด', card: 'บัตร', mixed: 'จ่ายผสม', other: 'อื่น ๆ', owner_cash: 'เงินสดเจ้าของ', partner: 'หุ้นส่วนจ่ายก่อน' }

/** หัวตารางของแท็บ POS (ตรงกับไฟล์ export ของ POS ทุกคอลัมน์ ให้วางได้ทันที) */
const POS_BILL_HEAD = ['เวลา', 'เลขที่คำสั่งซื้อ', 'เลขที่ใบเสร็จ', 'ช่องทาง', 'ช่องทางการขาย', 'ยอดขายรวม (฿)', 'ยอดขายสุทธิ (฿)', 'จำนวนก่อนหักภาษี (฿)',
  'จำนวนยกเว้นภาษี (฿)', 'จำนวน', 'รายละเอียดรายการ', 'วิธีการชำระเงิน', 'ค่าบริการเพิ่มเติม (฿)', 'ภาษี / จำนวนภาษี (฿)', 'ส่วนลด (฿)', 'การปัดเศษ (฿)',
  'ทิป (฿)', 'ค่าจัดส่ง (฿)', 'ยอดที่ได้รับ (฿)', 'พนักงานเสิร์ฟ', 'แคชเชียร์']
const POS_ITEM_HEAD = ['เวลา', 'เลขออเดอร์', 'เลขที่ใบเสร็จ', 'ช่องทาง', 'ช่องทางการขาย', 'ชื่อสินค้า', 'จำนวน', 'อัตราภาษี', 'ยอดขาย (฿)', 'ส่วนลด (฿)', 'ภาษี (฿)']

const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : 0 }
const r2 = (n: number) => Math.round(n * 100) / 100
const posKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase()

/** "2026-11-29 15:23" (เวลาไทย) → ISO + วันทำการ (ก่อนเวลาตัดวัน = วันก่อนหน้า) */
function parseTime(v: unknown, cutoffHour: number): { iso: string; bdate: string } | null {
  let s = String(v ?? '').trim()
  if (typeof v === 'number') { // ค่าวันที่แบบ serial ของ Sheets
    const ms = Math.round((v - 25569) * 864e5)
    s = new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/)
  if (!m) return null
  const [, y, mo, d, h, mi] = m
  const p = (x: string) => x.padStart(2, '0')
  const iso = `${y}-${p(mo)}-${p(d)}T${p(h)}:${mi}:00+07:00`
  const local = Date.UTC(+y, +mo - 1, +d, +h, +mi) - cutoffHour * 3600e3
  return { iso, bdate: new Date(local).toISOString().slice(0, 10) }
}

function payKind(p: unknown): PayKind {
  const s = String(p ?? '').toLowerCase()
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean)
  const one = (x: string): PayKind => (/qr|transfer|promptpay|โอน/.test(x) ? 'transfer' : /cash|เงินสด/.test(x) ? 'cash' : /card|credit|debit|บัตร/.test(x) ? 'card' : 'other')
  if (!parts.length) return 'other'
  const kinds = new Set(parts.map(one))
  return kinds.size > 1 ? 'mixed' : [...kinds][0]
}

const isSummary = (v: unknown) => { const s = String(v ?? '').trim(); return !s || s.startsWith('\\') }

/** แถวจากแท็บ "POS บิล" (แถวแรก = หัวตาราง) → บิล */
function parseBills(values: unknown[][], cutoffHour: number): PosBill[] {
  if (!values.length) return []
  const head = values[0].map((h) => String(h ?? '').trim())
  const c = (name: string) => head.indexOf(name)
  const iT = c('เวลา'), iR = c('เลขที่ใบเสร็จ')
  if (iT < 0 || iR < 0) throw new Error('pos_bills_header')
  const out = new Map<string, PosBill>()
  for (const row of values.slice(1)) {
    if (isSummary(row[iT]) || isSummary(row[iR])) continue
    const t = parseTime(row[iT], cutoffHour); if (!t) continue
    const g = (n: string) => (c(n) >= 0 ? row[c(n)] : null)
    const pay = g('วิธีการชำระเงิน')
    out.set(String(row[iR]).trim(), {
      receipt_no: String(row[iR]).trim(), order_no: g('เลขที่คำสั่งซื้อ') ? String(g('เลขที่คำสั่งซื้อ')) : null,
      sold_at: t.iso, business_date: t.bdate, sales_channel: g('ช่องทางการขาย') ? String(g('ช่องทางการขาย')) : null,
      gross: num(g('ยอดขายรวม (฿)')), discount: num(g('ส่วนลด (฿)')), net: num(g('ยอดขายสุทธิ (฿)')), received: num(g('ยอดที่ได้รับ (฿)')),
      tip: num(g('ทิป (฿)')), service: num(g('ค่าบริการเพิ่มเติม (฿)')), qty: g('จำนวน') == null ? null : num(g('จำนวน')),
      items: g('รายละเอียดรายการ') ? String(g('รายละเอียดรายการ')) : null, payment: pay ? String(pay) : null, pay_kind: payKind(pay),
    })
  }
  return [...out.values()]
}

/** แถวจากแท็บ "POS สินค้า" → รายการสินค้า (วางซ้ำได้: ใช้กลุ่มแถวติดกันชุดสุดท้ายของแต่ละใบเสร็จ) */
function parseItems(values: unknown[][], cutoffHour: number): PosItem[] {
  if (!values.length) return []
  const head = values[0].map((h) => String(h ?? '').trim())
  const c = (name: string) => head.indexOf(name)
  const iT = c('เวลา'), iR = c('เลขที่ใบเสร็จ'), iN = c('ชื่อสินค้า')
  if (iT < 0 || iR < 0 || iN < 0) throw new Error('pos_items_header')
  const blocks = new Map<string, PosItem[]>()
  let prev = ''
  for (const row of values.slice(1)) {
    if (isSummary(row[iT]) || isSummary(row[iR])) { prev = ''; continue }
    const t = parseTime(row[iT], cutoffHour); if (!t) continue
    const rno = String(row[iR]).trim()
    if (rno !== prev) blocks.set(rno, []) // เริ่มกลุ่มใหม่ของใบเสร็จนี้ (กลุ่มเก่าถูกแทน)
    prev = rno
    const list = blocks.get(rno)!
    list.push({ receipt_no: rno, line: list.length, sold_at: t.iso, business_date: t.bdate, name: String(row[iN] ?? '').trim(),
      qty: num(row[c('จำนวน')]), amount: num(row[c('ยอดขาย (฿)')]), discount: c('ส่วนลด (฿)') >= 0 ? num(row[c('ส่วนลด (฿)')]) : 0 })
  }
  return [...blocks.values()].flat()
}

function entityFor(rules: Rule[], channel: string, date: string): Entity {
  const ch = ['transfer', 'cash', 'card'].includes(channel) ? channel : channel === 'owner_cash' ? 'cash' : 'other'
  const hit = rules.filter((r) => r.channel === ch && r.from_date <= date).sort((a, b) => (a.from_date < b.from_date ? 1 : -1))[0]
  return hit?.entity ?? 'iew'
}

/** เงินของบิลแยกตามช่องทาง (บิลจ่ายผสมที่ยังไม่แบ่ง → mixed) */
function billParts(b: { received: number; pay_kind: PayKind; split?: Record<string, number> | null }): Record<string, number> {
  if (b.split && Object.keys(b.split).length) return Object.fromEntries(Object.entries(b.split).map(([k, v]) => [k, num(v)]))
  return { [b.pay_kind]: b.received }
}

interface DayRow {
  date: string; bills: number; gross: number; discount: number; received: number
  transfer: number; cash: number; card: number; mixed: number; other: number
  hp: number; iew: number; unsplit: number
  beer: number; food: number; drink: number; other_cat: number
  shift_total: number | null; diff: number | null
}

function dailyRows(bills: (PosBill & { split?: Record<string, number> | null })[], items: PosItem[], rules: Rule[],
  catOf: (name: string) => string, shiftByDate: Map<string, number>): DayRow[] {
  const days = new Map<string, DayRow>()
  const day = (d: string) => {
    let x = days.get(d)
    if (!x) days.set(d, x = { date: d, bills: 0, gross: 0, discount: 0, received: 0, transfer: 0, cash: 0, card: 0, mixed: 0, other: 0, hp: 0, iew: 0, unsplit: 0,
      beer: 0, food: 0, drink: 0, other_cat: 0, shift_total: null, diff: null })
    return x
  }
  for (const b of bills) {
    const x = day(b.business_date)
    x.bills++; x.gross += b.gross; x.discount += b.discount; x.received += b.received
    for (const [ch, amt] of Object.entries(billParts(b))) {
      const k = (['transfer', 'cash', 'card', 'mixed'].includes(ch) ? ch : 'other') as 'transfer' | 'cash' | 'card' | 'mixed' | 'other'
      x[k] += amt
      if (k === 'mixed') x.unsplit += amt
      else x[entityFor(rules, k, b.business_date)] += amt
    }
  }
  for (const it of items) {
    const x = day(it.business_date)
    const cat = catOf(it.name)
    const v = it.amount - it.discount
    if (cat === 'beer') x.beer += v; else if (cat === 'food') x.food += v; else if (cat === 'drink') x.drink += v; else x.other_cat += v
  }
  for (const x of days.values()) {
    const s = shiftByDate.get(x.date)
    x.shift_total = s ?? null
    x.diff = s == null ? null : r2(x.received - s)
    for (const k of Object.keys(x) as (keyof DayRow)[]) if (typeof x[k] === 'number') (x as unknown as Record<string, number>)[k] = r2(x[k] as number)
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
}

// ───────── บิลที่พนักงานกดวิธีชำระผิดใน POS (payment_fixes) ─────────
type FixPay = 'cash' | 'qr' | 'card'
interface PayFix { id: string; work_date: string; bill_no: string | null; amount: number; recorded_as: FixPay; actual: FixPay; receipt_no?: string | null; applied_at?: string | null }
const fixKind = (p: FixPay): 'transfer' | 'cash' | 'card' => (p === 'qr' ? 'transfer' : p)
const digits = (s: string | null | undefined) => String(s ?? '').replace(/\D/g, '')

/** บิล POS ที่น่าจะเป็นบิลที่กดผิด: วันทำการ ±1 วัน · ยังไม่ถูกแบ่ง/แก้ · ช่องทางตรงกับที่กดผิด · ยอดพอ · เลขบิลตรง (ถ้าพนักงานใส่) */
function fixCandidates<B extends { receipt_no: string; order_no: string | null; business_date: string; received: number; pay_kind: PayKind; split?: Record<string, number> | null }>(f: PayFix, bills: B[]): B[] {
  const rec = fixKind(f.recorded_as)
  const no = digits(f.bill_no)
  return bills.filter((b) => Math.abs(Date.parse(b.business_date) - Date.parse(f.work_date)) <= 864e5 && !(b.split && Object.keys(b.split).length)
    && b.pay_kind === rec && Number(b.received) + 0.005 >= Number(f.amount)
    && (!no || digits(b.receipt_no).endsWith(no) || digits(b.order_no).endsWith(no)))
}

/** ยอดของบิลหลังแก้: ทั้งบิล → ช่องทางจริง · บางส่วน → แบ่งเป็นช่องทางที่กด + ช่องทางจริง */
function fixSplit(f: PayFix, b: { received: number }): Record<string, number> {
  const act = fixKind(f.actual), rec = fixKind(f.recorded_as)
  const rest = r2(Number(b.received) - Number(f.amount))
  return rest > 0.004 ? { [rec]: rest, [act]: r2(Number(f.amount)) } : { [act]: r2(Number(b.received)) }
}

/** ตั้งแต่วันนี้ ยอดขายมาจากใบปิดกะ (พนักงานกรอกตามใบ Handover) แทนข้อมูล POS · ก่อนวันนี้ใช้ POS เดิม ไม่แตะ */
const CLOSE_SALES_FROM = '2026-12-13'
interface CloseRow { id: string; closed_at: string; bill_count: number | null; bill_total: number | null; pay_qr: number | null; pay_cash: number | null; pay_card: number | null }
interface CloseFix { shift_close_id: string | null; amount: number; recorded_as: string; actual: string }
const CH_OF: Record<string, 'transfer' | 'cash' | 'card'> = { qr: 'transfer', cash: 'cash', card: 'card' }
const bizDay = (closedAt: string, cutoff: number) => new Date(new Date(closedAt).getTime() + 7 * 3600e3 - cutoff * 3600e3).toISOString().slice(0, 10)

/** ยอดขายรายวันจากใบปิดกะ (หลังแก้ช่องทางที่กดผิด) · ใบที่ไม่มียอดแยกช่องทาง = ไม่นับ */
function closeDayRows(closes: CloseRow[], fixes: CloseFix[], rules: Rule[], cutoff: number): DayRow[] {
  const days = new Map<string, DayRow>()
  for (const c of closes) {
    if (c.pay_qr == null && c.pay_cash == null && c.pay_card == null) continue
    const d = bizDay(c.closed_at, cutoff)
    if (d < CLOSE_SALES_FROM) continue
    let x = days.get(d)
    if (!x) days.set(d, x = { date: d, bills: 0, gross: 0, discount: 0, received: 0, transfer: 0, cash: 0, card: 0, mixed: 0, other: 0, hp: 0, iew: 0, unsplit: 0,
      beer: 0, food: 0, drink: 0, other_cat: 0, shift_total: null, diff: null })
    const ch = { transfer: num(c.pay_qr), cash: num(c.pay_cash), card: num(c.pay_card) }
    for (const f of fixes.filter((f) => f.shift_close_id === c.id)) {
      if (CH_OF[f.recorded_as]) ch[CH_OF[f.recorded_as]] -= num(f.amount)
      if (CH_OF[f.actual]) ch[CH_OF[f.actual]] += num(f.amount)
    }
    x.bills += num(c.bill_count)
    for (const k of ['transfer', 'cash', 'card'] as const) { x[k] += ch[k]; x.received += ch[k]; x[entityFor(rules, k, d)] += ch[k] }
    x.gross = x.received
    x.shift_total = (x.shift_total ?? 0) + num(c.bill_total)
  }
  for (const x of days.values()) {
    x.diff = x.shift_total == null ? null : r2(x.received - x.shift_total)
    for (const k of Object.keys(x) as (keyof DayRow)[]) if (typeof x[k] === 'number') (x as unknown as Record<string, number>)[k] = r2(x[k] as number)
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
}


const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const TZ = 'Asia/Bangkok'
const nowTh = () => new Date().toLocaleString('sv-SE', { timeZone: TZ })

const T = {
  ledger: 'รายการบัญชี', lines: 'รายละเอียดสินค้า', posBills: 'POS บิล', posItems: 'POS สินค้า', daily: 'ยอดขายรายวัน',
  cashHp: 'เงินสดรับ-จ่าย ห้างหุ้นส่วน', cashIew: 'เงินสดรับ-จ่าย อิ้ว', month: 'สรุปรายเดือน', log: 'log',
}
const APP_TABS = [T.ledger, T.lines, T.daily, T.cashHp, T.cashIew, T.month, T.log]

// ───────── Google ─────────
async function googleToken(): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('GOOGLE_CLIENT_ID') ?? '', client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '',
      refresh_token: Deno.env.get('GOOGLE_REFRESH_TOKEN') ?? '', grant_type: 'refresh_token' }),
  })
  const d = await res.json()
  if (!d.access_token) throw new Error('google_auth: ' + JSON.stringify(d))
  return d.access_token
}
async function g(token: string, url: string, init: RequestInit = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })
    const text = await res.text()
    if ((res.status === 429 || res.status === 503) && attempt < 5) { await new Promise((r) => setTimeout(r, Math.min(30000, 4000 * 2 ** attempt))); continue }
    if (!res.ok) throw new Error(`google ${res.status} ${url.split('?')[0]}: ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : {}
  }
}
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
const enc = (title: string) => encodeURIComponent(`'${title}'`)

interface AState { sheet_id?: string; sheet_url?: string; last_pull?: string; last_push?: string; last_error?: string | null }

async function exists(token: string, id?: string) {
  if (!id) return false
  try { const f = await g(token, `https://www.googleapis.com/drive/v3/files/${id}?fields=id,trashed`); return !f.trashed } catch { return false }
}

/** หา/สร้างไฟล์ Sheet บัญชีในโฟลเดอร์ Tap&Tale เดียวกับไฟล์สำรอง + แท็บครบ + ล็อกแท็บที่แอปดูแล */
async function ensureSheet(token: string, sb: SupabaseClient): Promise<AState & { sheet_id: string }> {
  const { data: gs } = await sb.from('app_settings').select('value').eq('key', 'google').maybeSingle()
  const google = (gs?.value ?? {}) as { folder_id?: string }
  let folder = google.folder_id
  if (!(await exists(token, folder))) {
    const f = await g(token, 'https://www.googleapis.com/drive/v3/files', { method: 'POST', body: JSON.stringify({ name: 'Tap&Tale', mimeType: 'application/vnd.google-apps.folder' }) })
    folder = f.id
    await sb.from('app_settings').upsert({ key: 'google', value: { ...google, folder_id: folder, photos_folder_id: undefined, sheet_id: undefined }, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  }
  const { data: as } = await sb.from('app_settings').select('value').eq('key', 'account_sheet').maybeSingle()
  const st = (as?.value ?? {}) as AState
  let fresh = false
  if (!(await exists(token, st.sheet_id))) {
    const f = await g(token, 'https://www.googleapis.com/drive/v3/files', { method: 'POST',
      body: JSON.stringify({ name: 'Tap&Tale บัญชี', mimeType: 'application/vnd.google-apps.spreadsheet', parents: [folder] }) })
    st.sheet_id = f.id; st.sheet_url = `https://docs.google.com/spreadsheets/d/${f.id}/edit`; fresh = true
  }
  // แท็บครบตามลำดับ (POS ไว้ท้าย ให้หุ้นส่วนหาเจอง่าย)
  const meta = await g(token, `${SHEETS}/${st.sheet_id}?fields=sheets(properties(sheetId,title),protectedRanges(protectedRangeId))`)
  const have = new Map<string, { id: number; prot: boolean }>(
    (meta.sheets ?? []).map((s: { properties: { title: string; sheetId: number }; protectedRanges?: unknown[] }) => [s.properties.title, { id: s.properties.sheetId, prot: !!s.protectedRanges?.length }]))
  const order = [T.month, T.daily, T.ledger, T.lines, T.cashHp, T.cashIew, T.posBills, T.posItems, T.log]
  const add = order.filter((t) => !have.has(t)).map((title) => ({ addSheet: { properties: { title } } }))
  if (add.length) {
    const r = await g(token, `${SHEETS}/${st.sheet_id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: add }) })
    for (const rep of r.replies ?? []) if (rep.addSheet) have.set(rep.addSheet.properties.title, { id: rep.addSheet.properties.sheetId, prot: false })
  }
  const reqs: unknown[] = []
  if (fresh && have.has('Sheet1')) reqs.push({ deleteSheet: { sheetId: have.get('Sheet1')!.id } })
  for (const t of APP_TABS) {
    const s = have.get(t)
    if (s && !s.prot) reqs.push({ addProtectedRange: { protectedRange: { range: { sheetId: s.id }, description: 'แอปเขียนให้อัตโนมัติ · แก้ที่แอป', warningOnly: false, editors: { users: [] } } } })
  }
  for (const [t, head] of [[T.posBills, POS_BILL_HEAD], [T.posItems, POS_ITEM_HEAD]] as const) {
    const s = have.get(t)!
    reqs.push({ updateSheetProperties: { properties: { sheetId: s.id, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } })
    const cur = await g(token, `${SHEETS}/${st.sheet_id}/values/${enc(t)}!A1:A1`)
    if (!cur.values?.length) await g(token, `${SHEETS}/${st.sheet_id}/values/${enc(t)}!A1?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [head] }) })
  }
  if (reqs.length) await g(token, `${SHEETS}/${st.sheet_id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: reqs }) })
  await saveState(sb, st)
  return st as AState & { sheet_id: string }
}
async function saveState(sb: SupabaseClient, st: AState) {
  await sb.from('app_settings').upsert({ key: 'account_sheet', value: st, updated_at: new Date().toISOString() }, { onConflict: 'key' })
}
async function writeTab(token: string, sheetId: string, title: string, rows: unknown[][]) {
  await g(token, `${SHEETS}/${sheetId}/values/${enc(title)}:clear`, { method: 'POST', body: '{}' })
  const values = rows.map((r) => r.map((v) => (v == null ? '' : v)))
  await g(token, `${SHEETS}/${sheetId}/values/${enc(title)}!A1?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values }) })
}
async function appendLog(token: string, sheetId: string, row: unknown[]) {
  await g(token, `${SHEETS}/${sheetId}/values/${enc(T.log)}!A1:append?valueInputOption=RAW`, { method: 'POST', body: JSON.stringify({ values: [row] }) })
}

// ───────── Data ─────────
async function allRows<Tp = Record<string, unknown>>(sb: SupabaseClient, table: string, select = '*', order = 'created_at'): Promise<Tp[]> {
  const out: Tp[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(select).order(order).range(from, from + 999)
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...((data ?? []) as Tp[]))
    if (!data || data.length < 1000) break
  }
  return out
}

async function pull(token: string, sheetId: string, sb: SupabaseClient, cutoff: number) {
  const get = async (t: string) => (await g(token, `${SHEETS}/${sheetId}/values/${enc(t)}!A1:Z?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`)).values ?? []
  const bills = parseBills(await get(T.posBills), cutoff)
  const items = parseItems(await get(T.posItems), cutoff)
  for (let i = 0; i < bills.length; i += 500) {
    const { error } = await sb.from('pos_bills').upsert(bills.slice(i, i + 500).map((b) => ({ ...b, imported_at: new Date().toISOString() })), { onConflict: 'receipt_no' })
    if (error) throw new Error('pos_bills: ' + error.message)
  }
  // รายการสินค้า: แทนของเดิมทั้งใบเสร็จ
  const rnos = [...new Set(items.map((i) => i.receipt_no))]
  for (let i = 0; i < rnos.length; i += 200) {
    const chunk = rnos.slice(i, i + 200)
    await sb.from('pos_items').delete().in('receipt_no', chunk)
    const rows = items.filter((it) => chunk.includes(it.receipt_no))
    const { error } = await sb.from('pos_items').insert(rows)
    if (error) throw new Error('pos_items: ' + error.message)
  }
  // ชื่อเมนูใหม่ที่ยังไม่จัดหมวด → ใส่ไว้เป็น "อื่น ๆ" ให้บอสจัดในแอป
  const keys = [...new Set(items.map((i) => posKey(i.name)).filter(Boolean))]
  if (keys.length) await sb.from('pos_menu_map').upsert(keys.map((k) => ({ pos_key: k })), { onConflict: 'pos_key', ignoreDuplicates: true })
  const fixed = await applyFixes(sb)
  return { bills: bills.length, items: items.length, mixed: bills.filter((b) => b.pay_kind === 'mixed').length, fixed }
}

/** บิลที่กดวิธีชำระผิด: จับคู่เองเมื่อพนักงานใส่เลขบิลและเจอบิลเดียว · ที่เหลือรอเจ้าของเลือกในแอป */
async function applyFixes(sb: SupabaseClient) {
  const { data: fx } = await sb.from('payment_fixes').select('id, work_date, bill_no, amount, recorded_as, actual').is('applied_at', null).not('bill_no', 'is', null).lt('work_date', CLOSE_SALES_FROM)
  const fixes = (fx as PayFix[] | null) ?? []
  if (!fixes.length) return 0
  const dates = fixes.map((f) => f.work_date).sort()
  const d0 = new Date(Date.parse(dates[0]) - 864e5).toISOString().slice(0, 10), d1 = new Date(Date.parse(dates[dates.length - 1]) + 864e5).toISOString().slice(0, 10)
  const { data: bl } = await sb.from('pos_bills').select('receipt_no, order_no, business_date, received, pay_kind, split').gte('business_date', d0).lte('business_date', d1)
  const bills = ((bl as (PosBill & { split: Record<string, number> | null })[] | null) ?? []).map((b) => ({ ...b, received: Number(b.received) }))
  let n = 0
  for (const f of fixes) {
    const c = fixCandidates(f, bills)
    if (c.length !== 1) continue
    const split = fixSplit(f, c[0])
    const { error } = await sb.from('pos_bills').update({ split }).eq('receipt_no', c[0].receipt_no).is('split', null)
    if (error) continue
    c[0].split = split
    await sb.from('payment_fixes').update({ receipt_no: c[0].receipt_no, applied_at: new Date().toISOString(), applied_by: 'auto' }).eq('id', f.id)
    n++
  }
  return n
}

interface Led {
  id: string; entry_date: string; direction: 'income' | 'expense'; amount: number; category: string | null; vendor: string | null; description: string | null
  doc_no: string | null; source: string; receipt_id: string | null; cash_movement_id: string | null; channel: string | null; holder_id: string | null
  invoice_to_hp: boolean; entity: Entity | null; evidence_url: string | null; needs_check: string | null; created_by: string | null; created_at: string
}

async function push(token: string, sheetId: string, sb: SupabaseClient, cutoff: number, tolerance: number) {
  const [ledAll, receipts, profiles, lines, rulesRaw, billsAll, itemsAll, map, closes, cfix] = await Promise.all([
    allRows<Led>(sb, 'ledger'),
    allRows<{ id: string; status: string; drive_url: string | null }>(sb, 'receipts', 'id, status, drive_url'),
    allRows<{ id: string; display_name: string | null; username: string }>(sb, 'profiles', 'id, display_name, username', 'id'),
    allRows<Record<string, unknown>>(sb, 'ledger_lines'),
    allRows<Rule>(sb, 'entity_rules', 'channel, from_date, entity', 'id'),
    allRows<PosBill & { split: Record<string, number> | null }>(sb, 'pos_bills', '*', 'sold_at'),
    allRows<PosItem>(sb, 'pos_items', '*', 'sold_at'),
    allRows<{ pos_key: string; category: string }>(sb, 'pos_menu_map', 'pos_key, category', 'pos_key'),
    allRows<CloseRow>(sb, 'shift_closes', 'id, closed_at, bill_count, bill_total, pay_qr, pay_cash, pay_card', 'closed_at'),
    allRows<CloseFix>(sb, 'payment_fixes', 'shift_close_id, amount, recorded_as, actual', 'created_at'),
  ])
  // ตั้งแต่ CLOSE_SALES_FROM ยอดขายมาจากใบปิดกะ · POS ก่อนหน้าเป็นประวัติ
  const bills = billsAll.filter((b) => b.business_date < CLOSE_SALES_FROM), items = itemsAll.filter((i) => i.business_date < CLOSE_SALES_FROM)
  const rcp = new Map(receipts.map((r) => [r.id, r]))
  const who = (id: string | null) => { const p = profiles.find((x) => x.id === id); return p ? p.display_name || p.username : '' }
  // ยืนยันแล้ว = ไม่ได้ผูกกับใบเสร็จที่ยังรอตรวจ · ยอดขายมาจาก POS (ไม่ใช้รายการ source pos เดิม)
  const led = ledAll.filter((e) => e.source !== 'pos' && !(e.receipt_id && rcp.get(e.receipt_id)?.status === 'pending'))
  const entOf = (e: Led): Entity => e.entity ?? (e.direction === 'expense' ? (e.invoice_to_hp ? 'hp' : 'iew') : entityFor(rulesRaw, e.channel ?? 'other', e.entry_date))
  const sourceTh: Record<string, string> = { receipt: 'รับของ/ใบเสร็จ', manual: 'ลงเอง', cash_drawer: 'เงินลิ้นชัก', keg_sale: 'ขายถัง', import: 'บัญชีเก่า', keg: 'รับถังเบียร์' }
  const sorted = led.slice().sort((a, b) => (a.entry_date === b.entry_date ? (a.created_at < b.created_at ? 1 : -1) : a.entry_date < b.entry_date ? 1 : -1))

  const ledgerRows: unknown[][] = [['รหัส', 'วันที่', 'ประเภท', 'หมวด', 'ผู้ขาย / รายละเอียด', 'เลขที่', 'จำนวนเงิน', 'จ่าย/รับด้วย', 'ในนาม', 'ใบเสร็จในนามห้าง', 'ใครถือเงิน', 'บันทึกโดย', 'ที่มา', 'รูปใบเสร็จ']]
  for (const e of sorted) {
    ledgerRows.push([e.id.slice(0, 8), e.entry_date, e.direction === 'income' ? 'รายรับ' : 'รายจ่าย', CAT_TH[e.category ?? 'other'] ?? e.category ?? '',
      [e.vendor, e.description].filter(Boolean).join(' · '), e.doc_no ?? '', r2(Number(e.amount)),
      e.source === 'cash_drawer' ? 'เงินสดลิ้นชัก' : CH_TH[e.channel ?? ''] ?? '', ENTITY_TH[entOf(e)], e.direction === 'expense' ? (e.invoice_to_hp ? 'ใช่' : '') : '',
      e.channel === 'owner_cash' || e.channel === 'partner' ? who(e.holder_id) : '', who(e.created_by), sourceTh[e.source] ?? e.source, e.receipt_id ? rcp.get(e.receipt_id)?.drive_url ?? '' : ''])
  }
  if (ledgerRows.length === 1) ledgerRows.push(['(ยังไม่มีรายการที่ยืนยันแล้ว)'])

  const lineRows: unknown[][] = [['รหัสรายการ', 'วันที่', 'ผู้ขาย', 'เลขที่', 'สินค้า', 'จำนวน', 'หน่วย', 'ราคา/หน่วย', 'รวม', 'เข้าสต๊อก']]
  for (const e of sorted) {
    const ls = lines.filter((l) => l.ledger_id === e.id || (e.cash_movement_id && l.cash_movement_id === e.cash_movement_id) || (e.receipt_id && l.receipt_id === e.receipt_id))
    const seen = new Set<string>()
    for (const l of ls.sort((a, b) => num(a.sort) - num(b.sort))) {
      if (seen.has(String(l.id))) continue; seen.add(String(l.id))
      lineRows.push([e.id.slice(0, 8), e.entry_date, e.vendor ?? '', e.doc_no ?? '', l.description, num(l.qty), l.unit ?? '', num(l.unit_price), num(l.amount), l.stock_event_id ? num(l.stock_qty) : ''])
    }
  }

  // ยอดขายรายวัน (จาก POS) + เทียบใบปิดกะ
  const cat = new Map(map.map((m) => [m.pos_key, m.category]))
  const shiftBy = new Map<string, number>()
  for (const c of closes) {
    if (c.bill_total == null) continue
    const d = new Date(new Date(c.closed_at).getTime() + 7 * 3600e3 - cutoff * 3600e3).toISOString().slice(0, 10)
    shiftBy.set(d, (shiftBy.get(d) ?? 0) + Number(c.bill_total))
  }
  const days = [...dailyRows(bills, items, rulesRaw, (n) => cat.get(posKey(n)) ?? 'other', shiftBy), ...closeDayRows(closes, cfix, rulesRaw, cutoff)]
  const dailyTab: unknown[][] = [['วันทำการ', 'บิล', 'ยอดขายรวม', 'ส่วนลด', 'ยอดรับจริง', 'โอน/QR', 'เงินสด', 'บัตร', 'จ่ายผสม (รอแบ่ง)', 'อื่น ๆ', 'ในนามห้าง', 'ในนามอิ้ว',
    'เบียร์', 'อาหาร', 'เครื่องดื่ม', 'อื่น ๆ (เมนู)', 'ยอดใบปิดกะ', 'ต่าง', 'เกินค่าคลาดเคลื่อน']]
  for (const d of days) dailyTab.push([d.date, d.bills, d.gross, d.discount, d.received, d.transfer, d.cash, d.card, d.mixed, d.other, d.hp, d.iew,
    d.beer, d.food, d.drink, d.other_cat, d.shift_total ?? '', d.diff ?? '', d.diff != null && Math.abs(d.diff) > tolerance ? 'ใช่' : ''])

  // รายงานเงินสดรับ-จ่าย (แยกผู้เสียภาษี): รายวัน + รวมรายเดือน
  const cashReport = (ent: Entity) => {
    const rows: { d: string; item: string; inc: number; exp: number; note: string }[] = []
    for (const d of days) {
      const amt = ent === 'hp' ? d.hp : d.iew
      if (amt) rows.push({ d: d.date, item: 'ขายสินค้า/บริการ (POS)', inc: amt, exp: 0, note: `${d.bills} บิล` })
    }
    for (const e of led) if (entOf(e) === ent) rows.push({ d: e.entry_date, item: [CAT_TH[e.category ?? 'other'] ?? '', e.vendor].filter(Boolean).join(' · '),
      inc: e.direction === 'income' ? Number(e.amount) : 0, exp: e.direction === 'expense' ? Number(e.amount) : 0, note: e.doc_no ? `เลขที่ ${e.doc_no}` : '' })
    rows.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
    const out: unknown[][] = [[`รายงานเงินสดรับ-จ่าย · ${ENTITY_TH[ent]}`], ['วันที่', 'รายการ', 'รับ', 'จ่าย', 'หมายเหตุ']]
    let month = '', inc = 0, exp = 0
    const flush = () => { if (month) out.push([`รวม ${month}`, '', r2(inc), r2(exp), `คงเหลือ ${r2(inc - exp)}`], []) }
    for (const r of rows) {
      if (r.d.slice(0, 7) !== month) { flush(); month = r.d.slice(0, 7); inc = 0; exp = 0 }
      out.push([r.d, r.item, r.inc ? r2(r.inc) : '', r.exp ? r2(r.exp) : '', r.note]); inc += r.inc; exp += r.exp
    }
    flush()
    return out
  }

  // สรุปรายเดือน
  const months = new Map<string, Record<string, number>>()
  const mm = (k: string) => { let x = months.get(k); if (!x) months.set(k, x = {}); return x }
  const add = (o: Record<string, number>, k: string, v: number) => { o[k] = (o[k] ?? 0) + v }
  for (const d of days) { const o = mm(d.date.slice(0, 7)); add(o, 'sales', d.received); add(o, 'sales_hp', d.hp); add(o, 'sales_iew', d.iew); add(o, 'unsplit', d.unsplit)
    add(o, 'transfer', d.transfer); add(o, 'cash', d.cash); add(o, 'card', d.card); add(o, 'bills', d.bills) }
  const expCats = ['beer', 'food', 'supplies', 'utilities', 'rent', 'wages', 'transport', 'marketing', 'repair', 'fees', 'equipment', 'other']
  for (const e of led) {
    const o = mm(e.entry_date.slice(0, 7)); const ent = entOf(e); const a = Number(e.amount)
    if (e.direction === 'income' && e.source === 'import' && e.category === 'sales') { // ยอดขายจากบัญชีเก่า (ก่อนมี POS)
      add(o, 'sales', a); add(o, `sales_${ent}`, a); add(o, ['transfer', 'cash', 'card'].includes(e.channel ?? '') ? e.channel! : 'transfer', a)
    } else if (e.direction === 'income') { add(o, 'oinc', a); add(o, `oinc_${ent}`, a) } else { add(o, 'exp', a); add(o, `exp_${ent}`, a); add(o, `c_${expCats.includes(e.category ?? '') ? e.category : 'other'}`, a) }
  }
  const monthTab: unknown[][] = [['เดือน', 'บิล', 'ยอดขาย POS', 'โอน/QR', 'เงินสด', 'บัตร', 'รายรับอื่น', 'รายจ่าย', 'กำไรขั้นต้น',
    'ห้าง: รายรับ', 'ห้าง: รายจ่าย', 'ห้าง: คงเหลือ', 'อิ้ว: รายรับ', 'อิ้ว: รายจ่าย', 'อิ้ว: คงเหลือ', 'จ่ายผสมรอแบ่ง', ...expCats.map((c) => `จ่าย: ${CAT_TH[c]}`)]]
  for (const [k, o] of [...months.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
    const v = (x: string) => r2(o[x] ?? 0)
    const incHp = v('sales_hp') + v('oinc_hp'), incIew = v('sales_iew') + v('oinc_iew')
    monthTab.push([k, v('bills'), v('sales'), v('transfer'), v('cash'), v('card'), v('oinc'), v('exp'), r2(v('sales') + v('oinc') - v('exp')),
      r2(incHp), v('exp_hp'), r2(incHp - v('exp_hp')), r2(incIew), v('exp_iew'), r2(incIew - v('exp_iew')), v('unsplit'), ...expCats.map((c) => v(`c_${c}`))])
  }
  monthTab.push([], [`อัปเดต ${nowTh()} · ยอดขายจากแท็บ POS (ก่อน พ.ย. 69 จากบัญชีเก่า) · วันทำการตัดที่ ${String(cutoff).padStart(2, '0')}:00 · รายจ่ายในนามห้าง = ใบเสร็จออกในนามห้างหุ้นส่วน`])

  await writeTab(token, sheetId, T.month, monthTab)
  await writeTab(token, sheetId, T.daily, dailyTab)
  await writeTab(token, sheetId, T.ledger, ledgerRows)
  await writeTab(token, sheetId, T.lines, lineRows)
  await writeTab(token, sheetId, T.cashHp, cashReport('hp'))
  await writeTab(token, sheetId, T.cashIew, cashReport('iew'))
  const now = new Date().toISOString()
  const ids = led.map((e) => e.id)
  for (let i = 0; i < ids.length; i += 200) await sb.from('ledger').update({ sheet_synced_at: now }).in('id', ids.slice(i, i + 200))
  return { ledger: led.length, days: days.length, mismatch: days.filter((d) => d.diff != null && Math.abs(d.diff) > tolerance).length }
}

// ───────── Handler ─────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = Deno.env.get('SUPABASE_URL')!
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const sb = createClient(url, service, { auth: { persistSession: false } })
  let body: { mode?: string } = {}
  try { body = await req.json() } catch { /* cron */ }
  const mode = ['pull', 'push', 'setup'].includes(body.mode ?? '') ? body.mode! : 'all'

  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  let allowed = bearer === service
  const cronToken = req.headers.get('x-cron-token')
  if (!allowed && cronToken && /^[0-9a-f-]{36}$/i.test(cronToken)) {
    const { data: hit } = await sb.from('cron_tokens').delete().eq('token', cronToken).gt('created_at', new Date(Date.now() - 10 * 60e3).toISOString()).select('token')
    allowed = !!hit?.length
  }
  if (!allowed && bearer) {
    const { data: u } = await sb.auth.getUser(bearer)
    if (u?.user) {
      const { data: me } = await sb.from('profiles').select('role, active').eq('id', u.user.id).single()
      allowed = !!me?.active && me.role === 'owner'
    }
  }
  if (!allowed) return json({ error: 'forbidden' }, 403)
  if (!Deno.env.get('GOOGLE_REFRESH_TOKEN')) return json({ error: 'google_not_connected' }, 400)

  const { data: cfgRow } = await sb.from('app_settings').select('value').eq('key', 'account_sync').maybeSingle()
  const cfg = (cfgRow?.value ?? {}) as { cutoff_hour?: number; tolerance?: number }
  const cutoff = Number(cfg.cutoff_hour ?? 6), tolerance = Number(cfg.tolerance ?? 100)
  let gt = '', st: (AState & { sheet_id: string }) | null = null
  try {
    gt = await googleToken()
    st = await ensureSheet(gt, sb)
    const res: Record<string, unknown> = { ok: true, mode, sheet_url: st.sheet_url }
    if (mode === 'pull' || mode === 'all') { res.pull = await pull(gt, st.sheet_id, sb, cutoff); st.last_pull = new Date().toISOString() }
    if (mode === 'push' || mode === 'all') { res.push = await push(gt, st.sheet_id, sb, cutoff, tolerance); st.last_push = new Date().toISOString() }
    st.last_error = null
    await saveState(sb, st)
    await appendLog(gt, st.sheet_id, [nowTh(), mode, JSON.stringify({ pull: res.pull, push: res.push })])
    return json(res)
  } catch (e) {
    console.error(e)
    if (st) { st.last_error = `${nowTh()} ${String(e).slice(0, 200)}`; await saveState(sb, st) }
    if (gt && st) { try { await appendLog(gt, st.sheet_id, [nowTh(), mode, 'ERROR ' + String(e).slice(0, 300)]) } catch { /* ignore */ } }
    return json({ error: 'sync_failed', detail: String(e).slice(0, 300) }, 500)
  }
})

