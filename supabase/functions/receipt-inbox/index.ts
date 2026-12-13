// Edge Function: อ่านบิล/สลิปจากโฟลเดอร์ Google Drive "บิลรอลงบัญชี" ด้วย AI → รอเจ้าของยืนยันในหน้าบัญชี
// 1) รูปใบเสร็จจากแอปที่ยังไม่อยู่ใน Drive → อัปโหลดเข้า "บิลลงบัญชีแล้ว" · รูปที่พนักงานส่งแบบถ่ายรูปอย่างเดียว → AI อ่านเติมยอด/รายการ
// 2) ไฟล์ใหม่ใน "บิลรอลงบัญชี" → ย่อรูป → Claude Haiku อ่าน 1 ครั้ง → receipts (kind inbox, pending) + รายการสินค้า → ย้ายไป "บิลลงบัญชีแล้ว"
//    ร้านประจำ: ชื่อสินค้าใช้จากรหัสที่เคยยืนยัน (sku_map) หรือชื่อที่เคยซื้อที่ใกล้เคียง · สลิป: จับคู่กับรายจ่ายที่ยังไม่จ่าย (ไม่ลงซ้ำ)
// secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN (scope drive.file — ไม่ต้องตรวจสอบแอป), GOOGLE_SA_JSON (กุญแจ Service Account: ใช้อ่าน/ย้ายไฟล์ในโฟลเดอร์ "บิลรอลงบัญชี" ที่แชร์ให้), ANTHROPIC_API_KEY · ไม่บังคับ: AI_MODEL
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const HP_TAX = '0992004518750'
const MAX_PER_RUN = 25
const DRIVE = 'https://www.googleapis.com/drive/v3/files'

