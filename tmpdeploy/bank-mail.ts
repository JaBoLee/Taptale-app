// Edge Function: อ่านอีเมลแจ้งเตือน K PLUS ที่ร้านส่งต่อมา → bank_txns (รอเทียบกับบัญชี ไม่ลงบัญชีเอง)
// เรียกโดย cron ทุกวัน 04:00 ไทย (run_bank_mail) หรือเจ้าของกดในแอป
// secrets: SHOP_MAIL_USER (กล่องที่รับเมลส่งต่อ = mathfirststep), SHOP_MAIL_APP_PASSWORD (รหัสผ่านสำหรับแอปของ Google 16 ตัว)
// ขอเฉพาะเมลที่ส่งถึง SHOP (อีเมลร้าน) · เมลธนาคารส่วนตัวในกล่องเดียวกันไม่ถูกดึง · บันทึกแล้วย้ายเมลฉบับนั้นไปถังขยะ · บัญชีที่ไม่อยู่ใน money_accounts ทิ้งทันที ไม่บันทึก
import { createClient } from 'jsr:@supabase/supabase-js@2'

// ───────── logic.ts (รวมไว้ในไฟล์เดียว) ─────────
// อ่านอีเมลแจ้งเตือนธนาคารผ่าน IMAP (อ่านอย่างเดียว) + แปลงข้อความ K PLUS เป็นรายการเงินออก
interface ParsedTxn { gmail_id: string; ref_no: string | null; acct: string; occurred_at: string; amount: number; fee: number; payee: string | null; balance_after: number | null }
interface Wire { read(p: Uint8Array): Promise<number | null>; write(p: Uint8Array): Promise<number> }

/** "KBank ห้าง 239-8-71833-2" → "1833" (K PLUS แสดง xxx-x-x1833-x) */
function acctKeys(accounts: string[]): Record<string, string> {
  const m: Record<string, string> = {}
  for (const a of accounts) { const r = a.match(/^KBank.*?(\d{3})-(\d)-(\d{5})-(\d)/); if (r) m[r[3].slice(1)] = a }
  return m
}
const money = (s?: string) => (s == null || s === '' ? null : Number(s.replace(/,/g, '')))

/** ข้อความอีเมล K PLUS → รายการ · 'other' = บัญชีที่ไม่ใช่ของร้าน (ทิ้ง) · null = อ่านไม่ออก/ไม่ใช่รายการโอน */
function parseKplus(text: string, keys: Record<string, string>): ParsedTxn | 'other' | null {
  const th = text.split('Dear Customer')[0]
  const f: Record<string, string> = {}
  for (const line of th.split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) { const k = line.slice(0, i).trim(); if (k && !(k in f)) f[k] = line.slice(i + 1).trim() } }
  const fromKey = Object.keys(f).find((k) => /(โอนเงิน|ชำระเงิน)จากบัญชี/.test(k))
  if (!fromKey) return null
  const m = f[fromKey].match(/x(\d{4})-x/i)
  const acct = m ? keys[m[1]] : undefined
  if (!acct) return 'other'
  const d = f['วันที่ทำรายการ']?.match(/(\d\d)\/(\d\d)\/(\d{4})\s+(\d\d:\d\d:\d\d)/)
  const amount = money(f['จำนวนเงิน (บาท)'])
  const ref = f['เลขที่รายการ']
  if (!d || amount == null || !ref) return null
  const payee = f['ชื่อบัญชี'] || f['ชื่อผู้รับเงิน'] || (f['เพื่อเข้าบัญชีบริษัท'] ?? '').replace(/\s*\(ชื่อบัญชี:.*$/, '') || f['ให้รหัสพร้อมเพย์'] || null
  return { gmail_id: `kb:${ref}`, ref_no: ref, acct, occurred_at: `${d[3]}-${d[2]}-${d[1]}T${d[4]}+07:00`, amount, fee: money(f['ค่าธรรมเนียม (บาท)']) ?? 0, payee, balance_after: money(f['ยอดถอนได้ (บาท)']) }
}

