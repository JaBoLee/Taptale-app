// ส่วนคำนวณล้วน (ไม่เรียก Google / ฐานข้อมูล) — ทดสอบได้ด้วย node --experimental-strip-types

export type Entity = 'hp' | 'iew'
export type PayKind = 'transfer' | 'cash' | 'card' | 'mixed' | 'other'
export interface Rule { channel: string; from_date: string; entity: Entity }
export interface PosBill {
  receipt_no: string; order_no: string | null; sold_at: string; business_date: string; sales_channel: string | null
  gross: number; discount: number; net: number; received: number; tip: number; service: number; qty: number | null
  items: string | null; payment: string | null; pay_kind: PayKind
}
export interface PosItem { receipt_no: string; line: number; sold_at: string; business_date: string; name: string; qty: number; amount: number; discount: number }

export const ENTITY_TH: Record<Entity, string> = { hp: 'ห้างหุ้นส่วน', iew: 'อิ้ว' }
export const CAT_TH: Record<string, string> = {
  food: 'วัตถุดิบอาหาร', beer: 'เบียร์', supplies: 'ของใช้ในร้าน', utilities: 'ค่าน้ำค่าไฟ', rent: 'ค่าเช่า', wages: 'ค่าแรง',
  transport: 'ค่าขนส่ง', marketing: 'การตลาด', repair: 'ซ่อมบำรุง', fees: 'ค่าธรรมเนียม', equipment: 'อุปกรณ์',
  sales: 'ยอดขาย', keg_sale: 'ขายถัง', other: 'อื่น ๆ',
}
export const CH_TH: Record<string, string> = { transfer: 'โอน/QR', cash: 'เงินสด', card: 'บัตร', mixed: 'จ่ายผสม', other: 'อื่น ๆ', owner_cash: 'เงินสดเจ้าของ', partner: 'หุ้นส่วนจ่ายก่อน' }

/** หัวตารางของแท็บ POS (ตรงกับไฟล์ export ของ POS ทุกคอลัมน์ ให้วางได้ทันที) */
export const POS_BILL_HEAD = ['เวลา', 'เลขที่คำสั่งซื้อ', 'เลขที่ใบเสร็จ', 'ช่องทาง', 'ช่องทางการขาย', 'ยอดขายรวม (฿)', 'ยอดขายสุทธิ (฿)', 'จำนวนก่อนหักภาษี (฿)',
  'จำนวนยกเว้นภาษี (฿)', 'จำนวน', 'รายละเอียดรายการ', 'วิธีการชำระเงิน', 'ค่าบริการเพิ่มเติม (฿)', 'ภาษี / จำนวนภาษี (฿)', 'ส่วนลด (฿)', 'การปัดเศษ (฿)',
  'ทิป (฿)', 'ค่าจัดส่ง (฿)', 'ยอดที่ได้รับ (฿)', 'พนักงานเสิร์ฟ', 'แคชเชียร์']
export const POS_ITEM_HEAD = ['เวลา', 'เลขออเดอร์', 'เลขที่ใบเสร็จ', 'ช่องทาง', 'ช่องทางการขาย', 'ชื่อสินค้า', 'จำนวน', 'อัตราภาษี', 'ยอดขาย (฿)', 'ส่วนลด (฿)', 'ภาษี (฿)']

export const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : 0 }
export const r2 = (n: number) => Math.round(n * 100) / 100
export const posKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase()

/** "2026-11-29 15:23" (เวลาไทย) → ISO + วันทำการ (ก่อนเวลาตัดวัน = วันก่อนหน้า) */
export function parseTime(v: unknown, cutoffHour: number): { iso: string; bdate: string } | null {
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

export function payKind(p: unknown): PayKind {
  const s = String(p ?? '').toLowerCase()
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean)
  const one = (x: string): PayKind => (/qr|transfer|promptpay|โอน/.test(x) ? 'transfer' : /cash|เงินสด/.test(x) ? 'cash' : /card|credit|debit|บัตร/.test(x) ? 'card' : 'other')
  if (!parts.length) return 'other'
  const kinds = new Set(parts.map(one))
  return kinds.size > 1 ? 'mixed' : [...kinds][0]
}

const isSummary = (v: unknown) => { const s = String(v ?? '').trim(); return !s || s.startsWith('\\') }