// ───────── Google ─────────
let tokenScope = ''
async function googleToken(): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('GOOGLE_CLIENT_ID') ?? '', client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '',
      refresh_token: Deno.env.get('GOOGLE_REFRESH_TOKEN') ?? '', grant_type: 'refresh_token' }),
  })
  const d = await res.json()
  if (!d.access_token) throw new Error('google_auth: ' + JSON.stringify(d))
  tokenScope = String(d.scope ?? '')
  if (!tokenScope) { // บางครั้ง Google ไม่ส่ง scope มากับการรีเฟรช → ถาม tokeninfo
    try { tokenScope = String((await (await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + d.access_token)).json()).scope ?? '') } catch { /* ไม่เป็นไร */ }
  }
  return d.access_token
}
/** Service Account: อ่าน/ย้ายไฟล์ที่คนอื่นอัปโหลดในโฟลเดอร์ที่แชร์ให้ (ไม่ใช้สิทธิ์ drive เต็มของ OAuth ที่ถูกเพิกถอนบ่อย) */
let saEmail = ''
const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
async function saToken(): Promise<string | null> {
  const raw = Deno.env.get('GOOGLE_SA_JSON')
  if (!raw) return null
  const key = JSON.parse(raw) as { client_email: string; private_key: string }
  saEmail = key.client_email
  const now = Math.floor(Date.now() / 1000)
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = b64u(JSON.stringify({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }))
  const der = Uint8Array.from(atob(key.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0))
  const ck = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', ck, new TextEncoder().encode(`${head}.${claim}`)))
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }),
  })
  const d = await res.json()
  if (!d.access_token) throw new Error('google_auth: service account ' + JSON.stringify(d))
  return d.access_token
}
async function g(token: string, url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })
  const text = await res.text()
  if (!res.ok) throw new Error(`google ${res.status} ${url.split('?')[0]}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : {}
}
interface GState { folder_id?: string; inbox_folder_id?: string; done_folder_id?: string; [k: string]: unknown }
async function ensureFolders(token: string, sb: SupabaseClient) {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'google').maybeSingle()
  const st: GState = (data?.value as GState) ?? {}
  const ok = async (id?: string) => { if (!id) return false; try { return !(await g(token, `${DRIVE}/${id}?fields=id,trashed`)).trashed } catch { return false } }
  if (!(await ok(st.folder_id))) throw new Error('no_root_folder: run google backup once first')
  const mk = async (name: string) => (await g(token, DRIVE, { method: 'POST', body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [st.folder_id] }) })).id as string
  let changed = false
  if (!(await ok(st.inbox_folder_id))) { st.inbox_folder_id = await mk('บิลรอลงบัญชี'); changed = true }
  if (!(await ok(st.done_folder_id))) { st.done_folder_id = await mk('บิลลงบัญชีแล้ว'); changed = true }
  if (changed) await sb.from('app_settings').upsert({ key: 'google', value: st, updated_at: new Date().toISOString() })
  return { inbox: st.inbox_folder_id!, done: st.done_folder_id! }
}
const moveTo = (token: string, id: string, from: string, to: string) =>
  g(token, `${DRIVE}/${id}?addParents=${to}&removeParents=${from}&fields=id`, { method: 'PATCH', body: '{}' })

/** รูปใบเสร็จจากแอป (พนักงาน/เจ้าของ) ที่ยังไม่อยู่ใน Drive → "บิลลงบัญชีแล้ว" */
async function pushAppPhotos(token: string, sb: SupabaseClient, folder: string) {
  const { data } = await sb.from('receipts').select('id, photo_path, extra_paths').is('drive_url', null).neq('kind', 'inbox').not('photo_path', 'is', null).limit(30)
  const put = async (path: string) => {
    const { data: blob } = await sb.storage.from('photos').download(path)
    if (!blob) return null
    const b = 'tt' + crypto.randomUUID()
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: path.replaceAll('/', '_'), parents: [folder] })}\r\n`,
      `--${b}\r\nContent-Type: ${blob.type || 'image/jpeg'}\r\n\r\n`, blob, `\r\n--${b}--`])
    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
      { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/related; boundary=${b}` }, body })
    if (!res.ok) { console.error('upload', await res.text()); return null }
    return await res.json() as { id: string; webViewLink: string }
  }
  let n = 0
  for (const r of (data ?? []) as { id: string; photo_path: string; extra_paths: string[] | null }[]) {
    const f = await put(r.photo_path)
    if (!f) continue
    // รูปที่เหลือ (ใบเสร็จหลายใบ) สำรองลง Drive โฟลเดอร์เดียวกัน · ในแอปยังเปิดจาก Supabase
    for (const x of r.extra_paths ?? []) await put(x)
    await sb.from('receipts').update({ drive_url: f.webViewLink, drive_file_id: f.id }).eq('id', r.id)
    n++
  }
  return n
}

/** รูปที่อยู่ใน Drive แล้ว + เจ้าของยืนยัน/ปฏิเสธแล้ว → ลบสำเนาออกจาก Supabase (ประหยัดพื้นที่) */
async function cleanStorage(sb: SupabaseClient) {
  const { data } = await sb.from('receipts').select('id, photo_path').neq('status', 'pending').not('drive_file_id', 'is', null).not('photo_path', 'is', null).limit(200)
  const rows = (data ?? []) as { id: string; photo_path: string }[]
  if (!rows.length) return 0
  const { error } = await sb.storage.from('photos').remove(rows.map((r) => r.photo_path))
  if (error) { console.error('clean', error); return 0 }
  await sb.from('receipts').update({ photo_path: null }).in('id', rows.map((r) => r.id))
  return rows.length
}

// ───────── AI ─────────
interface AiLine { code?: string; name: string; qty: number; unit_price: number; amount: number }
interface AiOut {
  type: 'receipt' | 'slip' | 'other'; date?: string; vendor?: string; doc_no?: string; total?: number; vat?: number
  buyer_is_partnership?: boolean; category?: string; lines?: AiLine[]
  slip?: { from_name?: string; from_account?: string; to_name?: string; to_account?: string; memo?: string; ref?: string; bank?: string }
  confidence?: number; note?: string
}
const CATS = ['food', 'beer', 'drink', 'supplies', 'utilities', 'rent', 'wages', 'transport', 'marketing', 'repair', 'fees', 'equipment', 'other']
const TOOL = {
  name: 'record',
  description: 'Record what is written on the Thai receipt / tax invoice / bank transfer slip in the image.',
  input_schema: {
    type: 'object', required: ['type'],
    properties: {
      type: { type: 'string', enum: ['receipt', 'slip', 'other'], description: 'receipt = bill/tax invoice/delivery note; slip = bank or e-wallet transfer slip; other = not a payment document' },
      date: { type: 'string', description: 'YYYY-MM-DD in the Gregorian calendar. Thai Buddhist years (25xx or 2-digit 6x) → subtract 543.' },
      vendor: { type: 'string', description: 'Seller name (receipt) or payee name (slip)' },
      doc_no: { type: 'string', description: 'Receipt / tax invoice number' },
      total: { type: 'number', description: 'FINAL amount paid including VAT (ยอดสุทธิ / จำนวนเงินที่ต้องชำระ / NET AMOUNT), not the pre-VAT subtotal' },
      vat: { type: 'number' },
      buyer_is_partnership: { type: 'boolean', description: `true if the customer/buyer on the document is ห้างหุ้นส่วนสามัญ แทป แอนด์ เทล / Tap & Tale Ordinary Partnership or tax id ${HP_TAX}` },
      category: { type: 'string', enum: CATS },
      lines: { type: 'array', description: 'Item lines exactly as printed (receipts only). amount = line total incl. VAT if the receipt prints it that way.',
        items: { type: 'object', required: ['name', 'qty', 'amount'], properties: {
          code: { type: 'string', description: 'Article / product code printed for the line, digits only' }, name: { type: 'string' },
          qty: { type: 'number' }, unit_price: { type: 'number' }, amount: { type: 'number' } } } },
      slip: { type: 'object', properties: {
        from_name: { type: 'string' }, from_account: { type: 'string', description: 'last visible digits of sender account' },
        to_name: { type: 'string' }, to_account: { type: 'string' }, memo: { type: 'string', description: 'บันทึกช่วยจำ / note' },
        ref: { type: 'string', description: 'transaction reference number (เลขที่รายการ)' }, bank: { type: 'string' } } },
      confidence: { type: 'number', description: '0-1 how sure you are about total and date' },
      note: { type: 'string', description: 'Anything unclear, in Thai, short' },
    },
  },
}
const SYSTEM = `You read photos of purchase documents for a Thai craft-beer bar (Tap&Tale). Read only what is printed; never guess numbers. Use the record tool once.
Rules: total is the amount actually paid incl. VAT. For Makro/CP Axtra/GO Wholesale receipts copy each line's article code. Thai years: 2569 = 2026, "69" = 2026. If a value is unreadable leave it out and say so in note (Thai).`

type Img = { b64: string; mime: string }
async function readImage(b64: string, mime: string, hint: string, more: Img[] = []) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': Deno.env.get('ANTHROPIC_API_KEY') ?? '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: Deno.env.get('AI_MODEL') || 'claude-haiku-5-5', max_tokens: 2000,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: [TOOL], tool_choice: { type: 'tool', name: 'record' },
      messages: [{ role: 'user', content: [
        ...[{ b64, mime }, ...more].map((m) => m.mime === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: m.mime, data: m.b64 } }
          : { type: 'image', source: { type: 'base64', media_type: m.mime, data: m.b64 } }),
        { type: 'text', text: more.length ? `${hint}\n(มี ${more.length + 1} รูป เป็นใบเสร็จของบิลเดียวกันหรือหลายหน้า — รวมรายการและยอดจากทุกรูปเป็นรายการเดียว)` : hint },
      ] }],
    }),
  })
  const d = await res.json()
  if (!res.ok) throw new Error('ai ' + res.status + ' ' + JSON.stringify(d).slice(0, 300))
  const use = (d.content ?? []).find((c: { type: string }) => c.type === 'tool_use')
  return { out: (use?.input ?? { type: 'other', note: 'AI ไม่ตอบ' }) as AiOut, usage: d.usage ?? {} }
}