// ───────── MIME ─────────
const latin = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s }
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)
function decode(body: string, enc: string, charset: string) {
  let b: Uint8Array
  if (/base64/i.test(enc)) b = bytes(atob(body.replace(/[^A-Za-z0-9+/=]/g, '')))
  else if (/quoted-printable/i.test(enc)) b = bytes(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))))
  else b = bytes(body)
  const cs = /tis-?620|874/i.test(charset) ? 'windows-874' : charset || 'utf-8'
  try { return new TextDecoder(cs).decode(b) } catch { return new TextDecoder().decode(b) }
}
/** อีเมลดิบ (latin1) → ข้อความ (text/plain ก่อน ไม่มีค่อยใช้ html) */
function mimeText(raw: string): string {
  const cut = raw.search(/\r?\n\r?\n/)
  const head = (cut < 0 ? raw : raw.slice(0, cut)).replace(/\r?\n[ \t]+/g, ' ')
  const body = cut < 0 ? '' : raw.slice(cut).replace(/^\r?\n\r?\n/, '')
  const h = (n: string) => head.match(new RegExp(`^${n}:\\s*(.*)$`, 'im'))?.[1]?.trim() ?? ''
  const ct = h('Content-Type')
  const bd = ct.match(/boundary="?([^";]+)"?/i)?.[1]
  if (/^multipart\//i.test(ct) && bd) {
    const parts = body.split(`--${bd}`).slice(1).filter((p) => !p.startsWith('--')).map((p) => p.replace(/^\r?\n/, ''))
    const plain = parts.find((p) => /content-type:\s*text\/plain/i.test(p.slice(0, 600))) ?? parts.find((p) => /content-type:\s*multipart\//i.test(p.slice(0, 600))) ?? parts[0]
    return plain ? mimeText(plain) : ''
  }
  const text = decode(body, h('Content-Transfer-Encoding'), ct.match(/charset="?([^";\s]+)"?/i)?.[1] ?? 'utf-8')
  return /text\/html/i.test(ct) ? text.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ') : text
}

// ───────── IMAP ─────────
class Imap {
  private buf = new Uint8Array(0)
  private n = 0
  constructor(private w: Wire) {}
  private async fill() {
    const p = new Uint8Array(65536)
    let timer: ReturnType<typeof setTimeout> | undefined
    const got = await Promise.race([this.w.read(p), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('imap_timeout')), 25000) })]).finally(() => clearTimeout(timer))
    if (got == null) throw new Error('imap_closed')
    const nb = new Uint8Array(this.buf.length + got); nb.set(this.buf); nb.set(p.subarray(0, got), this.buf.length); this.buf = nb
  }
  private async line(): Promise<string> {
    for (let from = 0; ;) {
      const i = this.buf.indexOf(10, from)
      if (i >= 0) { const s = latin(this.buf.subarray(0, i)).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1); return s }
      from = this.buf.length; await this.fill()
    }
  }
  private async take(k: number) { while (this.buf.length < k) await this.fill(); const s = latin(this.buf.subarray(0, k)); this.buf = this.buf.slice(k); return s }
  async greet() { const l = await this.line(); if (!/^\* OK/i.test(l)) throw new Error('imap_greeting') }
  /** ส่งคำสั่ง → บรรทัดตอบ (untagged) พร้อม literal */
  async cmd(c: string): Promise<{ text: string; lit: string[] }[]> {
    const tag = `a${++this.n}`
    const out = new TextEncoder().encode(`${tag} ${c}\r\n`)
    for (let o = 0; o < out.length;) o += await this.w.write(out.subarray(o))
    const res: { text: string; lit: string[] }[] = []
    for (;;) {
      let text = await this.line(); const lit: string[] = []
      for (let m = text.match(/\{(\d+)\}$/); m; m = text.match(/\{(\d+)\}$/)) { lit.push(await this.take(Number(m[1]))); text = text.slice(0, m.index) + '~' + await this.line() }
      if (text.startsWith(tag + ' ')) { if (!/^\S+ OK/i.test(text)) throw new Error('imap_no: ' + c.split(' ')[0]); return res }
      res.push({ text, lit })
    }
  }
}
const q = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const imapDate = (d: string) => { const [y, m, x] = d.split('-').map(Number); return `${x}-${MON[m - 1]}-${y}` }

