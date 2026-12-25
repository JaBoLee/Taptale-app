// Edge Function: อ่านอีเมลแจ้งเตือน K PLUS ที่ร้านส่งต่อมา → bank_txns (รอเทียบกับบัญชี ไม่ลงบัญชีเอง)
// เรียกโดย cron ทุกวัน 04:00 ไทย (run_bank_mail) หรือเจ้าของกดในแอป
// secrets: SHOP_MAIL_USER (กล่องที่รับเมลส่งต่อ = mathfirststep), SHOP_MAIL_APP_PASSWORD (รหัสผ่านสำหรับแอปของ Google 16 ตัว)
// ขอเฉพาะเมลที่ส่งถึง SHOP (อีเมลร้าน) · เมลธนาคารส่วนตัวในกล่องเดียวกันไม่ถูกดึง · บันทึกแล้วย้ายเมลฉบับนั้นไปถังขยะ · บัญชีที่ไม่อยู่ใน money_accounts ทิ้งทันที ไม่บันทึก
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { acctKeys, readBank } from './logic.ts'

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