// ───────── จับคู่ ─────────
const norm = (s: string) => (s ?? '').toLowerCase().replace(/[\s.,()\-_/×x*]+/g, '')
function sim(a: string, b: string) {
  const A = norm(a), B = norm(b)
  if (!A || !B) return 0
  if (A === B) return 1
  const grams = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1) } return m }
  const ga = grams(A), gb = grams(B)
  let inter = 0
  for (const [k, v] of ga) inter += Math.min(v, gb.get(k) ?? 0)
  return (2 * inter) / Math.max(1, A.length - 1 + B.length - 1)
}
const vendorKey = (v?: string) => {
  const s = (v ?? '').toLowerCase()
  if (/makro|แม็คโคร|แมคโคร|axtra|แอ็กซ์ตร้า|แอ็กตร้า/.test(s)) return 'makro'
  if (/go\s*whole|โก โฮลเซล|central food/.test(s)) return 'go'
  if (/7-?eleven|เซเว่น|cp all/.test(s)) return '7eleven'
  return norm(v ?? '').slice(0, 30)
}
const vendorLike: Record<string, string> = { makro: '%makro%', go: '%GO Wholesale%', '7eleven': '%7-Eleven%' }

async function mapLines(sb: SupabaseClient, vk: string, vendor: string, lines: AiLine[], warns: string[]) {
  if (!lines.length) return []
  const codes = lines.map((l) => (l.code ?? '').replace(/\D/g, '')).filter(Boolean)
  const { data: known } = codes.length ? await sb.from('sku_map').select('code, name, item_id').eq('vendor_key', vk).in('code', codes) : { data: [] }
  const byCode = new Map(((known ?? []) as { code: string; name: string; item_id: string | null }[]).map((k) => [k.code, k]))
  // ชื่อที่เคยซื้อจากร้านนี้ (ยืนยันแล้ว) ไว้เทียบเมื่อรหัสเปลี่ยน
  const { data: hist } = await sb.from('sku_map').select('name, item_id').eq('vendor_key', vk).limit(2000)
  const like = vendorLike[vk] ?? `%${vendor}%`
  const { data: led } = await sb.from('ledger').select('id').ilike('vendor', like).eq('direction', 'expense').order('entry_date', { ascending: false }).limit(150)
  const ids = ((led ?? []) as { id: string }[]).map((x) => x.id)
  const { data: past } = ids.length ? await sb.from('ledger_lines').select('description, item_id').in('ledger_id', ids).limit(3000) : { data: [] }
  const names = new Map<string, string | null>()
  for (const x of [...((hist ?? []) as { name: string; item_id: string | null }[]), ...((past ?? []) as { description: string; item_id: string | null }[]).map((p) => ({ name: p.description, item_id: p.item_id }))])
    if (x.name && !names.has(x.name)) names.set(x.name, x.item_id)
  let fuzzy = 0
  const out = lines.map((l, i) => {
    const code = (l.code ?? '').replace(/\D/g, '')
    const k = code ? byCode.get(code) : undefined
    if (k) return { ...l, code, name: k.name, item_id: k.item_id, src: 'code', i }
    let best = '', score = 0
    for (const n of names.keys()) { const s = sim(l.name, n); if (s > score) { score = s; best = n } }
    if (score >= 0.55) { fuzzy++; return { ...l, code, ai_name: l.name, name: best, item_id: names.get(best) ?? null, src: 'name', i } }
    return { ...l, code, item_id: null, src: 'ai', i }
  })
  // จับคู่กับสินค้าในร้าน (เพื่อรับเข้าสต๊อก): ชื่อสินค้าต่อ supplier ใกล้เคียง > ชื่อที่ร้านเรียกอยู่ในชื่อบนบิล
  const miss = out.filter((x) => !x.item_id)
  if (miss.length) {
    const { data: prods } = await sb.from('supplier_products').select('item_id, product_name, pack_qty')
    const { data: its } = await sb.from('items').select('id, name_th').eq('active', true)
    let linked = 0
    for (const x of miss) {
      let best: { item_id: string; pack: number } | null = null, score = 0
      for (const p of (prods ?? []) as { item_id: string; product_name: string; pack_qty: number | null }[]) {
        const sc = sim(x.name, p.product_name); if (sc > score) { score = sc; best = { item_id: p.item_id, pack: Number(p.pack_qty) || 1 } }
      }
      if (best && score >= 0.6) { Object.assign(x, best); linked++; continue }
      const n = norm(x.name); let hit: { id: string; len: number } | null = null
      for (const it of (its ?? []) as { id: string; name_th: string }[]) {
        const k = norm(it.name_th ?? ''); if (k.length >= 3 && n.includes(k) && (!hit || k.length > hit.len)) hit = { id: it.id, len: k.length }
      }
      if (hit) { Object.assign(x, { item_id: hit.id, pack: 1 }); linked++ }
    }
    if (linked) warns.push(`จับคู่กับสินค้าในร้าน ${linked} รายการ (ติ๊กรับเข้าสต๊อกไว้) — ตรวจจำนวนที่เข้าสต๊อก`)
  }
  if (fuzzy) warns.push(`จับคู่ชื่อสินค้าจากประวัติ ${fuzzy} รายการ (รหัสใหม่) — ตรวจชื่อ`)
  const newOnes = out.filter((x) => x.src === 'ai').length
  if (newOnes) warns.push(`สินค้าที่ไม่เคยซื้อ ${newOnes} รายการ — ชื่อจาก AI`)
  return out
}