/** แถวจากแท็บ "POS บิล" (แถวแรก = หัวตาราง) → บิล */
export function parseBills(values: unknown[][], cutoffHour: number): PosBill[] {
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
export function parseItems(values: unknown[][], cutoffHour: number): PosItem[] {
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

export function entityFor(rules: Rule[], channel: string, date: string): Entity {
  const ch = ['transfer', 'cash', 'card'].includes(channel) ? channel : channel === 'owner_cash' ? 'cash' : 'other'
  const hit = rules.filter((r) => r.channel === ch && r.from_date <= date).sort((a, b) => (a.from_date < b.from_date ? 1 : -1))[0]
  return hit?.entity ?? 'iew'
}

/** เงินของบิลแยกตามช่องทาง (บิลจ่ายผสมที่ยังไม่แบ่ง → mixed) */
export function billParts(b: { received: number; pay_kind: PayKind; split?: Record<string, number> | null }): Record<string, number> {
  if (b.split && Object.keys(b.split).length) return Object.fromEntries(Object.entries(b.split).map(([k, v]) => [k, num(v)]))
  return { [b.pay_kind]: b.received }
}

export interface DayRow {
  date: string; bills: number; gross: number; discount: number; received: number
  transfer: number; cash: number; card: number; mixed: number; other: number
  hp: number; iew: number; unsplit: number
  beer: number; food: number; drink: number; other_cat: number
  shift_total: number | null; diff: number | null
}

export function dailyRows(bills: (PosBill & { split?: Record<string, number> | null })[], items: PosItem[], rules: Rule[],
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
export type FixPay = 'cash' | 'qr' | 'card'
export interface PayFix { id: string; work_date: string; bill_no: string | null; amount: number; recorded_as: FixPay; actual: FixPay; receipt_no?: string | null; applied_at?: string | null }
export const fixKind = (p: FixPay): 'transfer' | 'cash' | 'card' => (p === 'qr' ? 'transfer' : p)
const digits = (s: string | null | undefined) => String(s ?? '').replace(/\D/g, '')

/** บิล POS ที่น่าจะเป็นบิลที่กดผิด: วันทำการ ±1 วัน · ยังไม่ถูกแบ่ง/แก้ · ช่องทางตรงกับที่กดผิด · ยอดพอ · เลขบิลตรง (ถ้าพนักงานใส่) */
export function fixCandidates<B extends { receipt_no: string; order_no: string | null; business_date: string; received: number; pay_kind: PayKind; split?: Record<string, number> | null }>(f: PayFix, bills: B[]): B[] {
  const rec = fixKind(f.recorded_as)
  const no = digits(f.bill_no)
  return bills.filter((b) => Math.abs(Date.parse(b.business_date) - Date.parse(f.work_date)) <= 864e5 && !(b.split && Object.keys(b.split).length)
    && b.pay_kind === rec && Number(b.received) + 0.005 >= Number(f.amount)
    && (!no || digits(b.receipt_no).endsWith(no) || digits(b.order_no).endsWith(no)))
}

/** ยอดของบิลหลังแก้: ทั้งบิล → ช่องทางจริง · บางส่วน → แบ่งเป็นช่องทางที่กด + ช่องทางจริง */
export function fixSplit(f: PayFix, b: { received: number }): Record<string, number> {
  const act = fixKind(f.actual), rec = fixKind(f.recorded_as)
  const rest = r2(Number(b.received) - Number(f.amount))
  return rest > 0.004 ? { [rec]: rest, [act]: r2(Number(f.amount)) } : { [act]: r2(Number(b.received)) }
}

/** ตั้งแต่วันนี้ ยอดขายมาจากใบปิดกะ (พนักงานกรอกตามใบ Handover) แทนข้อมูล POS · ก่อนวันนี้ใช้ POS เดิม ไม่แตะ */
export const CLOSE_SALES_FROM = '2026-12-13'
export interface CloseRow { id: string; closed_at: string; bill_count: number | null; bill_total: number | null; pay_qr: number | null; pay_cash: number | null; pay_card: number | null }
export interface CloseFix { shift_close_id: string | null; amount: number; recorded_as: string; actual: string }
const CH_OF: Record<string, 'transfer' | 'cash' | 'card'> = { qr: 'transfer', cash: 'cash', card: 'card' }
export const bizDay = (closedAt: string, cutoff: number) => new Date(new Date(closedAt).getTime() + 7 * 3600e3 - cutoff * 3600e3).toISOString().slice(0, 10)

/** ยอดขายรายวันจากใบปิดกะ (หลังแก้ช่องทางที่กดผิด) · ใบที่ไม่มียอดแยกช่องทาง = ไม่นับ */
export function closeDayRows(closes: CloseRow[], fixes: CloseFix[], rules: Rule[], cutoff: number): DayRow[] {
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