/** หัวจดหมาย To ต้องเป็นอีเมลร้าน (เมลที่ร้านส่งต่อยังคง To เดิม) */
function sentTo(raw: string, shop: string) {
  const head = raw.slice(0, Math.max(0, raw.search(/\r?\n\r?\n/))).replace(/\r?\n[ \t]+/g, ' ')
  return (head.match(/^To:.*$/gim) ?? []).some((l) => l.toLowerCase().includes(shop.toLowerCase()))
}

/** อ่านเมล K PLUS ที่ส่งถึงอีเมลร้านเท่านั้น (shop) ตั้งแต่วันที่ since · ตอนอ่านเปิดแบบ EXAMINE + BODY.PEEK
 * save = บันทึกลงฐานข้อมูล · สำเร็จแล้วเท่านั้นจึงย้ายเมลที่บันทึกไปถังขยะ (Gmail เก็บ 30 วัน) · เมลที่อ่านไม่ออก/บัญชีอื่น/ส่วนตัว ไม่แตะ */
async function readBank(w: Wire, user: string, pass: string, shop: string, since: string, keys: Record<string, string>, save: (t: ParsedTxn[]) => Promise<void>) {
  const im = new Imap(w)
  await im.greet()
  try { await im.cmd(`LOGIN ${q(user)} ${q(pass)}`) } catch (e) { throw new Error(String(e).includes('imap_no') ? 'login_failed' : String(e)) }
  const list = await im.cmd('LIST "" "*"')
  const named = (flag: RegExp) => list.find((r) => flag.test(r.text))?.text.match(/("(?:[^"\\]|\\.)*"|\S+)$/)?.[1]
  const box = named(/\\All\b/i) ?? 'INBOX', bin = named(/\\Trash\b/i)
  await im.cmd(`EXAMINE ${box}`)
  const search = async (from: string) => (await im.cmd(`UID SEARCH FROM ${q(from)} TO ${q(shop)} SINCE ${imapDate(since)}`)).flatMap((r) => (/^\* SEARCH/i.test(r.text) ? r.text.slice(8).trim().split(/\s+/).filter(Boolean) : []))
  const uids = (await search('kplus@kasikornbank.com')).slice(-400)
  const scb = (await search('scb.co.th')).length
  const txns: ParsedTxn[] = []; const done: string[] = []; let other = 0, unread = 0
  for (let i = 0; i < uids.length; i += 20) {
    for (const r of await im.cmd(`UID FETCH ${uids.slice(i, i + 20).join(',')} (UID BODY.PEEK[])`)) {
      if (!r.lit.length) continue
      if (!sentTo(r.lit[0], shop)) { other++; continue } // เมลส่วนตัว: ไม่อ่านต่อ
      const t = parseKplus(mimeText(r.lit[0]), keys)
      if (t === 'other') other++; else if (t) {
        txns.push(t)
        const uid = r.text.match(/\bUID (\d+)/i)?.[1]
        if (uid && uids.includes(uid)) done.push(uid)
      } else unread++
    }
  }
  await save(txns)
  let trashed = 0
  if (bin && done.length) {
    try { await im.cmd(`SELECT ${box}`); await im.cmd(`UID MOVE ${done.join(',')} ${bin}`); trashed = done.length } catch (e) { console.error('trash', e) }
  }
  try { await im.cmd('LOGOUT') } catch { /* ปิดอยู่แล้ว */ }
  return { found: uids.length, txns, other, unread, scb, trashed }
}