/** หารายจ่ายเดิมที่บิล/สลิปนี้น่าจะเป็นของรายการนั้น (กันลงซ้ำ) */
async function findMatch(sb: SupabaseClient, o: AiOut, total: number) {
  if (o.doc_no) {
    const { data } = await sb.from('ledger').select('id, entry_date, amount, vendor, channel').eq('doc_no', o.doc_no).eq('direction', 'expense').limit(1)
    if (data?.length) return data[0]
  }
  if (!total || !o.date) return null
  const from = new Date(Date.parse(o.date) - 21 * 864e5).toISOString().slice(0, 10)
  const to = new Date(Date.parse(o.date) + 3 * 864e5).toISOString().slice(0, 10)
  const { data } = await sb.from('ledger').select('id, entry_date, amount, vendor, channel, evidence_url, receipt_id').eq('direction', 'expense')
    .gte('entry_date', from).lte('entry_date', to).gte('amount', total - 1).lte('amount', total + 1).limit(5)
  const cands = ((data ?? []) as { id: string; entry_date: string; amount: number; vendor: string | null; channel: string | null; evidence_url: string | null; receipt_id: string | null }[])
  const name = o.type === 'slip' ? o.slip?.to_name ?? o.vendor ?? '' : o.vendor ?? ''
  cands.sort((a, b) => (a.channel ? 1 : 0) - (b.channel ? 1 : 0) || sim(b.vendor ?? '', name) - sim(a.vendor ?? '', name))
  // สลิป: ต้องเป็นรายการที่ยังไม่ได้ระบุว่าจ่ายจากไหน หรือชื่อตรงกัน
  const c = cands.find((x) => !x.channel || sim(x.vendor ?? '', name) >= 0.5)
  return c ?? null
}

