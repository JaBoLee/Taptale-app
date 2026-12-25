/** เทียบเงินในบัญชีธนาคาร (จากอีเมล K PLUS) กับที่ลงในแอป — ฟังก์ชันล้วน ไม่เรียกฐานข้อมูล */
export interface Tx { id: string; ref_no: string | null; acct: string; occurred_at: string; amount: number; fee: number; payee: string | null; balance_after: number | null; status: 'new' | 'posted' | 'ignored'; ledger_id: string | null }
export interface Led { id: string; entry_date: string; paid_on: string | null; amount: number; vendor: string | null; description: string | null; category: string | null; channel: string | null; doc_no: string | null; reimbursed_at: string | null; reimbursed_channel: string | null; invoice_to_hp: boolean | null }
export interface CloseIn { id: string; profile_id: string; who: string; closed_at: string; shift_code: string | null; bill_total: number | null; pay_qr: number | null; pay_cash: number | null; pay_card: number | null; fixes?: { recorded_as: string; actual: string; amount: number }[] }
export interface Sale { at: string; amount: number }

const DAY = 864e5
const thDate = (iso: string) => new Date(Date.parse(iso) + 7 * 36e5).toISOString().slice(0, 10)
const thHour = (iso: string) => new Date(Date.parse(iso) + 7 * 36e5).getUTCHours()
const r2 = (n: number) => Math.round(n * 100) / 100
const same = (a: number, b: number) => Math.abs(a - b) < 0.01
/** วันที่เงินออกตามที่ลงในแอป */
export const moneyDate = (l: Led) => (l.channel === 'partner' ? (l.reimbursed_at ? thDate(l.reimbursed_at) : null) : l.paid_on ?? l.entry_date)
const gap = (a: string | null, b: string) => (a ? Math.abs(Date.parse(a) - Date.parse(b)) / DAY : 999)
/** รายจ่ายที่เงินออกจากธนาคาร (โอน หรือคืนหุ้นส่วนด้วยการโอน) */
const byBank = (l: Led) => l.channel === 'transfer' || (l.channel === 'partner' && !!l.reimbursed_at && l.reimbursed_channel === 'transfer')

export interface TxResult { tx: Tx; ledgers: Led[]; near: Led[] }
/** จับคู่เงินออกกับรายจ่ายแบบหนึ่งต่อหนึ่ง: ผูกไว้แล้ว → เลขที่รายการ → ยอดเท่ากันห่างไม่เกิน 3 วัน → สองใบรวมกันเท่ายอด */
export function matchTxns(txs: Tx[], led: Led[]) {
  const used = new Set<string>(), out = new Map<string, Led[]>()
  const list = [...txs].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
  const total = (x: Tx) => r2(Number(x.amount) + Number(x.fee))
  const take = (x: Tx, ls: Led[]) => { ls.forEach((l) => used.add(l.id)); out.set(x.id, ls) }
  const todo = () => list.filter((x) => x.status !== 'ignored' && !out.has(x.id))
  for (const x of todo()) { const l = x.ledger_id && led.find((v) => v.id === x.ledger_id); if (l) take(x, [l]) }
  for (const x of todo()) { const l = x.ref_no && led.find((v) => !used.has(v.id) && v.doc_no === x.ref_no); if (l) take(x, [l]) }
  for (const x of todo()) {
    const d = thDate(x.occurred_at)
    const l = led.filter((v) => !used.has(v.id) && byBank(v) && same(v.amount, total(x)) && gap(moneyDate(v), d) <= 3).sort((a, b) => gap(moneyDate(a), d) - gap(moneyDate(b), d))[0]
    if (l) take(x, [l])
  }
  for (const x of todo()) {
    const d = thDate(x.occurred_at)
    const c = led.filter((v) => !used.has(v.id) && byBank(v) && gap(moneyDate(v), d) <= 1)
    pair: for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) if (same(c[i].amount + c[j].amount, total(x))) { take(x, [c[i], c[j]]); break pair }
  }
  const res: TxResult[] = list.filter((x) => x.status !== 'ignored').map((x) => ({
    tx: x, ledgers: out.get(x.id) ?? [],
    // รายการค้างจ่ายยอดเท่ากัน ที่อาจเป็นรายการนี้
    near: out.has(x.id) ? [] : led.filter((v) => !used.has(v.id) && !v.channel && same(v.amount, total(x)) && gap(v.entry_date, thDate(x.occurred_at)) <= 45),
  }))
  const first = list[0] && thDate(list[0].occurred_at), last = list.length ? thDate(list[list.length - 1].occurred_at) : ''
  const noMail = first ? led.filter((l) => !used.has(l.id) && l.channel === 'transfer' && (moneyDate(l) ?? '') >= first && (moneyDate(l) ?? '') <= last) : []
  return { ok: res.filter((r) => r.ledgers.length), missing: res.filter((r) => !r.ledgers.length), noMail }
}