const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
/** ก่อนหน้านี้กระทบยอดกับ statement ไปแล้ว (10 ธ.ค.) */
const START = '2026-12-10'
const SHOP = 'chancharoen636@gmail.com'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, service, { auth: { persistSession: false } })
  // สิทธิ์: งานตั้งเวลา (โทเคนใช้ครั้งเดียว) หรือเจ้าของ
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  let allowed = token === service
  const cronToken = req.headers.get('x-cron-token')
  if (!allowed && cronToken && /^[0-9a-f-]{36}$/i.test(cronToken)) {
    const { data: hit } = await sb.from('cron_tokens').delete().eq('token', cronToken).gt('created_at', new Date(Date.now() - 10 * 60e3).toISOString()).select('token')
    allowed = !!hit?.length
  }
  if (!allowed && token) {
    const { data: u } = await sb.auth.getUser(token)
    if (u?.user) { const { data: me } = await sb.from('profiles').select('role, active').eq('id', u.user.id).single(); allowed = !!me?.active && me.role === 'owner' }
  }
  if (!allowed) return json({ error: 'forbidden' }, 403)

  const save = async (value: Record<string, unknown>) => {
    const row = { at: new Date().toISOString(), ...value }
    await sb.from('app_settings').upsert({ key: 'bank_mail_last', value: row, updated_at: row.at })
    return json(row)
  }
  const user = Deno.env.get('SHOP_MAIL_USER')?.trim(), pass = Deno.env.get('SHOP_MAIL_APP_PASSWORD')?.replace(/\s+/g, '')
  if (!user || !pass) return await save({ ok: false, error: 'not_configured' })

  let conn: Deno.TlsConn | null = null
  try {
    const { data: ma } = await sb.from('app_settings').select('value').eq('key', 'money_accounts').single()
    const keys = acctKeys((ma?.value as string[]) ?? [])
    const { data: last } = await sb.from('bank_txns').select('occurred_at').order('occurred_at', { ascending: false }).limit(1)
    const { data: ok } = await sb.from('app_settings').select('value').eq('key', 'bank_mail_ok').maybeSingle()
    // ครั้งแรกอ่านตั้งแต่ START · ครั้งต่อไปย้อน 5 วันจากรายการล่าสุด
    const back = last?.[0] ? new Date(Date.parse(last[0].occurred_at) - 5 * 864e5).toISOString().slice(0, 10) : START
    const since = !ok || back < START ? START : back
    conn = await Deno.connectTls({ hostname: 'imap.gmail.com', port: 993 })
    let added = 0
    const r = await readBank(conn, user, pass, SHOP, since, keys, async (txns) => {
      if (!txns.length) return
      const { data: have, error: e1 } = await sb.from('bank_txns').select('ref_no').in('ref_no', txns.map((t) => t.ref_no!))
      if (e1) throw new Error('save: ' + e1.message)
      const known = new Set((have ?? []).map((x) => x.ref_no))
      const fresh = [...new Map(txns.filter((t) => !known.has(t.ref_no)).map((t) => [t.ref_no, t])).values()]
      if (fresh.length) { const { error } = await sb.from('bank_txns').insert(fresh.map((t) => ({ ...t, kind: 'out' }))); if (error) throw new Error('save: ' + error.message) }
      added = fresh.length
    })
    await sb.from('app_settings').upsert({ key: 'bank_mail_ok', value: { at: new Date().toISOString() }, updated_at: new Date().toISOString() })
    return await save({ ok: true, found: r.found, added, trashed: r.trashed, other: r.other, unread: r.unread, scb: r.scb, since })
  } catch (e) {
    console.error(e)
    const m = String(e)
    return await save({ ok: false, error: m.includes('login_failed') ? 'login_failed' : m.slice(0, 200) })
  } finally { try { conn?.close() } catch { /* ปิดแล้ว */ } }
})