/** ผู้รับ/ผู้ขายที่เคยมีประวัติ → หมวด + ในนามห้าง */
async function history(sb: SupabaseClient, name: string) {
  if (!name) return null
  const key = name.replace(/^(นาย|นางสาว|น\.ส\.|นาง|บจก\.|บริษัท)\s*/, '').split(/\s+/).slice(0, 2).join(' ')
  if (key.length < 3) return null
  const { data } = await sb.from('ledger').select('vendor, category, invoice_to_hp').ilike('vendor', `%${key}%`).eq('direction', 'expense').order('entry_date', { ascending: false }).limit(1)
  return ((data ?? []) as { vendor: string; category: string | null; invoice_to_hp: boolean | null }[])[0] ?? null
}

function toB64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf); let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** อ่านรูป → ข้อมูลบิล + รายการสินค้าที่จับคู่แล้ว (ใช้ทั้งไฟล์จาก Drive และรูปที่พนักงานส่งผ่านแอป) */
async function analyze(sb: SupabaseClient, buf: ArrayBuffer, mime: string, hint: string, more: { buf: ArrayBuffer; mime: string }[] = []) {
  const { out: o, usage } = await readImage(toB64(buf), mime, hint, more.map((m) => ({ b64: toB64(m.buf), mime: m.mime })))
  const warns: string[] = []
  if (o.note) warns.push(o.note)
  if ((o.confidence ?? 1) < 0.7) warns.push('AI ไม่มั่นใจยอด/วันที่ — ตรวจกับรูป')
  const isSlip = o.type === 'slip'
  let total = Number(o.total) || 0
  const vendor = (isSlip ? o.slip?.to_name || o.vendor : o.vendor) ?? ''
  const vk = vendorKey(vendor)
  const lines = isSlip ? [] : await mapLines(sb, vk, vendor, o.lines ?? [], warns)
  const sum = Math.round(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100
  if (lines.length && total && Math.abs(sum - total) > 1) warns.push(`รวมรายการ ${sum.toLocaleString()} ไม่เท่ายอดชำระ ${total.toLocaleString()} (อาจมีส่วนลด/VAT แยก)`)
  if (!total && sum) total = sum
  if (isSlip && o.slip?.ref) {
    const { data: dup } = await sb.from('receipts').select('id').eq('ocr->slip->>ref', o.slip.ref).limit(1)
    if (dup?.length) warns.push('สลิปนี้เคยส่งมาแล้ว (เลขที่รายการซ้ำ) — ปฏิเสธได้')
  }
  const match = o.type === 'other' ? null : await findMatch(sb, o, total)
  const hist = await history(sb, vendor)
  const ocr = { ai: true, ...o, total, vendor_key: vk, warnings: warns,
    lines: lines.map((l) => ({ code: l.code, name: l.name, ai_name: (l as { ai_name?: string }).ai_name, src: l.src })),
    match: match ? { id: match.id, entry_date: match.entry_date, amount: Number(match.amount), vendor: match.vendor, channel: match.channel } : null,
    hist: hist ? { vendor: hist.vendor, category: hist.category, invoice_to_hp: hist.invoice_to_hp } : null,
    usage: { in: usage.input_tokens ?? 0, out: usage.output_tokens ?? 0, cache: usage.cache_read_input_tokens ?? 0 } }
  return { o, ocr, total, vendor, hist, lines, isSlip }
}
const lineRows = (receiptId: string, lines: (AiLine & { item_id?: string | null; pack?: number })[]) => lines.map((l, i) => {
  const qty = Number(l.qty) > 0 ? Number(l.qty) : 1
  return { receipt_id: receiptId, item_id: l.item_id ?? null, description: String(l.name ?? '').slice(0, 200) || '-', qty, unit: null,
    unit_price: Number(l.unit_price) || (Number(l.amount) || 0) / qty, amount: Number(l.amount) || 0, sort: i, to_stock: false, stock_qty: l.item_id ? Math.round(qty * (l.pack ?? 1) * 1000) / 1000 : null }
})

/** รูปที่พนักงานส่งผ่านแอปที่ยังไม่มีรายการสินค้า (ถ่ายรูปอย่างเดียว หรือคีย์แค่ยอด) → AI อ่านแล้วเติมให้ */
async function readAppPhotos(sb: SupabaseClient, limit: number) {
  const { data } = await sb.from('receipts').select('id, photo_path, extra_paths, vendor, doc_no, amount').in('kind', ['goods', 'photo']).eq('status', 'pending').is('ocr', null)
    .not('photo_path', 'is', null).order('created_at').limit(limit)
  let n = 0
  for (const r of (data ?? []) as { id: string; photo_path: string; extra_paths: string[] | null; vendor: string | null; doc_no: string | null; amount: number | null }[]) {
    const { count } = await sb.from('ledger_lines').select('id', { count: 'exact', head: true }).eq('receipt_id', r.id)
    if (count) continue
    const { data: blob } = await sb.storage.from('photos').download(r.photo_path)
    if (!blob) continue
    const more: { buf: ArrayBuffer; mime: string }[] = []
    for (const x of (r.extra_paths ?? []).slice(0, 5)) {
      const { data: b2 } = await sb.storage.from('photos').download(x)
      if (b2) more.push({ buf: await b2.arrayBuffer(), mime: b2.type || 'image/jpeg' })
    }
    const a = await analyze(sb, await blob.arrayBuffer(), blob.type || 'image/jpeg', 'รูปที่พนักงานถ่ายตอนรับของเข้าร้าน', more)
    // พนักงานคีย์ยอดไว้แล้ว → ใช้ยอดเดิม แต่เตือนถ้า AI อ่านได้ไม่เท่า
    a.ocr.match = null // รูปจากแอป: รายจ่ายของบิลนี้ (ถ้ามี) ผูกกับ receipt_id อยู่แล้ว
    const staff = Number(r.amount) || 0
    if (staff && a.total && Math.abs(staff - a.total) > 1) a.ocr.warnings.push(`พนักงานกรอกยอด ${staff.toLocaleString()} แต่ AI อ่านได้ ${a.total.toLocaleString()} — ตรวจกับรูป`)
    await sb.from('receipts').update({ ocr: a.ocr, amount: staff || a.total || null, vendor: r.vendor ?? (a.hist?.vendor ?? (a.vendor || null)),
      supplier_hint: r.vendor ?? (a.hist?.vendor ?? (a.vendor || null)), doc_no: r.doc_no ?? a.o.doc_no ?? null }).eq('id', r.id)
    if (a.lines.length) await sb.from('ledger_lines').insert(lineRows(r.id, a.lines))
    n++
  }
  return n
}

async function processFile(gt: string, sb: SupabaseClient, f: { id: string; name: string; mimeType: string; webViewLink: string; thumbnailLink?: string; size?: string; createdTime: string }, folders: { inbox: string; done: string }) {
  // ไฟล์นี้อ่านไปแล้ว (เช่น ย้ายไม่สำเร็จรอบก่อน) → ย้ายอย่างเดียว
  const { data: seen } = await sb.from('receipts').select('id').eq('drive_file_id', f.id).limit(1)
  if (seen?.length) { await moveTo(gt, f.id, folders.inbox, folders.done); return 'moved' }
  // ย่อรูป: ใช้ภาพย่อของ Drive (กว้างสุด 1600px) · PDF ใช้ไฟล์จริงถ้าไม่ใหญ่
  let buf: ArrayBuffer | null = null, mime = 'image/jpeg'
  if (f.mimeType === 'application/pdf' && Number(f.size ?? 0) < 4e6) {
    const r = await fetch(`${DRIVE}/${f.id}?alt=media`, { headers: { authorization: `Bearer ${gt}` } }); if (r.ok) { buf = await r.arrayBuffer(); mime = 'application/pdf' }
  }
  if (!buf && f.thumbnailLink) {
    const r = await fetch(f.thumbnailLink.replace(/=s\d+$/, '=s1600'), { headers: { authorization: `Bearer ${gt}` } })
    if (r.ok) { buf = await r.arrayBuffer(); mime = r.headers.get('content-type')?.split(';')[0] || 'image/jpeg' }
  }
  if (!buf && Number(f.size ?? 0) < 4.5e6) {
    const r = await fetch(`${DRIVE}/${f.id}?alt=media`, { headers: { authorization: `Bearer ${gt}` } }); if (r.ok) { buf = await r.arrayBuffer(); mime = f.mimeType }
  }
  if (!buf) return 'unreadable'
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'].includes(mime)) mime = 'image/jpeg'

  const { o, ocr, total, vendor, hist, lines, isSlip } = await analyze(sb, buf, mime, `ไฟล์: ${f.name}`)
  // ไม่เก็บสำเนาใน Supabase · แอปแสดงภาพย่อ/ลิงก์จาก Drive
  const { data: rc, error } = await sb.from('receipts').insert({
    photo_path: null, drive_url: f.webViewLink, drive_file_id: f.id, kind: 'inbox', status: 'pending',
    supplier_hint: hist?.vendor ?? vendor ?? null, vendor: hist?.vendor ?? (vendor || null), doc_no: o.doc_no ?? (isSlip ? o.slip?.ref ?? null : null),
    amount: total || null, note: isSlip ? [o.slip?.memo, o.slip?.from_name ? `จาก ${o.slip.from_name}` : ''].filter(Boolean).join(' · ') || null : null,
    ocr: { ...ocr, file_name: f.name }, uploaded_by: null,
  }).select('id').single()
  if (error) throw error
  if (lines.length) {
    const { error: le } = await sb.from('ledger_lines').insert(lineRows((rc as { id: string }).id, lines))
    if (le) console.error('lines', le)
  }
  await moveTo(gt, f.id, folders.inbox, folders.done)
  return 'read'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = Deno.env.get('SUPABASE_URL')!, service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const sb = createClient(url, service, { auth: { persistSession: false } })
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
  if (!Deno.env.get('GOOGLE_REFRESH_TOKEN')) return json({ error: 'google_not_connected' }, 400)

  const res = { uploaded: 0, cleaned: 0, app_read: 0, read: 0, moved: 0, failed: 0, left: 0, errors: [] as string[] }
  try {
    const gt = await googleToken()
    const sa = await saToken() // อ่าน/ย้ายไฟล์ในโฟลเดอร์ที่แชร์ให้ (ถ้าไม่ตั้ง ใช้โทเคน OAuth)
    const rd = sa ?? gt
    const folders = await ensureFolders(gt, sb)
    res.uploaded = await pushAppPhotos(gt, sb, folders.done)
    try { res.cleaned = await cleanStorage(sb) } catch (e) { res.errors.push('clean: ' + String(e).slice(0, 200)) }
    if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ ok: true, ...res, note: 'no_ai_key', folders })
    try { res.app_read = await readAppPhotos(sb, MAX_PER_RUN) } catch (e) { res.errors.push('app: ' + String(e).slice(0, 200)) }
    const q = encodeURIComponent(`'${folders.inbox}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = 'application/pdf')`)
    const list = await g(rd, `${DRIVE}?q=${q}&orderBy=createdTime&pageSize=100&fields=files(id,name,mimeType,webViewLink,thumbnailLink,size,createdTime)`)
    const files = (list.files ?? []) as Parameters<typeof processFile>[2][]
    ;(res as Record<string, unknown>).found = files.length
    // โทเคนแบบ drive.file มองไม่เห็นไฟล์ที่คนอื่น/แอปอื่นอัปโหลด → แจ้งให้เห็น
    if (!sa && !/auth\/drive(\s|$|\))/.test(tokenScope + ' ')) res.errors.push(`ยังไม่ได้ตั้ง GOOGLE_SA_JSON และโทเคน Google ไม่มีสิทธิ์ Drive เต็ม (scope: ${tokenScope || '?'}) — มองไม่เห็นไฟล์ที่คนอื่นอัปโหลด`)
    res.left = Math.max(0, files.length - MAX_PER_RUN)
    for (const f of files.slice(0, MAX_PER_RUN)) {
      try {
        const r = await processFile(rd, sb, f, folders)
        if (r === 'read') res.read++; else if (r === 'moved') res.moved++; else { res.failed++; res.errors.push(`${f.name}: ${r}`) }
      } catch (e) { res.failed++; res.errors.push(`${f.name}: ${String(e).slice(0, 200)}`) }
    }
    await sb.from('app_settings').upsert({ key: 'receipt_inbox_last', value: { at: new Date().toISOString(), ...res }, updated_at: new Date().toISOString() })
    return json({ ok: true, ...res, folders, scope: tokenScope, sa: saEmail || null })
  } catch (e) {
    console.error(e)
    const detail = String(e).slice(0, 300)
    // บันทึกความผิดพลาดไว้ให้หน้าเจ้าของเตือน (เช่น โทเคน Google หมดอายุ/ถูกยกเลิก)
    try { await sb.from('app_settings').upsert({ key: 'receipt_inbox_last', value: { at: new Date().toISOString(), ...res, error: detail, google_auth: detail.includes('google_auth') }, updated_at: new Date().toISOString() }) } catch { /* ไม่เป็นไร */ }
    return json({ error: 'inbox_failed', detail, ...res }, 500)
  }
})