export interface Inflow { key: string; from: string; to: string; days: [string, string]; bank: number; app: number; diff: number }
/** เงินเข้าบัญชี = ยอดคงเหลือที่เพิ่ม + เงินที่จ่ายออก · ตัดช่วงที่เมลฉบับแรกของเช้า (05:00–10:59) เพราะปิดกะครบแล้วและร้านเพิ่งเปิด */
export function inflows(txs: Tx[], sales: Sale[]): Inflow[] {
  const list = txs.filter((x) => x.balance_after != null).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
  const cps: number[] = []
  list.forEach((x, i) => { const h = thHour(x.occurred_at); if (h >= 5 && h < 11 && !cps.some((c) => thDate(list[c].occurred_at) === thDate(x.occurred_at))) cps.push(i) })
  const out: Inflow[] = []
  for (let k = 1; k < cps.length; k++) {
    const a = list[cps[k - 1]], b = list[cps[k]]
    const paid = list.slice(cps[k - 1] + 1, cps[k] + 1).reduce((n, x) => n + Number(x.amount) + Number(x.fee), 0)
    const bank = r2(Number(b.balance_after) + paid - Number(a.balance_after))
    const t0 = Date.parse(a.occurred_at), t1 = Date.parse(b.occurred_at)
    const app = r2(sales.filter((s) => Date.parse(s.at) > t0 && Date.parse(s.at) <= t1).reduce((n, s) => n + s.amount, 0))
    out.push({ key: `in:${a.occurred_at}`, from: a.occurred_at, to: b.occurred_at, days: [thDate(a.occurred_at), thDate(new Date(t1 - DAY).toISOString())], bank, app, diff: r2(bank - app) })
  }
  return out.reverse()
}

export interface CloseIssue { c: CloseIn; sum: number | null; diff: number; twice?: boolean }
/** ใบปิดกะที่ยอดแยกช่องทางไม่เท่ายอดบิล หรือไม่ได้กรอก (ไม่นับใบที่ส่งซ้ำภายใน 30 นาที) */
export function closeIssues(cs: CloseIn[]): CloseIssue[] {
  return cs.flatMap<CloseIssue>((c) => {
    const total = Number(c.bill_total ?? 0)
    if (c.pay_qr == null && c.pay_cash == null && c.pay_card == null) {
      const twin = cs.some((o) => o.id !== c.id && o.profile_id === c.profile_id && Number(o.bill_total) === total && o.pay_qr != null && Math.abs(Date.parse(o.closed_at) - Date.parse(c.closed_at)) < 18e5)
      return total && !twin ? [{ c, sum: null, diff: -total }] : []
    }
    const sum = r2(Number(c.pay_qr ?? 0) + Number(c.pay_cash ?? 0) + Number(c.pay_card ?? 0))
    if (Math.abs(sum - total) > 1) return [{ c, sum, diff: r2(sum - total) }]
    // แก้ช่องทางแล้วติดลบ = กรอกยอดที่แก้แล้ว + ลงรายการช่องทางผิดซ้ำอีก
    const after = (k: 'qr' | 'cash' | 'card', v: number | null) => (c.fixes ?? []).reduce((n, f) => n + (f.actual === k ? f.amount : 0) - (f.recorded_as === k ? f.amount : 0), Number(v ?? 0))
    return after('qr', c.pay_qr) < -1 || after('cash', c.pay_cash) < -1 || after('card', c.pay_card) < -1 ? [{ c, sum, diff: 0, twice: true }] : []
  })
}
