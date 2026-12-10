/** ดึงอีเมลแจ้งเตือนธนาคาร (K PLUS) ด้วย Gmail API สิทธิ์อ่านอย่างเดียว ทำงานในเบราว์เซอร์ของเจ้าของ
 *  - โทเคนเป็นแบบสั้น (Google Identity Services) ไม่ถูกเก็บ
 *  - กรองเฉพาะบัญชีร้าน (เทียบเลขกลาง 4 หลักกับ money_accounts) รายการอื่นทิ้งทันที ไม่ส่งออกจากฟังก์ชันนี้ */

export interface ParsedTxn { gmail_id: string; ref_no: string | null; acct: string; occurred_at: string; amount: number; fee: number; payee: string | null; balance_after: number | null }

/** "KBank ห้าง 239-8-71893-2" → "1893" (K PLUS แสดง xxx-x-x1893-x) */
export function acctKeys(accounts: string[]): Record<string, string> {
  const m: Record<string, string> = {}
  for (const a of accounts) { const r = a.match(/(\d{3})-(\d)-(\d{5})-(\d)/); if (r) m[r[3].slice(1)] = a }
  return m
}

const num = (s?: string) => (s == null || s === '' ? null : Number(s.replace(/,/g, '')))

/** แปลงข้อความอีเมล K PLUS (ไทย) เป็นรายการ — คืน null ถ้าไม่ใช่รายการโอน/ชำระที่รู้จัก */
export function parseKplus(text: string, gmail_id: string, keys: Record<string, string>): ParsedTxn | null {
  const th = text.split('Dear Customer')[0]
  const f: Record<string, string> = {}
  for (const line of th.split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) { const k = line.slice(0, i).trim(); if (k && !(k in f)) f[k] = line.slice(i + 1).trim() } }
  const fromKey = Object.keys(f).find((k) => /(โอนเงิน|ชำระเงิน)จากบัญชี/.test(k))
  if (!fromKey) return null
  const m = f[fromKey].match(/x(\d{4})-x/i)
  const acct = m ? keys[m[1]] : undefined
  if (!acct) return null // ไม่ใช่บัญชีร้าน → ทิ้ง
  const d = f['วันที่ทำรายการ']?.match(/(\d\d)\/(\d\d)\/(\d{4})\s+(\d\d:\d\d:\d\d)/)
  const amount = num(f['จำนวนเงิน (บาท)'])
  if (!d || amount == null) return null
  const payee = f['ชื่อบัญชี'] || f['ชื่อผู้รับเงิน'] || (f['เพื่อเข้าบัญชีบริษัท'] ? f['เพื่อเข้าบัญชีบริษัท'] : null) || null
  return { gmail_id, ref_no: f['เลขที่รายการ'] || null, acct, occurred_at: `${d[3]}-${d[2]}-${d[1]}T${d[4]}+07:00`, amount, fee: num(f['ค่าธรรมเนียม (บาท)']) ?? 0, payee, balance_after: num(f['ยอดถอนได้ (บาท)']) }
}

declare global { interface Window { google?: { accounts: { oauth2: { initTokenClient: (c: { client_id: string; scope: string; callback: (r: { access_token?: string; error?: string }) => void; error_callback?: (e: { type: string }) => void }) => { requestAccessToken: (o?: { prompt?: string }) => void } } } } } }

function loadGis(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve()
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true
    s.onload = () => res(); s.onerror = () => rej(new Error('gis')); document.head.appendChild(s)
  })
}

export async function getGmailToken(clientId: string): Promise<string> {
  await loadGis()
  return new Promise((res, rej) => {
    const c = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: 'https://www.googleapis.com/auth/gmail.readonly',
      callback: (r) => (r.access_token ? res(r.access_token) : rej(new Error(r.error || 'no_token'))),
      error_callback: (e) => rej(new Error(e.type)),
    })
    c.requestAccessToken({ prompt: 'select_account' })
  })
}

const b64 = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))))
interface Part { mimeType?: string; body?: { data?: string }; parts?: Part[] }
function bodyText(p: Part): string {
  if (p.mimeType === 'text/plain' && p.body?.data) return b64(p.body.data)
  for (const c of p.parts ?? []) { const t = bodyText(c); if (t) return t }
  if (p.mimeType === 'text/html' && p.body?.data) return b64(p.body.data).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
  return ''
}

/** อ่านอีเมล K PLUS ย้อนหลัง `days` วัน คืนเฉพาะรายการของบัญชีร้าน · skipped = จำนวนฉบับที่ไม่ใช่บัญชีร้านหรืออ่านไม่ได้ (ไม่เก็บเนื้อหา) */
export async function fetchBankTxns(token: string, keys: Record<string, string>, days: number): Promise<{ txns: ParsedTxn[]; skipped: number }> {
  const h = { Authorization: `Bearer ${token}` }
  const ids: string[] = []
  let page = ''
  for (let i = 0; i < 6; i++) {
    const q = encodeURIComponent(`from:kplus@kasikornbank.com newer_than:${days}d`)
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=100${page}`, { headers: h })
    if (!r.ok) throw new Error(`gmail_${r.status}`)
    const j = await r.json() as { messages?: { id: string }[]; nextPageToken?: string }
    ids.push(...(j.messages ?? []).map((x) => x.id))
    if (!j.nextPageToken) break
    page = `&pageToken=${j.nextPageToken}`
  }
  const txns: ParsedTxn[] = []; let skipped = 0
  for (let i = 0; i < ids.length; i += 10) {
    const rs = await Promise.all(ids.slice(i, i + 10).map(async (id) => {
      const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: h })
      if (!r.ok) return null
      const m = await r.json() as { payload: Part }
      return parseKplus(bodyText(m.payload), id, keys)
    }))
    for (const t of rs) { if (t) txns.push(t); else skipped++ }
  }
  return { txns, skipped }
}
