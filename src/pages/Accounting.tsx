import { useCallback, useEffect, useState, type ReactNode } from 'react'
import * as XLSX from 'xlsx'
import { useTranslation } from 'react-i18next'
import { loadPeriod, summarize } from './Dashboard'
import { sb, ymd, addDays, fmtMoney, fmtDate, fmtDateTime, photoUrl, driveThumb, uploadPhoto, loadMembers, type Member } from '../lib/db'
import { LineEditor, emptyLine, fromRows, linesTotal, saveLedgerLines, type Line, type LineRow } from '../components/LineEditor'
import { Button, Card, Empty, Field, Msg, Page, Row, Seg, inputCls } from '../components/ui'
import { PosTab, loadPosMonth } from '../components/PosTab'
import { entityFor } from '../../supabase/functions/account-sync/logic'
import { BalanceTab } from '../components/BalanceTab'
import { BankAlert, BankMailTab, useBankRecon } from '../components/BankMailTab'
import { loadKegCredit, creditDays, prevMonth, type KegCredit } from '../lib/ownerTodo'
import { DupGuard, DupesCard, findSimilar, type Similar } from '../components/Dupes'
import { Group } from '../components/Group'
import { EntryList } from '../components/EntryList'

interface Entry { id: string; entry_date: string; direction: 'income' | 'expense'; amount: number; vat: number | null; has_tax_invoice: boolean | null; invoice_to_hp?: boolean
  category: string | null; vendor: string | null; description: string | null; source: string; receipt_id: string | null; channel?: 'cash' | 'transfer' | 'owner_cash' | 'card' | 'partner' | null
  doc_no?: string | null; holder_id?: string | null; cash_movement_id?: string | null; entity?: 'hp' | 'iew' | null; evidence_url?: string | null; needs_check?: string | null; paid_on?: string | null
  updated_at?: string; reimbursed_at?: string | null }
/** ประวัติการแก้/ยกเลิกรายการบัญชี (migration 0032) */
interface Hist { id: string; ledger_id: string; action: 'edit' | 'cancel' | 'restore'; reason: string | null; before: Entry | null; after: Entry | null; restored_at: string | null; by_id: string | null; created_at: string }
interface Rcpt { id: string; photo_path: string | null; extra_paths?: string[] | null; drive_file_id?: string | null; supplier_hint: string | null; note: string | null; created_at: string; uploaded_by: string
  kind?: string; supplier_id?: string | null; vendor?: string | null; doc_no?: string | null; amount?: number | null; drive_url?: string | null; ocr?: Ocr | null }
/** ผลที่ AI อ่านจากบิลในโฟลเดอร์ Drive (Edge Function receipt-inbox) */
interface Ocr { ai?: boolean; type?: 'receipt' | 'slip' | 'other'; date?: string; vendor?: string; total?: number; vat?: number; category?: string; buyer_is_partnership?: boolean; vendor_key?: string
  warnings?: string[]; lines?: { code?: string; name: string; ai_name?: string; src?: string }[]
  slip?: { from_name?: string; from_account?: string; to_name?: string; to_account?: string; memo?: string; ref?: string; bank?: string }
  match?: { id: string; entry_date: string; amount: number; vendor: string | null; channel: string | null } | null
  hist?: { vendor: string; category: string | null; invoice_to_hp: boolean | null } | null; ask?: string }

/** ความคล้ายของชื่อ (bigram dice) ใช้เดาว่าสลิปจ่ายให้รายการไหน */
function nameSim(a: string, b: string) {
  const g = (x: string) => { const t = x.toLowerCase().replace(/[\s.,()\-_/]+/g, ''); const m = new Map<string, number>(); for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1); return m }
  const A = g(a), B = g(b); let n = 0, ta = 0, tb = 0
  A.forEach((v, k) => { ta += v; n += Math.min(v, B.get(k) ?? 0) }); B.forEach((v) => { tb += v })
  return ta + tb ? (2 * n) / (ta + tb) : 0
}

const CATS = ['food', 'beer', 'supplies', 'utilities', 'rent', 'wages', 'transport', 'marketing', 'repair', 'fees', 'equipment', 'sales', 'keg_sale', 'other']

function monthRange(m: string) {
  const [y, mo] = m.split('-').map(Number)
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
  return { from: `${m}-01`, to: `${next}-01` }
}

type Ch = 'cash' | 'transfer' | 'owner_cash' | 'partner'
/** ช่องทางที่ต้องระบุคน: เงินสดที่เจ้าของถือ / หุ้นส่วนจ่ายก่อน */
const needsWho = (c: string) => c === 'owner_cash' || c === 'partner'
/** จ่ายจากเงินในลิ้นชัก: ลงรายจ่ายก่อนโดยยังไม่ระบุช่องทาง แล้วผูกกับลิ้นชัก (0035) — เงินลิ้นชักถูกหักด้วย */
const toDrawer = async (id: string, date: string | null, force: boolean) => (await sb.rpc('ledger_to_drawer', { p_id: id, p_date: date || null, p_force: force })).error

/** จ่ายด้วย: โอน/บัตร · เงินสดที่เจ้าของถือ (เลือกคน) · หุ้นส่วนจ่ายก่อน (ค้างคืน) */
function PaidBy({ channel, holder, owners, income, drawer, onChange }: { channel: string; holder: string; owners: Member[]; income?: boolean; drawer?: boolean
  onChange: (channel: Ch, holder: string) => void }) {
  const { t } = useTranslation()
  const opts = income
    ? [{ value: 'transfer' as const, label: t('acct.ch_in_transfer') }, { value: 'cash' as const, label: t('acct.ch_in_cash') }]
    : [{ value: 'transfer' as const, label: t('acct.ch_transfer') }, ...(drawer ? [{ value: 'cash' as const, label: t('acct.ch_drawer') }] : []), { value: 'owner_cash' as const, label: t('acct.ch_owner_cash') }, { value: 'partner' as const, label: t('acct.ch_partner') }]
  return (
    <>
      <Seg label={income ? t('acct.received_by') : t('acct.channel')} value={channel as Ch} onChange={(v) => onChange(v, holder)} options={opts} />
      {drawer && !income && channel === 'cash' && <span className="text-xs text-muted">{t('acct.drawer_pay_hint')}</span>}
      {needsWho(channel) && (
        <Field label={channel === 'partner' ? t('acct.partner_who') : t('acct.holder')} hint={channel === 'partner' ? t('acct.partner_hint') : t('acct.holder_hint')}>
          <select className={inputCls} value={holder} onChange={(e) => onChange(channel as Ch, e.target.value)}>
            <option value="">{t('common.choose')}</option>
            {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
          </select>
        </Field>
      )}
    </>
  )
}

/** วันที่จ่ายเงินจริง (ยอดคงเหลือหักตามวันนี้) · วันที่ของรายการยังเป็นวันที่ของมา */
function PaidOn({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  return <Field label={t('acct.paid_on')} hint={t('acct.paid_on_hint')}><input type="date" className={inputCls} value={value} max={ymd()} onChange={(e) => onChange(e.target.value)} /></Field>
}

function ReceiptReview({ r, owners, onDone }: { r: Rcpt; owners: Member[]; onDone: () => void }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string | null>(null)
  const ai = r.ocr?.ai ? r.ocr : null
  const aiDate = ai?.date && /^\d{4}-\d{2}-\d{2}$/.test(ai.date) && ai.date <= ymd() ? ai.date : null
  const [f, setF] = useState({ vendor: r.vendor ?? r.supplier_hint ?? '', doc_no: r.doc_no ?? '', entry_date: aiDate ?? r.created_at.slice(0, 10), amount: r.amount ? String(Number(r.amount)) : '',
    vat: ai?.vat ? String(ai.vat) : '', has_tax_invoice: false, inv_hp: !!(ai?.buyer_is_partnership || ai?.hist?.invoice_to_hp),
    category: ai?.hist?.category ?? ai?.category ?? (ai?.type === 'slip' ? 'other' : 'food'),
    channel: 'transfer' as Ch, holder: '', paid_on: ai?.type === 'slip' && aiDate ? aiDate : ymd() })
  // บิล/สลิปจาก Drive ที่น่าจะเป็นของรายจ่ายเดิม → ผูกกับรายการเดิม ไม่ลงซ้ำ
  const [useMatch, setUseMatch] = useState(!!ai?.match)
  // สลิป/บิลจ่ายเงิน: เลือกรายการค้างจ่ายที่เงินก้อนนี้จ่ายให้ (ถังเบียร์ที่ยังไม่จ่าย, หุ้นส่วนสำรองจ่าย ฯลฯ) — จ่ายหลายรายการในสลิปเดียวได้
  type Open = { id: string; entry_date: string; amount: number; vendor: string | null; description: string | null; channel: string | null; kind: 'unpaid' | 'owed' }
  const [opens, setOpens] = useState<Open[]>([])
  const [ticks, setTicks] = useState<Set<string>>(new Set())
  const [ask, setAsk] = useState(ai?.ask ?? '')
  useEffect(() => {
    if (!ai || ai.type === 'receipt') return
    Promise.all([
      sb.from('ledger').select('id, entry_date, amount, vendor, description, channel').eq('direction', 'expense').is('channel', null).in('source', ['keg', 'manual', 'receipt', 'import']).gte('entry_date', '2026-10-01').order('entry_date'),
      sb.from('ledger').select('id, entry_date, amount, vendor, description, channel').eq('channel', 'partner').is('reimbursed_at', null).order('entry_date'),
    ]).then(([u, o]) => {
      const xs: Open[] = [...((u.data ?? []) as Open[]).map((x) => ({ ...x, amount: Number(x.amount), kind: 'unpaid' as const })),
        ...((o.data ?? []) as Open[]).map((x) => ({ ...x, amount: Number(x.amount), kind: 'owed' as const }))].filter((x) => x.id !== ai.match?.id)
      const to = ai.slip?.to_name ?? ai.vendor ?? r.vendor ?? ''
      const total = Number(r.amount) || 0
      xs.sort((a, b) => nameSim(b.vendor ?? '', to) - nameSim(a.vendor ?? '', to) || a.entry_date.localeCompare(b.entry_date))
      setOpens(xs)
      // เดาไว้ก่อน: รายการของผู้รับเงินคนนี้ที่รวมกันได้เท่ายอดสลิป (หรือรายการเดียวที่ยอดเท่ากัน)
      if (ai.match) return
      const same = xs.filter((x) => to && nameSim(x.vendor ?? '', to) >= 0.5)
      const sumSame = same.reduce((n, x) => n + x.amount, 0)
      const one = xs.find((x) => Math.abs(x.amount - total) <= 1)
      if (same.length && Math.abs(sumSame - total) <= 1) setTicks(new Set(same.map((x) => x.id)))
      else if (one) setTicks(new Set([one.id]))
    })
  }, [r.id])
  const tickSum = opens.filter((x) => ticks.has(x.id)).reduce((n, x) => n + x.amount, 0)
  const toggle = (id: string) => setTicks((s0) => { const s1 = new Set(s0); if (s1.has(id)) s1.delete(id); else s1.add(id); return s1 })
  const [lines, setLines] = useState<Line[]>([])
  const [linked, setLinked] = useState<{ id: string; cash_movement_id: string | null; source?: string } | null | undefined>(undefined)
  const [cands, setCands] = useState<{ id: string; cash_movement_id: string | null; amount: number; entry_date: string; description: string | null; category: string | null }[]>([])
  useEffect(() => {
    // กันลงซ้ำ: ใบเสร็จที่ถ่ายแยก แต่ซื้อด้วยเงินสดจากลิ้นชักที่บันทึกตอนนำเงินออกไปแล้ว
    const d = r.created_at.slice(0, 10)
    sb.from('ledger').select('id, cash_movement_id, amount, entry_date, description, category').eq('source', 'cash_drawer').is('receipt_id', null)
      .gte('entry_date', addDays(d, -2)).lte('entry_date', addDays(d, 1)).order('entry_date', { ascending: false })
      .then(({ data }) => setCands(((data as typeof cands) ?? []).map((c) => ({ ...c, amount: Number(c.amount) }))))
  }, [r.created_at])
  const linkTo = async (id: string) => {
    const c = cands.find((x) => x.id === id)
    if (!c) { setLinked(null); setLines([]); return }
    setLinked({ id: c.id, cash_movement_id: c.cash_movement_id, source: 'cash_drawer' })
    setF((v) => ({ ...v, amount: String(c.amount), category: c.category ?? v.category }))
    if (c.cash_movement_id) {
      const { data: ls } = await sb.from('ledger_lines').select('*').eq('cash_movement_id', c.cash_movement_id).order('sort')
      setLines(ls && ls.length ? fromRows(ls as LineRow[]) : [])
    }
  }
  const [picked, setPicked] = useState('')
  useEffect(() => {
    // ใบเสร็จที่แนบมากับ "นำเงินออกจากลิ้นชัก": มีรายการบัญชีเงินสด + รายการสินค้าที่พนักงานกรอกไว้แล้ว
    // ใบรับของที่พนักงานคีย์ (goods) ระบบลงบัญชีไว้แล้ว + มีรายการสินค้าแล้ว → เจ้าของตรวจ/แก้/เลือกช่องทางจ่าย
    sb.from('ledger').select('id, cash_movement_id, amount, source').eq('receipt_id', r.id).limit(1).then(async ({ data }) => {
      const l = (data as { id: string; cash_movement_id: string | null; amount: number; source: string }[] | null)?.[0] ?? null
      setLinked(l)
      if (l) setF((v) => ({ ...v, amount: String(Number(l.amount)) }))
      const q = l?.cash_movement_id ? sb.from('ledger_lines').select('*').eq('cash_movement_id', l.cash_movement_id) : sb.from('ledger_lines').select('*').eq('receipt_id', r.id)
      const { data: ls } = await q.order('sort')
      // รายการที่ AI อ่าน: สินค้าที่จับคู่กับของในร้านได้ → ติ๊กรับเข้าสต๊อกไว้ก่อน (ตอนกดยืนยัน)
      if (ls && ls.length) setLines(fromRows(ls as LineRow[]).map((x) => (r.ocr?.ai && x.item_id && !x.stock_event_id ? { ...x, to_stock: true, stock_qty: x.stock_qty || x.qty } : x)))
    })
  }, [r.id, r.ocr?.ai])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [drawerEx, setDrawerEx] = useState(false)
  /** บันทึกไม่สำเร็จ: บอกเหตุผลบนจอ ไม่ปล่อยให้เงียบ */
  const fail = (m?: string) => { setBusy(false); setMsg({ ok: false, text: `${t('common.save_failed')}${m ? ` (${m})` : ''}` }) }
  /** ปิดใบเสร็จออกจากคิว — ถ้าไม่มีแถวถูกแก้ (สิทธิ์/หายไปแล้ว) ถือว่าไม่สำเร็จ */
  const closeReceipt = async (patch: Record<string, unknown>) => {
    const { data, error } = await sb.from('receipts').update(patch).eq('id', r.id).select('id')
    return error?.message ?? (data?.length ? null : 'receipts')
  }
  useEffect(() => { photoUrl(r.photo_path).then((u) => setUrl(u ?? driveThumb(r.drive_file_id))) }, [r.photo_path, r.drive_file_id])
  // ใบเสร็จมาหลายใบ/หลายหน้า: รูปที่เหลือแสดงต่อท้ายรูปแรก
  const [extraUrls, setExtraUrls] = useState<string[]>([])
  useEffect(() => { Promise.all((r.extra_paths ?? []).map((x) => photoUrl(x))).then((us) => setExtraUrls(us.filter((u): u is string => !!u))) }, [r.extra_paths])
  // ใบเสร็จในนามห้าง: จำค่าจากผู้ขาย (supplier) หรือรายการก่อนหน้าของผู้ขายชื่อเดียวกัน
  useEffect(() => {
    (async () => {
      let v = false
      if (r.supplier_id) v = !!((await sb.from('suppliers').select('invoice_to_hp').eq('id', r.supplier_id).maybeSingle()).data as { invoice_to_hp?: boolean } | null)?.invoice_to_hp
      const name = r.vendor ?? r.supplier_hint
      if (!v && name) v = !!((await sb.from('ledger').select('invoice_to_hp').eq('vendor', name).eq('direction', 'expense').order('created_at', { ascending: false }).limit(1)).data as { invoice_to_hp: boolean }[] | null)?.[0]?.invoice_to_hp
      if (v) setF((x) => ({ ...x, inv_hp: true }))
    })()
  }, [r.supplier_id, r.vendor, r.supplier_hint])

  /** เรียนรู้รหัสสินค้า → ชื่อที่ยืนยันแล้ว (ใช้กับบิลครั้งต่อไป) */
  const learn = async () => {
    if (!ai?.vendor_key || !ai.lines?.length) return
    const rows = ai.lines.map((l, i) => ({ l, line: lines[i] })).filter((x) => x.l.code && x.line?.description.trim())
      .map(({ l, line }) => ({ vendor_key: ai.vendor_key!, code: l.code!, name: line.description.trim(), item_id: line.item_id, last_price: Number(line.unit_price) || null, updated_at: new Date().toISOString() }))
    if (rows.length) await sb.from('sku_map').upsert(rows)
  }
  const postMatch = async () => {
    const m = ai!.match!
    setBusy(true)
    const upd: Record<string, unknown> = { evidence_url: r.drive_url ?? null, receipt_id: r.id }
    if (ai!.type === 'slip' || !m.channel) Object.assign(upd, f.channel === 'cash' ? {} : { channel: f.channel, holder_id: needsWho(f.channel) ? f.holder : null, paid_on: f.channel === 'partner' ? null : f.paid_on || null, needs_check: null })
    if (f.doc_no && ai!.type !== 'slip') upd.doc_no = f.doc_no
    if (f.inv_hp) upd.invoice_to_hp = true
    const { error } = await sb.from('ledger').update(upd).eq('id', m.id)
    if (!error && lines.length) {
      const { count } = await sb.from('ledger_lines').select('id', { count: 'exact', head: true }).eq('ledger_id', m.id)
      if (!count) await sb.from('ledger_lines').update({ ledger_id: m.id }).eq('receipt_id', r.id)
    }
    if (error) return fail(error.message)
    if (f.channel === 'cash' && !m.channel) { const de = await toDrawer(m.id, f.paid_on, drawerEx); if (de) { setDrawerEx(de.message.includes('drawer_exists')); return fail(editErr(de.message, t)) } }
    await learn()
    const e2 = await closeReceipt({ status: 'posted' })
    if (e2) return fail(e2)
    setBusy(false); onDone()
  }
  /** สลิปนี้จ่ายรายการค้างจ่ายที่ติ๊กไว้ → ใส่ช่องทาง/วันที่จ่าย/หลักฐานให้รายการเดิม ไม่ลงรายจ่ายซ้ำ · เงินที่เกิน = รายจ่ายใหม่ส่วนต่าง */
  const postPays = async () => {
    setBusy(true)
    const { data: u } = await sb.auth.getUser()
    const paidOn = f.paid_on || ymd()
    let error = null
    for (const x of opens.filter((o) => ticks.has(o.id))) {
      const res = x.kind === 'owed'
        ? await sb.from('ledger').update({ reimbursed_at: `${paidOn}T12:00:00+07:00`, reimbursed_by: u.user?.id ?? null, reimbursed_channel: f.channel === 'partner' ? 'transfer' : f.channel, evidence_url: r.drive_url ?? null }).eq('id', x.id)
        : await sb.from('ledger').update({ channel: f.channel, holder_id: needsWho(f.channel) ? f.holder : null, paid_on: f.channel === 'partner' ? null : paidOn, evidence_url: r.drive_url ?? null, needs_check: null }).eq('id', x.id)
      error = error ?? res.error
    }
    const amount = Number(f.amount) || 0
    const rest = Math.round((amount - tickSum) * 100) / 100
    if (!error && rest > 1) {
      const res = await sb.from('ledger').insert({ entry_date: f.entry_date, direction: 'expense', amount: rest, category: f.category, vendor: f.vendor || null,
        description: t('acct.pay_rest_desc'), source: 'receipt', receipt_id: r.id, channel: f.channel, holder_id: needsWho(f.channel) ? f.holder : null,
        paid_on: f.channel === 'partner' ? null : paidOn, invoice_to_hp: f.inv_hp, evidence_url: r.drive_url ?? null })
      error = res.error
    }
    if (error) return fail(error.message)
    const e2 = await closeReceipt({ status: 'posted', ocr: { ...(ai ?? {}), posted: { paid: [...ticks], rest } } })
    if (e2) return fail(e2)
    setBusy(false); onDone()
  }
  const keepAsk = async () => {
    setBusy(true)
    await sb.from('receipts').update({ ocr: { ...(ai ?? {}), ask: ask.trim() || t('acct.ask_default') } }).eq('id', r.id)
    setBusy(false); onDone()
  }
  const [dup, setDup] = useState<Similar[]>([])
  const post = async (force = false) => {
    if (ai?.match && useMatch) return postMatch()
    if (ticks.size) return postPays()
    const amount = Number(f.amount) || linesTotal(lines)
    const fromDrawer = linked?.source === 'cash_drawer'
    const drawer = f.channel === 'cash' && !fromDrawer // เลือก "เงินในลิ้นชัก" เอง
    if (!amount) { setMsg({ ok: false, text: t('acct.need_amount') }); return }
    if (needsWho(f.channel) && !f.holder && !fromDrawer) { setMsg({ ok: false, text: t('acct.need_holder') }); return }
    setMsg(null)
    setBusy(true)
    // ลงใหม่ (ไม่ได้ผูกรายการเดิม): มีรายจ่ายยอดเท่ากัน ±3 วัน → ถามก่อน
    if (!linked && !force) {
      const d = await findSimilar(amount, f.paid_on || f.entry_date)
      if (d.length) { setDup(d); setBusy(false); return }
    }
    setDup([])
    const row = { entry_date: f.entry_date, direction: 'expense', amount, vat: f.vat ? Number(f.vat) : null,
      has_tax_invoice: f.has_tax_invoice, invoice_to_hp: f.inv_hp, category: f.category, vendor: f.vendor || null, doc_no: f.doc_no || null }
    // มีรายการบัญชีเงินสดจากลิ้นชักอยู่แล้ว → แก้รายการเดิม ไม่ลงซ้ำ
    let id = linked?.id ?? null
    let error = null
    const paidOn = f.channel === 'partner' ? null : f.paid_on || null
    if (id) ({ error } = await sb.from('ledger').update(fromDrawer ? row : { ...row, channel: drawer ? null : f.channel, holder_id: needsWho(f.channel) ? f.holder : null, paid_on: paidOn }).eq('id', id))
    else {
      const res = await sb.from('ledger').insert({ ...row, description: r.note, source: 'receipt', receipt_id: r.id, channel: drawer ? null : f.channel,
        holder_id: needsWho(f.channel) ? f.holder : null, paid_on: paidOn }).select('id').single()
      error = res.error; id = (res.data as { id: string } | null)?.id ?? null
    }
    if (!error && id && drawer) { const de = await toDrawer(id, paidOn, force || !linked || drawerEx); if (de) { setDrawerEx(de.message.includes('drawer_exists')); if (!linked) setLinked({ id, cash_movement_id: null }); return fail(editErr(de.message, t)) } }
    if (!error && id && picked) await sb.from('ledger').update({ receipt_id: r.id }).eq('id', id)
    if (!error && id) error = await saveLedgerLines(id, lines, linked?.cash_movement_id, r.id)
    if (!error && r.supplier_id) await sb.from('suppliers').update({ invoice_to_hp: f.inv_hp }).eq('id', r.supplier_id)
    if (!error && ai && id) { await sb.from('ledger').update({ evidence_url: r.drive_url ?? null }).eq('id', id); await learn() }
    // ลงรายจ่ายไปแล้วแต่ขั้นหลังล้ม: จำรายการไว้ กดซ้ำจะแก้รายการเดิม ไม่ลงซ้ำ
    if (error) { if (id && !linked) setLinked({ id, cash_movement_id: null }); return fail(error.message) }
    const e2 = await closeReceipt({ status: 'posted', ocr: ai ? { ...ai, posted: { vendor: f.vendor, amount } } : { vendor: f.vendor, amount, vat: f.vat ? Number(f.vat) : null } })
    if (e2) { if (id && !linked) setLinked({ id, cash_movement_id: null }); return fail(e2) }
    setBusy(false); onDone()
  }
  const reject = async () => { setBusy(true); const e2 = await closeReceipt({ status: 'rejected' }); if (e2) return fail(e2); setBusy(false); onDone() }

  return (
    <div className="flex flex-col gap-2.5 border-t border-line pt-3">
      <span className="text-xs text-muted">{fmtDateTime(r.created_at)}{r.note ? ` · ${r.note}` : ''}</span>
      {ai && (
        <div className="flex flex-col gap-1 rounded-xl bg-sand px-3 py-2 text-xs text-ink2">
          <b>{t(ai.type === 'slip' ? 'acct.ai_slip' : ai.type === 'other' ? 'acct.ai_other' : 'acct.ai_receipt')}{r.drive_url && <> · <a href={r.drive_url} target="_blank" rel="noreferrer" className="underline">{t('acct.ai_open')}</a></>}</b>
          {ai.slip && <span>{[ai.slip.from_name, ai.slip.to_name].filter(Boolean).join(' → ')}{ai.slip.memo ? ` · ${t('acct.ai_memo')}: ${ai.slip.memo}` : ''}{ai.slip.ref ? ` · #${ai.slip.ref}` : ''}</span>}
          {(ai.warnings ?? []).map((w, i) => <span key={i} className="font-semibold text-amberink">⚠ {w}</span>)}
        </div>
      )}
      {ai?.match && (
        <label className="flex min-h-11 items-start gap-2 rounded-xl border-[1.5px] border-tealink/40 bg-tealbg px-3 py-2 text-sm text-tealink">
          <input type="checkbox" className="mt-0.5 h-5 w-5" checked={useMatch} onChange={(e) => setUseMatch(e.target.checked)} />
          <span>{t(ai.type === 'slip' ? 'acct.ai_match_slip' : 'acct.ai_match_rcpt', { v: ai.match.vendor ?? '–', d: fmtDate(ai.match.entry_date), a: fmtMoney(ai.match.amount) })}</span>
        </label>
      )}
      {ai && ai.type !== 'receipt' && !(ai.match && useMatch) && opens.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-xl border-[1.5px] border-line bg-paper p-3">
          <b className="text-sm">{t('acct.pay_for_q')}</b>
          <span className="text-xs text-muted">{t('acct.pay_for_hint')}</span>
          {opens.slice(0, 12).map((x) => (
            <label key={x.id} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5 accent-amberink" checked={ticks.has(x.id)} onChange={() => toggle(x.id)} />
              <span className="flex-1">{fmtDate(x.entry_date)} · {x.vendor ?? '–'}{x.description ? ` · ${x.description}` : ''}{x.kind === 'owed' ? ` · ${t('acct.pay_owed')}` : ''}</span>
              <b>{fmtMoney(x.amount)}</b>
            </label>
          ))}
          {ticks.size > 0 && <span className={`text-xs font-semibold ${Math.abs((Number(f.amount) || 0) - tickSum) <= 1 ? 'text-ok' : 'text-amberink'}`}>
            {t('acct.pay_sum', { a: fmtMoney(tickSum), s: fmtMoney(Number(f.amount) || 0) })}{(Number(f.amount) || 0) - tickSum > 1 ? ` · ${t('acct.pay_rest', { r: fmtMoney((Number(f.amount) || 0) - tickSum) })}` : ''}</span>}
        </div>
      )}
      {ai && ai.type !== 'receipt' && (
        <div className="flex flex-col gap-1.5 rounded-xl bg-field p-3">
          {ai.ask && <span className="text-xs font-semibold text-amberink">❓ {t('acct.ask_saved')}: {ai.ask}</span>}
          <Field label={t('acct.ask_q')}><input className={inputCls} value={ask} placeholder={t('acct.ask_ph')} onChange={(e) => setAsk(e.target.value)} /></Field>
          <Button small disabled={busy} onClick={keepAsk}>{t('acct.ask_keep')}</Button>
        </div>
      )}
      {url ? <a href={r.photo_path ? url : r.drive_url ?? url} target="_blank" rel="noreferrer"><img src={url} alt={t('acct.receipt_photo')} className="max-h-72 w-full rounded-lg object-contain bg-paper" /></a> : <div className="h-40 rounded-lg bg-paper" />}
      {extraUrls.map((u, i) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={t('acct.receipt_photo_n', { n: i + 2 })} className="max-h-72 w-full rounded-lg object-contain bg-paper" /></a>)}
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t('acct.vendor')}><input className={inputCls} value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
        <Field label={t('acct.doc_no')}><input className={inputCls} value={f.doc_no} onChange={(e) => setF({ ...f, doc_no: e.target.value })} /></Field>
        <Field label={t('common.date')}><input type="date" className={inputCls} value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></Field>
        <Field label="VAT"><input className={inputCls} inputMode="decimal" value={f.vat} onChange={(e) => setF({ ...f, vat: e.target.value })} /></Field>
      </div>
      <LineEditor lines={lines} onChange={setLines} />
      <Field label={t('acct.total')} hint={lines.length ? t('acct.total_hint') : undefined}>
        <input className={inputCls} inputMode="decimal" value={f.amount} placeholder={lines.length ? String(linesTotal(lines)) : ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
      </Field>
      <Field label={t('acct.category')}>
        <select className={inputCls} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          {CATS.map((c) => <option key={c} value={c}>{t(`acct.c_${c}`)}</option>)}
        </select>
      </Field>
      {cands.length > 0 && r.kind !== 'goods' && (linked === null || picked) && (
        <Field label={t('acct.dup_q')}>
          <select className={inputCls} value={picked} onChange={(e) => { setPicked(e.target.value); linkTo(e.target.value) }}>
            <option value="">{t('acct.dup_no')}</option>
            {cands.map((c) => <option key={c.id} value={c.id}>{fmtDate(c.entry_date)} · {c.description || t(`acct.c_${c.category ?? 'other'}`)} · {fmtMoney(c.amount)}</option>)}
          </select>
        </Field>
      )}
      {r.kind === 'goods' && <span className="rounded-xl border-[1.5px] border-line bg-paper px-3 py-2 text-xs font-semibold text-tealink">✓ {t('acct.goods_by_staff')}</span>}
      {linked !== undefined && linked?.source !== 'cash_drawer' && <PaidBy drawer={!ai || ai.type === 'receipt'} channel={f.channel} holder={f.holder} owners={owners} onChange={(c, h) => setF({ ...f, channel: c, holder: h })} />}
      {linked !== undefined && linked?.source !== 'cash_drawer' && f.channel !== 'partner' && <PaidOn value={f.paid_on} onChange={(v) => setF({ ...f, paid_on: v })} />}
      {linked?.source === 'cash_drawer' && <span className="w-fit rounded-xl bg-tealbg px-3 py-1.5 text-xs font-bold text-tealink">{t('acct.from_drawer')}</span>}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-amberink" checked={f.inv_hp} onChange={(e) => setF({ ...f, inv_hp: e.target.checked })} />{t('acct.inv_hp')}
      </label>
      <span className="-mt-2 text-xs text-muted">{t('acct.inv_hp_hint')}</span>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-amberink" checked={f.has_tax_invoice} onChange={(e) => setF({ ...f, has_tax_invoice: e.target.checked })} />{t('acct.tax_invoice')}
      </label>
      <DupGuard list={dup} busy={busy} onCancel={() => setDup([])} onConfirm={() => post(true)} />
      <Msg msg={msg} />
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={busy} onClick={reject}>{t('acct.reject')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => post()}>{t('acct.post')}</Button>
      </div>
    </div>
  )
}

/** ข้อความผิดพลาดจากฟังก์ชัน ledger_edit / ledger_cancel / ledger_restore */
const EDIT_ERR = ['changed', 'drawer_locked', 'reason_required', 'holder_required', 'not_owner', 'drawer_exists']
const editErr = (m: string | undefined, t: (k: string) => string) => { const k = EDIT_ERR.find((x) => m?.includes(x)); return k ? t(`ledit.e_${k}`) : t('common.save_failed') }

interface EditForm { entry_date: string; amount: string; category: string; vendor: string; doc_no: string; description: string; channel: string; holder: string; paid_on: string; inv_hp: boolean; lines: Line[]; reason: string }

function EntryDetail({ e, lines, owners, ready, hist, reported, onSaved }: { e: Entry; lines: LineRow[]; owners: Member[]; ready: boolean; hist: Hist[]; reported: string | null; onSaved: () => void }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string | null>(null)
  const [f, setF] = useState<EditForm | null>(null)
  const [cancelWhy, setCancelWhy] = useState<string | null>(null)
  const [exists, setExists] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!e.receipt_id) return
    sb.from('receipts').select('photo_path, drive_url').eq('id', e.receipt_id).maybeSingle().then(async ({ data }) => {
      const r = data as { photo_path: string | null; drive_url: string | null } | null
      setUrl(r?.drive_url ?? (r?.photo_path ? await photoUrl(r.photo_path) : null))
    })
  }, [e.receipt_id])
  const total = lines.reduce((n, l) => n + Number(l.amount), 0)
  const expense = e.direction === 'expense', drawer = !!e.cash_movement_id
  const startLines = () => (lines.length ? fromRows(lines) : [emptyLine()])
  const start = () => { setErr(null); setCancelWhy(null); setF({ entry_date: e.entry_date, amount: String(e.amount), category: e.category ?? 'other', vendor: e.vendor ?? '', doc_no: e.doc_no ?? '', description: e.description ?? '',
    channel: e.channel ?? '', holder: e.holder_id ?? '', paid_on: e.paid_on ?? '', inv_hp: !!e.invoice_to_hp, lines: startLines(), reason: '' }) }
  const checked = async () => { setBusy(true); await sb.from('ledger').update({ needs_check: null }).eq('id', e.id); setBusy(false); onSaved() }
  const amountChanged = !!f && Math.abs(Number(f.amount) - e.amount) > 0.001
  const isReported = (d: string) => !!reported && d.slice(0, 7) <= reported

  const save = async () => {
    if (!f) return
    setBusy(true); setErr(null)
    let error: { message: string } | null = null
    const goDrawer = ready && expense && f.channel === 'cash' && e.channel !== 'cash'
    if (ready) {
      // ส่งเฉพาะช่องที่เปลี่ยน
      const next: Record<string, unknown> = { entry_date: f.entry_date, amount: Number(f.amount), category: f.category, vendor: f.vendor.trim() || null, doc_no: f.doc_no.trim() || null, description: f.description.trim() || null,
        channel: f.channel || null, holder_id: needsWho(f.channel) ? f.holder || null : null, paid_on: f.channel === 'partner' ? null : f.paid_on || null, invoice_to_hp: expense && f.inv_hp }
      const cur: Record<string, unknown> = { ...e, category: e.category ?? 'other', invoice_to_hp: !!e.invoice_to_hp }
      const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== (cur[k] ?? null) && !(goDrawer && ['channel', 'holder_id', 'paid_on'].includes(k))))
      const linesChanged = JSON.stringify(f.lines) !== JSON.stringify(startLines())
      if (Object.keys(patch).length || linesChanged) ({ error } = await sb.rpc('ledger_edit', { p_id: e.id, p_patch: patch, p_reason: f.reason.trim() || null, p_seen: e.updated_at ?? null }))
      if (!error && linesChanged) error = await saveLedgerLines(e.id, f.lines, e.cash_movement_id, e.receipt_id)
      // บันทึกช่องอื่นไปแล้ว แต่ผูกลิ้นชักไม่ผ่าน → โหลดค่าใหม่ ให้เลือกอีกครั้งได้
      if (!error && goDrawer) error = await toDrawer(e.id, f.paid_on || f.entry_date, exists)
    } else {
      ({ error } = await sb.from('ledger').update({ vendor: f.vendor || null, doc_no: f.doc_no || null, invoice_to_hp: expense && f.inv_hp, ...(expense && e.entity ? { entity: f.inv_hp ? 'hp' : 'iew' } : {}) }).eq('id', e.id))
      if (!error) error = await saveLedgerLines(e.id, f.lines, e.cash_movement_id, e.receipt_id)
    }
    setBusy(false)
    if (error) { setExists(error.message.includes('drawer_exists')); setErr(editErr(error.message, t)); if (goDrawer) onSaved(); return }
    setF(null); setExists(false); onSaved()
  }
  const cancel = async () => {
    setBusy(true); setErr(null)
    const { error } = await sb.rpc('ledger_cancel', { p_id: e.id, p_reason: cancelWhy })
    setBusy(false)
    if (error) { setErr(editErr(error.message, t)); return }
    setCancelWhy(null); onSaved()
  }

  if (f) {
    const base = expense ? ['transfer', 'cash', 'owner_cash', 'partner'] : ['transfer', 'cash']
    const chans = (e.channel && !base.includes(e.channel) ? [e.channel, ...base] : base) as string[]
    const amt = Number(f.amount)
    const ok = !ready || (!!amt && !!f.entry_date && !(needsWho(f.channel) && !f.holder) && !(amountChanged && !f.reason.trim()))
    return (
      <div className="flex flex-col gap-3 rounded-xl bg-paper p-3">
        {ready && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('common.amount')}><input className={inputCls} inputMode="decimal" value={f.amount} onChange={(x) => setF({ ...f, amount: x.target.value })} /></Field>
              <Field label={t('common.date')}><input type="date" className={inputCls} disabled={drawer} value={f.entry_date} onChange={(x) => setF({ ...f, entry_date: x.target.value })} /></Field>
            </div>
            {drawer && <span className="rounded-xl bg-tealbg px-3 py-2 text-xs text-tealink">{t('ledit.drawer_note')}</span>}
            {e.source === 'keg' && amountChanged && <span className="rounded-xl bg-tealbg px-3 py-2 text-xs text-tealink">{t('ledit.keg_note')}</span>}
            <Field label={t('acct.category')}>
              <select className={inputCls} value={f.category} onChange={(x) => setF({ ...f, category: x.target.value })}>
                {[...new Set([f.category, ...CATS])].map((c) => <option key={c} value={c}>{t(`acct.c_${c}`, { defaultValue: c })}</option>)}
              </select>
            </Field>
            {!drawer && (
              <>
                <span className="-mb-1.5 text-[13px] font-semibold text-ink">{t(expense ? 'acct.channel' : 'acct.received_by')}</span>
                <Seg label={t(expense ? 'acct.channel' : 'acct.received_by')} value={f.channel} onChange={(v) => setF({ ...f, channel: v, paid_on: v !== 'partner' && !f.paid_on && !e.channel ? ymd() : f.paid_on })}
                  options={chans.map((c) => ({ value: c, label: t(!expense && (c === 'cash' || c === 'transfer') ? `acct.ch_in_${c}` : expense && c === 'cash' ? 'acct.ch_drawer' : `acct.ch_${c}`) }))} />
                {needsWho(f.channel) && (
                  <Field label={t(f.channel === 'partner' ? 'acct.partner_who' : 'acct.holder')}>
                    <select className={inputCls} value={f.holder} onChange={(x) => setF({ ...f, holder: x.target.value })}>
                      <option value="">{t('common.choose')}</option>
                      {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
                    </select>
                  </Field>
                )}
                {expense && f.channel && f.channel !== 'partner' && <PaidOn value={f.paid_on} onChange={(v) => setF({ ...f, paid_on: v })} />}
                {e.reimbursed_at && (amountChanged || f.channel !== 'partner') && <span className="rounded-xl bg-amberbg px-3 py-2 text-xs text-amberink">{t('ledit.repaid_note')}</span>}
              </>
            )}
          </>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label={expense ? t('acct.vendor') : t('acct.payer')}><input className={inputCls} value={f.vendor} onChange={(x) => setF({ ...f, vendor: x.target.value })} /></Field>
          <Field label={t('acct.doc_no')}><input className={inputCls} value={f.doc_no} onChange={(x) => setF({ ...f, doc_no: x.target.value })} /></Field>
        </div>
        {ready && <Field label={t('common.note')}><input className={inputCls} value={f.description} onChange={(x) => setF({ ...f, description: x.target.value })} /></Field>}
        {expense && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5 accent-amberink" checked={f.inv_hp} onChange={(x) => setF({ ...f, inv_hp: x.target.checked })} />{t('acct.inv_hp')}
          </label>
        )}
        <LineEditor lines={f.lines} onChange={(ls) => setF({ ...f, lines: ls })} />
        {linesTotal(f.lines) > 0 && Math.abs(linesTotal(f.lines) - amt) > 0.5 && <span className="text-xs text-warn">{t('lines.mismatch', { a: fmtMoney(linesTotal(f.lines)), b: fmtMoney(amt) })}</span>}
        {ready && (isReported(e.entry_date) || isReported(f.entry_date)) && <span className="rounded-xl bg-amberbg px-3 py-2 text-xs text-amberink">{t('ledit.reported_note')}</span>}
        {ready && <Field label={t(amountChanged ? 'ledit.reason_must' : 'ledit.reason')}><input className={inputCls} value={f.reason} placeholder={t('ledit.reason_ph')} onChange={(x) => setF({ ...f, reason: x.target.value })} /></Field>}
        {err && <Msg msg={{ ok: false, text: err }} />}
        <div className="grid grid-cols-2 gap-2"><Button onClick={() => setF(null)}>{t('common.back')}</Button><Button variant="primary" disabled={busy || !ok} onClick={save}>{t(exists ? 'ledit.drawer_force' : 'common.save')}</Button></div>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-paper p-2 text-sm">
      {e.description && <span className="text-muted">{e.description}</span>}
      {e.needs_check && <span className="text-xs font-semibold text-warn">{t('acct.needs_check')}: {e.needs_check}</span>}
      {lines.map((l, i) => (
        <div key={l.id ?? i} className="flex justify-between gap-2">
          <span className="min-w-0">{l.description}<span className="text-xs text-muted"> · {Number(l.qty)} {l.unit ?? ''} × {fmtMoney(Number(l.unit_price))}</span></span>
          <span className="shrink-0">{fmtMoney(Number(l.amount))}</span>
        </div>
      ))}
      {lines.length > 0 && Math.abs(total - e.amount) > 0.5 && <span className="text-xs text-warn">{t('lines.mismatch', { a: fmtMoney(total), b: fmtMoney(e.amount) })}</span>}
      {lines.length === 0 && <span className="text-xs text-muted">{t('lines.none')}</span>}
      <HistList hist={hist} owners={owners} />
      {cancelWhy === null ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {(url || e.evidence_url) && <a href={url ?? e.evidence_url ?? ''} target="_blank" rel="noreferrer" className="flex min-h-11 items-center rounded-xl border-[1.5px] border-edge bg-white px-3 text-sm font-semibold">{t(url ? 'acct.receipt_photo' : 'acct.evidence')}</a>}
          {e.needs_check && <Button small disabled={busy} onClick={checked}>{t('acct.mark_checked')}</Button>}
          {e.source !== 'pos' && <Button small variant="primary" onClick={start}>{t(ready ? 'ledit.edit' : 'lines.edit')}</Button>}
          {ready && e.source !== 'pos' && <Button small variant="danger" onClick={() => { setErr(null); setCancelWhy('') }}>{t('ledit.cancel')}</Button>}
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-xl bg-badbg p-3">
          <b className="text-bad">{t('ledit.cancel_title', { a: fmtMoney(e.amount) })}</b>
          <span className="text-xs text-ink2">{t('ledit.cancel_note')}{drawer ? ` ${t('ledit.cancel_drawer')}` : ''}{isReported(e.entry_date) ? ` ${t('ledit.reported_note')}` : ''}</span>
          <Field label={t('ledit.reason_must')}><input className={inputCls} value={cancelWhy} placeholder={t('ledit.reason_ph')} onChange={(x) => setCancelWhy(x.target.value)} /></Field>
          {err && <Msg msg={{ ok: false, text: err }} />}
          <div className="grid grid-cols-2 gap-2"><Button onClick={() => setCancelWhy(null)}>{t('common.back')}</Button><Button variant="solidDanger" disabled={busy || !cancelWhy.trim()} onClick={cancel}>{t('ledit.cancel_ok')}</Button></div>
        </div>
      )}
    </div>
  )
}

/** ประวัติการแก้ของรายการนี้: ใคร เมื่อไร ช่องไหน จากอะไรเป็นอะไร */
function HistList({ hist, owners }: { hist: Hist[]; owners: Member[] }) {
  const { t } = useTranslation()
  if (!hist.length) return null
  const who = (id: string | null | undefined) => owners.find((o) => o.id === id)?.display_name ?? '–'
  const show = (k: string, v: unknown): string => {
    if (v == null || v === '') return '–'
    if (k === 'amount') return fmtMoney(Number(v))
    if (k === 'entry_date' || k === 'paid_on') return fmtDate(String(v))
    if (k === 'category') return t(`acct.c_${v}`, { defaultValue: String(v) })
    if (k === 'channel') return t(`acct.ch_${v}`)
    if (k === 'holder_id') return who(String(v))
    if (k === 'invoice_to_hp') return t(v ? 'acct.ent_hp' : 'acct.ent_iew')
    return String(v)
  }
  const label: Record<string, string> = { amount: t('common.amount'), entry_date: t('common.date'), paid_on: t('acct.paid_on'), category: t('acct.category'), channel: t('acct.channel'), holder_id: t('acct.holder'),
    invoice_to_hp: t('ledit.f_entity'), vendor: t('acct.vendor'), doc_no: t('acct.doc_no'), description: t('common.note') }
  return (
    <details className="rounded-xl bg-white px-3 py-1">
      <summary className="flex min-h-11 cursor-pointer items-center text-xs font-semibold text-ink2">{t('ledit.history', { n: hist.length })}</summary>
      {hist.map((h) => {
        const b = (h.before ?? {}) as unknown as Record<string, unknown>, a = (h.after ?? {}) as unknown as Record<string, unknown>
        const diffs = h.action === 'edit' ? Object.keys(label).filter((k) => (b[k] ?? null) !== (a[k] ?? null)) : []
        return (
          <div key={h.id} className="flex flex-col border-t border-line py-2 text-xs">
            <span className="text-muted">{fmtDateTime(h.created_at)} · {who(h.by_id)}{h.action !== 'edit' ? ` · ${t(`ledit.a_${h.action}`)}` : ''}</span>
            {diffs.map((k) => <span key={k}>{label[k]}: {show(k, b[k])} → <b>{show(k, a[k])}</b></span>)}
            {h.action === 'edit' && !diffs.length && <span>{t('ledit.lines_only')}</span>}
            {h.reason && <span className="text-ink2">{t('ledit.why', { r: h.reason })}</span>}
          </div>
        )
      })}
    </details>
  )
}

/** รายการที่ยกเลิกของเดือนนี้ → กู้คืนได้ */
function CancelledCard({ list, owners, onDone }: { list: Hist[]; owners: Member[]; onDone: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  if (!list.length) return null
  const restore = async (h: Hist) => {
    setBusy(true)
    const { error } = await sb.rpc('ledger_restore', { p_history: h.id })
    setBusy(false)
    setMsg(error ? { ok: false, text: editErr(error.message, t) } : null)
    if (!error) onDone()
  }
  return (
    <details className="rounded-[18px] bg-white px-4 py-3 shadow-[0_1px_0_var(--color-line)]">
      <summary className="flex min-h-11 cursor-pointer items-center text-[15px] font-semibold">{t('ledit.cancelled', { n: list.length })}</summary>
      <Msg msg={msg} />
      {list.map((h) => (
        <div key={h.id} className="flex items-center justify-between gap-2 border-t border-line py-2">
          <span className="flex min-w-0 flex-col">
            <span className="text-sm line-through">{h.before?.vendor || h.before?.description || t(`acct.c_${h.before?.category ?? 'other'}`)} · {fmtMoney(Number(h.before?.amount))}</span>
            <span className="text-xs text-muted">{fmtDate(h.before!.entry_date)} · {t('ledit.cancelled_by', { w: owners.find((o) => o.id === h.by_id)?.display_name ?? '–', r: h.reason ?? '' })}</span>
          </span>
          <Button small disabled={busy} onClick={() => restore(h)}>{t('ledit.restore')}</Button>
        </div>
      ))}
    </details>
  )
}

/** ไฟล์ Excel ส่งสำนักบัญชี: สรุป · สมุดรายวันรายจ่าย · รายละเอียดสินค้า · สมุดรายวันรายรับ · เงินสดเจ้าของ */
/** ดึงทีละ 1,000 แถว (Supabase จำกัดต่อครั้ง) */
async function pagedRows<T>(q: (a: number, b: number) => PromiseLike<{ data: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; ; i += 1000) {
    const { data } = await q(i, i + 999)
    const rows = (data as T[] | null) ?? []
    out.push(...rows)
    if (rows.length < 1000) break
  }
  return out
}
const inChunks = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / 100) }, (_, i) => xs.slice(i * 100, i * 100 + 100))

/** ไฟล์ส่งสำนักบัญชี: ช่วงเดือน from–to (to ไม่รวม) · รายจ่าย/รายรับจากรายการบัญชี + ยอดขาย POS รายวัน */
type ExpEnt = 'all' | 'hp' | 'iew'
const HP_NAME = 'ห้างหุ้นส่วนสามัญ แทป แอนด์ เทล', HP_TAX = '0992004518750'
/** หมวดที่นับเป็น "ซื้อสินค้า" ในรายงานเงินสดรับ-จ่าย (ของที่นำมาขาย/ทำอาหาร) */
const GOODS_CATS = new Set(['food', 'beer'])
async function exportForAccountant(from: string, to: string, label: string, ent: ExpEnt, owners: Member[], t: (k: string, o?: Record<string, unknown>) => string) {
  const [led, pendingR, pos] = await Promise.all([
    pagedRows<Entry>((a, b) => sb.from('ledger').select('*').gte('entry_date', from).lt('entry_date', to).order('entry_date').order('created_at').range(a, b)),
    pagedRows<{ id: string }>((a, b) => sb.from('receipts').select('id').eq('status', 'pending').range(a, b)),
    loadPosMonth(from, to),
  ])
  const pendingIds = new Set(pendingR.map((r) => r.id))
  // ในนามใคร: ระบุตรงตัว > รายจ่าย = ใบเสร็จในนามห้าง > รายรับ = กฎช่องทาง/วันที่ (เหมือน Sheet บัญชี)
  const entOf = (e: Entry): 'hp' | 'iew' => e.entity ?? (e.direction === 'expense' ? (e.invoice_to_hp ? 'hp' : 'iew') : entityFor(pos.rules, e.channel ?? 'other', e.entry_date))
  // ยอดขาย POS มาจากตาราง POS แยก จึงไม่เอารายการบัญชีที่มาจาก POS ซ้ำ · รายการจากใบเสร็จที่เจ้าของยังไม่ตรวจ ไม่ส่ง
  const entries = led.map((e) => ({ ...e, amount: Number(e.amount) }))
    .filter((e) => e.source !== 'pos' && !(e.receipt_id && pendingIds.has(e.receipt_id)))
    .filter((e) => ent === 'all' || entOf(e) === ent)
  const ids = entries.map((x) => x.id), mids = entries.map((x) => x.cash_movement_id).filter(Boolean) as string[], rids = entries.map((x) => x.receipt_id).filter(Boolean) as string[]
  const res = await Promise.all([
    ...inChunks(ids).map((c) => sb.from('ledger_lines').select('*').in('ledger_id', c)),
    ...inChunks(mids).map((c) => sb.from('ledger_lines').select('*').in('cash_movement_id', c)),
    ...inChunks(rids).map((c) => sb.from('ledger_lines').select('*').in('receipt_id', c)),
  ])
  const lines = [...new Map(res.flatMap((r) => (r.data as LineRow[]) ?? []).map((l) => [l.id, l])).values()]
  const links = new Map<string, string>()
  for (const c of inChunks(rids)) {
    const { data } = await sb.from('receipts').select('id, drive_url').in('id', c)
    for (const r of (data as { id: string; drive_url: string | null }[]) ?? []) if (r.drive_url) links.set(r.id, r.drive_url)
  }
  const r2 = (n: number) => Math.round(n * 100) / 100
  const cat = (c: string | null) => t(`acct.c_${c ?? 'other'}`)
  const ch = (e: Entry) => (e.channel ? t(`acct.ch_${e.channel}`) + (needsWho(e.channel) ? ` (${owners.find((o) => o.id === e.holder_id)?.display_name ?? ''})` : '') : '')
  const entName = (e: Entry) => t(`acct.ent_${entOf(e)}`)
  const linesOf = (e: Entry) => { const own = lines.filter((l) => l.ledger_id === e.id); return own.length ? own : lines.filter((l) => (e.cash_movement_id && l.cash_movement_id === e.cash_movement_id) || (e.receipt_id && l.receipt_id === e.receipt_id)) }
  const exp = entries.filter((e) => e.direction === 'expense'), inc = entries.filter((e) => e.direction === 'income')
  // ยอดขาย POS ต่อวัน · เลือกห้าง/อิ้ว = เฉพาะช่องทางที่เข้าบัญชีนั้นตามกฎ (บิลจ่ายผสมที่ยังไม่แบ่ง ไม่นับ)
  const keep = (ch: string, d: string) => ent === 'all' || entityFor(pos.rules, ch, d) === ent
  const days = [...pos.days].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    const transfer = keep('transfer', d.date) ? d.transfer : 0, cash = keep('cash', d.date) ? d.cash : 0, card = keep('card', d.date) ? d.card : 0
    const other = keep('other', d.date) ? d.other : 0, mixed = ent === 'all' ? d.mixed : 0
    return { ...d, transfer, cash, card, other, mixed, received: transfer + cash + card + other + mixed }
  }).filter((d) => d.received !== 0)
  const unsplit = ent === 'all' ? 0 : r2(pos.days.reduce((n, d) => n + d.mixed, 0))
  const sum = (xs: Entry[]) => r2(xs.reduce((n, e) => n + e.amount, 0))
  const posSum = (k: 'received' | 'transfer' | 'cash' | 'card' | 'mixed' | 'other' | 'bills') => r2(days.reduce((n, d) => n + Number(d[k]), 0))
  const byCat = (xs: Entry[]) => Object.entries(xs.reduce<Record<string, number>>((a, e) => { a[cat(e.category)] = r2((a[cat(e.category)] ?? 0) + e.amount); return a }, {}))
  const H = (k: string, o?: Record<string, unknown>) => t(`xl.${k}`, o)
  const totalInc = r2(posSum('received') + sum(inc))

  // สรุปรายเดือน (เมื่อดึงหลายเดือน)
  const months = new Map<string, { pos: number; inc: number; exp: number }>()
  const mo = (d: string) => { const k = d.slice(0, 7); let x = months.get(k); if (!x) months.set(k, x = { pos: 0, inc: 0, exp: 0 }); return x }
  for (const d of days) mo(d.date).pos += Number(d.received)
  for (const e of inc) mo(e.entry_date).inc += e.amount
  for (const e of exp) mo(e.entry_date).exp += e.amount
  const monthRows = [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => [k, r2(v.pos), r2(v.inc), r2(v.pos + v.inc), r2(v.exp), r2(v.pos + v.inc - v.exp)])

  const who = ent === 'hp' ? `${HP_NAME} (${H('tax_id')} ${HP_TAX})` : ent === 'iew' ? t('acct.ent_iew') : H('all_entities')
  const summary: unknown[][] = [[`${H('title_range')} ${label}`], [`${H('entity')}: ${who}`], ...(unsplit ? [[H('unsplit_note', { n: unsplit })]] : []), [],
    [H('income_by_cat'), ''],
    [H('pos_sales'), posSum('received')], [`  ${H('pos_transfer')}`, posSum('transfer')], [`  ${H('pos_cash')}`, posSum('cash')], [`  ${H('pos_card')}`, posSum('card')],
    ...(posSum('mixed') ? [[`  ${H('pos_mixed')}`, posSum('mixed')]] : []), ...(posSum('other') ? [[`  ${H('pos_other')}`, posSum('other')]] : []),
    ...byCat(inc).map(([c, v]) => [c, v]), [H('total_income'), totalInc], [],
    [H('expense_by_cat'), ''], ...byCat(exp).map(([c, v]) => [c, v]), [H('total_expense'), sum(exp)], [],
    [H('net'), r2(totalInc - sum(exp))]]
  if (monthRows.length > 1) summary.push([], [H('by_month')], [H('month'), H('pos_sales'), H('other_income'), H('total_income'), H('total_expense'), H('net')], ...monthRows)

  const expJ = [[H('no'), H('date'), H('doc_no'), H('vendor'), H('desc'), H('category'), H('paid_by'), H('entity'), H('amount'), 'VAT', H('tax_inv'), H('n_items'), H('receipt')],
    ...exp.map((e, i) => [i + 1, e.entry_date, e.doc_no ?? '', e.vendor ?? '', e.description ?? '', cat(e.category), ch(e), entName(e), e.amount, e.vat ?? '', e.has_tax_invoice ? '✓' : '', linesOf(e).length || '', (e.receipt_id && links.get(e.receipt_id)) || e.evidence_url || '']),
    ['', '', '', '', '', '', '', H('total'), sum(exp)]]
  const det = [[H('date'), H('doc_no'), H('vendor'), H('item'), H('qty'), H('unit'), H('unit_price'), H('amount'), H('category')],
    ...exp.flatMap((e) => linesOf(e).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).map((l) => [e.entry_date, e.doc_no ?? '', e.vendor ?? '', l.description, Number(l.qty), l.unit ?? '', Number(l.unit_price), Number(l.amount), cat(e.category)]))]
  // สมุดรายวันรายรับ: ยอดขาย POS วันละแถว + รายรับอื่นจากรายการบัญชี เรียงตามวันที่
  const incRows = [
    ...days.map((d) => ({ date: d.date, row: (n: number) => [n, d.date, '', H('pos_payer'), H('pos_desc', { n: d.bills, tr: r2(d.transfer), c: r2(d.cash), cd: r2(d.card) }), H('pos_sales'), '', r2(d.received), 'POS'] })),
    ...inc.map((e) => ({ date: e.entry_date, row: (n: number) => [n, e.entry_date, e.doc_no ?? '', e.vendor ?? '', e.description ?? '', cat(e.category), ch(e), e.amount, t(`acct.s_${e.source}`)] })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const incJ = [[H('no'), H('date'), H('doc_no'), H('payer'), H('desc'), H('category'), H('received_by'), H('amount'), H('source')],
    ...incRows.map((x, i) => x.row(i + 1)), ['', '', '', '', '', '', H('total'), totalInc]]
  const posJ = [[H('date'), H('bills'), H('pos_sales'), H('pos_transfer'), H('pos_cash'), H('pos_card'), H('pos_mixed'), H('pos_other'), t('acct.ent_hp'), t('acct.ent_iew')],
    ...days.map((d) => [d.date, d.bills, r2(d.received), r2(d.transfer), r2(d.cash), r2(d.card), r2(d.mixed), r2(d.other), r2(d.hp), r2(d.iew)]),
    [H('total'), posSum('bills'), posSum('received'), posSum('transfer'), posSum('cash'), posSum('card'), posSum('mixed'), posSum('other'), r2(days.reduce((n, d) => n + d.hp, 0)), r2(days.reduce((n, d) => n + d.iew, 0))]]
  // รายงานเงินสดรับ-จ่าย ตามแบบกรมสรรพากร: วัน/เดือน/ปี · รายการ · รายรับ · รายจ่าย (ซื้อสินค้า / ค่าใช้จ่ายอื่น) · หมายเหตุ · สรุปทุกสิ้นเดือน
  type CashRow = { d: string; item: string; inc: number; goods: number; other: number; note: string }
  const cashRows: CashRow[] = [
    ...days.map((d) => ({ d: d.date, item: H('pos_daily_item'), inc: r2(d.received), goods: 0, other: 0, note: H('pos_desc', { n: d.bills, tr: r2(d.transfer), c: r2(d.cash), cd: r2(d.card) }) })),
    ...inc.map((e) => ({ d: e.entry_date, item: [cat(e.category), e.vendor, e.description].filter(Boolean).join(' · '), inc: e.amount, goods: 0, other: 0, note: e.doc_no ?? '' })),
    ...exp.map((e) => { const g = GOODS_CATS.has(e.category ?? ''); return { d: e.entry_date, item: [cat(e.category), e.vendor, e.description].filter(Boolean).join(' · '), inc: 0, goods: g ? e.amount : 0, other: g ? 0 : e.amount, note: [e.doc_no, ch(e)].filter(Boolean).join(' · ') } }),
  ].sort((a, b) => a.d.localeCompare(b.d) || b.inc - a.inc)
  const cashJ: unknown[][] = [[H('cash_title')], [`${H('owner_name')}: ${ent === 'hp' ? HP_NAME : ent === 'iew' ? t('acct.ent_iew') : 'Tap&Tale'}`],
    [`${H('tax_id')}: ${ent === 'hp' ? HP_TAX : ''}`], [`${H('shop_name')}: Tap&Tale Craft Beer Bar`], [],
    [H('date'), H('cash_item'), H('cash_in'), H('cash_goods'), H('cash_other'), H('note')]]
  let cur = '', mIn = 0, mG = 0, mO = 0
  const flush = () => { if (cur) cashJ.push(['', H('month_total', { m: cur }), r2(mIn), r2(mG), r2(mO), H('month_net', { n: r2(mIn - mG - mO) })]); mIn = mG = mO = 0 }
  for (const r of cashRows) {
    if (r.d.slice(0, 7) !== cur) { flush(); cur = r.d.slice(0, 7) }
    cashJ.push([r.d, r.item, r.inc || '', r.goods || '', r.other || '', r.note]); mIn += r.inc; mG += r.goods; mO += r.other
  }
  flush()
  const wb = XLSX.utils.book_new()
  const add = (name: string, aoa: unknown[][], widths: number[]) => { const ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = widths.map((w) => ({ wch: w })); XLSX.utils.book_append_sheet(wb, ws, name) }
  add(H('s_summary'), summary, [30, 14, 14, 14, 14, 14])
  add(H('s_expense'), expJ, [5, 11, 12, 22, 24, 14, 18, 12, 12, 9, 8, 8, 40])
  add(H('s_items'), det, [11, 12, 22, 30, 8, 8, 11, 12, 14])
  add(H('s_income'), incJ, [5, 11, 12, 20, 40, 14, 16, 12, 10])
  add(H('s_pos'), posJ, [11, 7, 13, 13, 13, 13, 13, 11, 13, 13])
  add(H('s_cash'), cashJ, [11, 44, 13, 13, 13, 40])
  XLSX.writeFile(wb, `TapTale-บัญชี-${ent === 'all' ? '' : ent === 'hp' ? 'ห้าง-' : 'อิ้ว-'}${label}.xlsx`)
}

/** เลือกช่วงไฟล์ส่งสำนักบัญชี: เดือนที่เลือก / ทั้งปี / กำหนดเอง */
function ExportPanel({ month, owners, onClose }: { month: string; owners: Member[]; onClose: () => void }) {
  const { t } = useTranslation()
  const year = month.slice(0, 4)
  const [mode, setMode] = useState<'month' | 'year' | 'range'>('month')
  const [ent, setEnt] = useState<ExpEnt>('all')
  const [rf, setRf] = useState(`${year}-01`)
  const [rt, setRt] = useState(month)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(false)
  const run = async () => {
    const a = mode === 'month' ? month : mode === 'year' ? `${year}-01` : (rf <= rt ? rf : rt)
    const b = mode === 'month' ? month : mode === 'year' ? `${year}-12` : (rf <= rt ? rt : rf)
    const label = mode === 'month' ? month : mode === 'year' ? year : a === b ? a : `${a}_${b}`
    setBusy(true); setErr(false)
    try {
      await exportForAccountant(monthRange(a).from, monthRange(b).to, label, ent, owners, t)
      if (a === b && a === prevMonth()) await sb.from('app_settings').upsert({ key: 'month_report', value: { last: a, at: new Date().toISOString() } }, { onConflict: 'key' })
      onClose()
    } catch { setErr(true) }
    setBusy(false)
  }
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-paper p-3">
      <span className="text-sm font-semibold">{t('acct.export_range')}</span>
      <Seg label={t('acct.export_range')} value={mode} onChange={(v) => setMode(v as 'month' | 'year' | 'range')} options={[
        { value: 'month', label: t('acct.exp_month', { m: month }) }, { value: 'year', label: t('acct.exp_year', { y: year }) }, { value: 'range', label: t('acct.exp_range') }]} />
      <Seg label={t('acct.exp_entity')} value={ent} onChange={(v) => setEnt(v as ExpEnt)} options={[
        { value: 'all', label: t('acct.exp_all') }, { value: 'hp', label: t('acct.ent_hp') }, { value: 'iew', label: t('acct.ent_iew') }]} />
      {ent !== 'all' && <span className="text-xs text-muted">{t(ent === 'hp' ? 'acct.exp_hp_hint' : 'acct.exp_iew_hint')}</span>}
      {mode === 'range' && (
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('acct.exp_from')}><input id="exp-from" type="month" className={inputCls} value={rf} onChange={(e) => setRf(e.target.value || rf)} /></Field>
          <Field label={t('acct.exp_to')}><input id="exp-to" type="month" className={inputCls} value={rt} onChange={(e) => setRt(e.target.value || rt)} /></Field>
        </div>
      )}
      <span className="text-xs text-muted">{t('acct.exp_hint')}</span>
      {err && <Msg msg={{ ok: false, text: t('common.save_failed') }} />}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={run}>{busy ? t('acct.exp_busy') : t('acct.exp_download')}</Button>
      </div>
    </div>
  )
}

interface CClose { id: string; work_date: string; cash_open: number | null; cash_close: number | null; closed_at: string }
interface CMove { id: string; direction: 'in' | 'out'; amount: number; reason: string; note: string | null; created_at: string; holder_id?: string | null }
interface OMove { id: string; holder_id: string; direction: 'in' | 'out'; amount: number; reason: string; note: string | null; move_date: string }

/** เงินสดที่เจ้าของแต่ละคนถืออยู่ = นำไปเก็บจากลิ้นชัก − คืนเข้าลิ้นชัก − จ่ายค่าของด้วยเงินนี้ − ฝากธนาคาร ± ปรับยอด */
/** เงินสดที่เจ้าของแต่ละคนถือ + เงินในลิ้นชักจากใบปิดกะล่าสุด */
function useCashNow() {
  const [d, setD] = useState<{ mv: CMove[]; paid: { holder_id: string; amount: number; entry_date: string; vendor: string | null }[]; om: OMove[]; drawer: { amount: number; at: string } | null } | null>(null)
  const load = useCallback(async () => {
    const [a, b, c, s] = await Promise.all([
      sb.from('cash_movements').select('id, direction, amount, reason, note, created_at, holder_id').not('holder_id', 'is', null),
      sb.from('ledger').select('holder_id, amount, entry_date, vendor').eq('channel', 'owner_cash').eq('direction', 'expense'),
      sb.from('owner_cash_moves').select('*').order('move_date'),
      sb.from('shift_closes').select('cash_close, closed_at').not('cash_close', 'is', null).order('closed_at', { ascending: false }).limit(1),
    ])
    const last = (s.data as { cash_close: number; closed_at: string }[] | null)?.[0]
    const drawer = last ? { amount: Number(last.cash_close), at: last.closed_at } : null
    if (c.error) { setD({ mv: [], paid: [], om: [], drawer }); return }
    setD({ mv: (a.data as CMove[]) ?? [], paid: (b.data as { holder_id: string; amount: number; entry_date: string; vendor: string | null }[]) ?? [], om: (c.data as OMove[]) ?? [], drawer })
  }, [])
  useEffect(() => { load() }, [load])
  const bal = (id: string) => !d ? 0 :
    d.mv.filter((m) => m.holder_id === id).reduce((n, m) => n + (m.direction === 'out' ? 1 : -1) * Number(m.amount), 0)
    - d.paid.filter((p) => p.holder_id === id).reduce((n, p) => n + Number(p.amount), 0)
    + d.om.filter((o) => o.holder_id === id).reduce((n, o) => n + (o.direction === 'in' ? 1 : -1) * Number(o.amount), 0)
  return { ready: !!d, drawer: d?.drawer ?? null, bal, load }
}

function OwnerCash({ owners, onSaved }: { owners: Member[]; onSaved: () => void }) {
  const { t } = useTranslation()
  const [f, setF] = useState({ holder: '', kind: 'deposit' as 'deposit' | 'adjust_in' | 'adjust_out', amount: '', note: '' })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const add = async () => {
    if (!f.holder || !Number(f.amount)) return
    const { error } = await sb.from('owner_cash_moves').insert({ holder_id: f.holder, direction: f.kind === 'adjust_in' ? 'in' : 'out', amount: Number(f.amount),
      reason: f.kind === 'deposit' ? 'deposit' : 'adjust', note: f.note || null })
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    if (!error) { setF({ ...f, amount: '', note: '' }); onSaved() }
  }
  return (
    <Group title={t('acct.owner_cash')}>
      <span className="text-xs text-muted">{t('acct.owner_cash_hint')}</span>
      <div className="flex flex-col gap-2 rounded-2xl border-[1.5px] border-dashed border-edge p-3">
        <Seg label={t('acct.oc_kind')} value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[
          { value: 'deposit', label: t('acct.oc_deposit') }, { value: 'adjust_in', label: t('acct.oc_adj_in') }, { value: 'adjust_out', label: t('acct.oc_adj_out') }]} />
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('acct.holder')}><select className={inputCls} value={f.holder} onChange={(e) => setF({ ...f, holder: e.target.value })}>
            <option value="">{t('common.choose')}</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}</select></Field>
          <Field label={t('common.amount')}><input className={inputCls} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        </div>
        <Field label={t('common.note')}><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Msg msg={msg} />
        <Button disabled={!f.holder || !Number(f.amount)} onClick={add}>{t('common.save')}</Button>
        <span className="text-xs text-muted">{t('acct.oc_pay_hint')}</span>
      </div>
    </Group>
  )
}

function CashTab({ month, owners, onSaved, actions }: { month: string; owners: Member[]; onSaved: () => void; actions: ReactNode }) {
  const { t } = useTranslation()
  const [data, setData] = useState<{ closes: CClose[]; moves: CMove[] } | null>(null)
  const [rev, setRev] = useState(0)
  // แก้ว่าใครเป็นคนรับเงินไปเก็บ (รายการเก่าที่พิมพ์ชื่อเอง / เลือกผิด)
  const setHolder = async (m: CMove, v: string) => {
    const name = v === 'bank' ? t('close.bank') : owners.find((o) => o.id === v)?.display_name ?? null
    const { error } = await sb.from('cash_movements').update({ holder_id: v === 'bank' ? null : v, note: name }).eq('id', m.id)
    if (!error) { setRev((r) => r + 1); onSaved() }
  }
  useEffect(() => {
    const { from, to } = monthRange(month)
    setData(null)
    Promise.all([
      sb.from('shift_closes').select('id, work_date, cash_open, cash_close, closed_at').gte('closed_at', addDays(from, -3) + 'T00:00:00+07:00').lt('closed_at', to + 'T00:00:00+07:00').order('closed_at'),
      sb.from('cash_movements').select('*').gte('created_at', addDays(from, -3) + 'T00:00:00+07:00').lt('created_at', to + 'T00:00:00+07:00').order('created_at'),
    ]).then(([c, m]) => setData({ closes: (c.data as CClose[]) ?? [], moves: ((m.data as CMove[]) ?? []).map((x) => ({ ...x, amount: Number(x.amount) })) }))
  }, [month, rev])
  if (!data) return <><Card><Empty>…</Empty></Card>{actions}</>
  const { from } = monthRange(month)
  const inMonth = (iso: string) => ymd(new Date(iso)) >= from
  const day = (iso: string) => ymd(new Date(iso))
  const byDay: Record<string, { s: number; e: number; k: number }> = {}
  const bump = (d: string, k: 's' | 'e' | 'k', v: number) => { byDay[d] = byDay[d] ?? { s: 0, e: 0, k: 0 }; byDay[d][k] += v }
  // ขายได้เงินสดต่อกะ = ปิด − เปิด + นำออก − นำเข้า (รายการระหว่างปิดกะก่อนหน้า ถึงปิดกะนี้)
  let sales = 0
  data.closes.forEach((c, i) => {
    if (!inMonth(c.closed_at) || c.cash_open == null || c.cash_close == null) return
    const after = i > 0 ? data.closes[i - 1].closed_at : new Date(new Date(c.closed_at).getTime() - 864e5).toISOString()
    const mv = data.moves.filter((m) => m.created_at > after && m.created_at <= c.closed_at)
    const v = Number(c.cash_close) - Number(c.cash_open) + mv.reduce((n, m) => n + (m.direction === 'out' ? m.amount : -m.amount), 0)
    sales += v; bump(c.work_date, 's', v)
  })
  const ms = data.moves.filter((m) => inMonth(m.created_at))
  const spent = ms.filter((m) => m.direction === 'out' && ['fresh_food', 'delivery', 'other'].includes(m.reason))
  const kept = ms.filter((m) => m.direction === 'out' && m.reason === 'safekeep')
  const float = ms.filter((m) => m.reason === 'change' || (m.direction === 'in' && m.reason === 'other')).reduce((n, m) => n + (m.direction === 'in' ? m.amount : -m.amount), 0)
  spent.forEach((m) => bump(day(m.created_at), 'e', m.amount)); kept.forEach((m) => bump(day(m.created_at), 'k', m.amount))
  const sum = (xs: CMove[]) => xs.reduce((n, m) => n + m.amount, 0)
  return (
    <>
      <Card>
      <span className="text-[15px] font-semibold">{t('acct.cash_month')}</span>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col rounded-xl bg-field p-3"><span className="text-xs text-muted">{t('acct.cash_sales')}</span><b className="text-ok">{fmtMoney(sales)}</b></div>
        <div className="flex flex-col rounded-xl bg-field p-3"><span className="text-xs text-muted">{t('acct.cash_spent')}</span><b className="text-bad">{fmtMoney(sum(spent))}</b></div>
        <div className="flex flex-col rounded-xl bg-field p-3"><span className="text-xs text-muted">{t('acct.cash_kept')}</span><b>{fmtMoney(sum(kept))}</b></div>
        <div className="flex flex-col rounded-xl bg-field p-3"><span className="text-xs text-muted">{t('acct.cash_float')}</span><b>{fmtMoney(float)}</b></div>
      </div>
      <span className="text-xs text-muted">{t('acct.cash_hint')}</span>
      </Card>
      {actions}
      <OwnerCash owners={owners} onSaved={onSaved} />
      <Group title={t('acct.cash_days')}>
        {Object.keys(byDay).length === 0 && <Empty>{t('common.none')}</Empty>}
        {Object.entries(byDay).sort((a, b) => b[0].localeCompare(a[0])).map(([d, v]) => (
          <Row key={d}><span>{fmtDate(d)}</span><span className="text-right text-sm">{t('acct.cash_day_row', { s: fmtMoney(v.s), e: fmtMoney(v.e), k: fmtMoney(v.k) })}</span></Row>
        ))}
      </Group>
      {kept.length > 0 && (
        <Group title={t('acct.cash_kept_list')} n={kept.length}>
          <span className="text-xs text-muted">{t('acct.kept_fix_hint')}</span>
          {kept.slice().reverse().map((m) => {
            const known = owners.some((o) => o.id === m.holder_id)
            const v = known ? m.holder_id! : m.note === t('close.bank') ? 'bank' : ''
            return (
              <Row key={m.id}>
                <span className="flex min-w-0 flex-col">
                  <select className={`${inputCls} !h-11 ${v ? '' : 'border-warn'}`} aria-label={t('acct.kept_by')} value={v} onChange={(e) => e.target.value && setHolder(m, e.target.value)}>
                    {!v && <option value="">{m.note ? t('acct.kept_typed', { name: m.note }) : t('acct.choose_owner')}</option>}
                    {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
                    <option value="bank">{t('close.bank')}</option>
                  </select>
                  <span className="text-xs text-muted">{fmtDateTime(m.created_at)}</span>
                </span>
                <b>{fmtMoney(m.amount)}</b>
              </Row>
            )
          })}
        </Group>
      )}
      {spent.length > 0 && (
        <Group title={t('acct.cash_spent_list')} n={spent.length} total={fmtMoney(sum(spent))}>
          {spent.slice().reverse().map((m) => <Row key={m.id}><span className="flex flex-col"><span>{t(`close.r_${m.reason}`)}{m.note ? ` · ${m.note}` : ''}</span><span className="text-xs text-muted">{fmtDateTime(m.created_at)}</span></span><b className="text-bad">−{fmtMoney(m.amount)}</b></Row>)}
        </Group>
      )}
    </>
  )
}

/** รายจ่ายที่ยังไม่ได้เลือกว่าจ่ายจากไหน (ใบส่งของ C.O.D., ถังเบียร์ที่รับเข้า, ลงเองโดยไม่ระบุ) → เลือกแล้วกด ถูกต้อง */
function UnpaidRow({ e, owners, credit, onDone }: { e: Entry; owners: Member[]; credit: KegCredit | null; onDone: () => void }) {
  const { t } = useTranslation()
  const [c, setC] = useState<{ channel: Ch; holder: string; paid_on: string; amount: string }>({ channel: 'transfer', holder: '', paid_on: ymd(), amount: String(e.amount) })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // ค่าเบียร์: ได้เครดิต → แสดงวันครบกำหนด
  const [exists, setExists] = useState(false)
  const due = e.source === 'keg' && credit ? addDays(e.entry_date, creditDays(credit, e.vendor)) : null
  const ok = async () => {
    const amount = Number(c.amount)
    if (!(amount > 0)) return
    setBusy(true)
    // ยอดจริงต่างจากที่ลงไว้ → แก้ผ่าน ledger_edit (เก็บประวัติ + ราคาถังเปลี่ยนตาม ไม่เกิดแถวส่วนต่างซ้ำ)
    if (Math.abs(amount - e.amount) > 0.001) {
      const { error: ee } = await sb.rpc('ledger_edit', { p_id: e.id, p_patch: { amount }, p_reason: t('ledit.paid_reason'), p_seen: null })
      if (ee) { setBusy(false); setErr(editErr(ee.message, t)); return }
    }
    if (c.channel === 'cash') {
      const de = await toDrawer(e.id, c.paid_on, exists)
      setBusy(false)
      if (!de) { onDone(); return }
      setExists(de.message.includes('drawer_exists')); setErr(editErr(de.message, t)); return
    }
    const { error } = await sb.from('ledger').update({ channel: c.channel, holder_id: needsWho(c.channel) ? c.holder : null, needs_check: null,
      paid_on: c.channel === 'partner' ? null : c.paid_on || null }).eq('id', e.id)
    setBusy(false)
    if (error) setErr(t('common.save_failed'))
    else onDone()
  }
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-field p-3">
      <Row><span className="flex min-w-0 flex-col"><b className="truncate">{e.vendor || e.description || t(`acct.c_${e.category ?? 'other'}`)}</b>
        <span className="text-xs text-muted">{fmtDate(e.entry_date)} · {t(`acct.s_${e.source}`)}{e.invoice_to_hp ? ` · ${t('acct.ent_hp')}` : ''}{e.description && e.vendor ? ` · ${e.description}` : ''}</span>
        {due && <span className={`text-xs font-semibold ${due <= ymd() ? 'text-bad' : 'text-muted'}`}>{t('acct.due_on', { d: fmtDate(due) })}</span>}
        {e.needs_check && <span className="text-xs font-semibold text-amberink">{e.needs_check}</span>}</span>
        <b className="shrink-0">{fmtMoney(e.amount)}</b></Row>
      <Field label={t('acct.amount_paid')}><input className={inputCls} inputMode="decimal" value={c.amount} onChange={(ev) => setC({ ...c, amount: ev.target.value })} /></Field>
      <PaidBy drawer channel={c.channel} holder={c.holder} owners={owners} onChange={(channel, holder) => setC({ ...c, channel, holder })} />
      {c.channel !== 'partner' && <PaidOn value={c.paid_on} onChange={(v) => setC({ ...c, paid_on: v })} />}
      {err && <Msg msg={{ ok: false, text: err }} />}
      <Button variant="primary" disabled={busy || (needsWho(c.channel) && !c.holder) || !(Number(c.amount) > 0)} onClick={ok}>{t(exists ? 'ledit.drawer_force' : 'acct.confirm_ok')}</Button>
    </div>
  )
}

/** หุ้นส่วนจ่ายไปก่อน → ค้างคืน จนกด "คืนแล้ว" */
function OwedRow({ e, owners, onDone }: { e: Entry; owners: Member[]; onDone: () => void }) {
  const { t } = useTranslation()
  const [how, setHow] = useState<'transfer' | 'cash'>('transfer')
  const [open, setOpen] = useState(false)
  const [on, setOn] = useState(ymd())
  const pay = async () => {
    const { data: u } = await sb.auth.getUser()
    const { error } = await sb.from('ledger').update({ reimbursed_at: on === ymd() ? new Date().toISOString() : `${on}T12:00:00+07:00`, reimbursed_by: u.user?.id ?? null, reimbursed_channel: how }).eq('id', e.id)
    if (!error) onDone()
  }
  return (
    <div className="flex flex-col gap-2 border-b border-warnline pb-2 last:border-0">
      <Row><span className="flex min-w-0 flex-col"><span className="truncate text-sm font-semibold">{owners.find((o) => o.id === e.holder_id)?.display_name ?? '–'} · {e.vendor || e.description}</span>
        <span className="text-xs">{fmtDate(e.entry_date)}</span></span>
        <span className="flex shrink-0 items-center gap-2"><b>{fmtMoney(e.amount)}</b><Button small onClick={() => setOpen(!open)}>{t('acct.repaid')}</Button></span></Row>
      {open && (
        <div className="flex flex-col gap-2">
          <Seg label={t('acct.repaid_how')} value={how} onChange={setHow} options={[{ value: 'transfer', label: t('acct.ch_transfer') }, { value: 'cash', label: t('acct.repaid_cash') }]} />
          <PaidOn value={on} onChange={setOn} />
          <Button variant="primary" onClick={pay}>{t('acct.repaid_confirm', { amount: fmtMoney(e.amount) })}</Button>
        </div>
      )}
    </div>
  )
}

const BILLS = [
  { k: 'elec', vendor: 'การไฟฟ้านครหลวง', cat: 'utilities' },
  { k: 'water', vendor: 'การประปานครหลวง', cat: 'utilities' },
  { k: 'net', vendor: 'ADVANCED MPAY CO.,LTD. (อินเทอร์เน็ต)', cat: 'utilities' },
  { k: 'rent', vendor: 'นาย นิพนธ์ รัตนพยุงสถาพร (เจ้าของที่)', cat: 'rent' },
] as const
type Kind = 'bill' | 'partner' | 'other'

/** ลงรายจ่าย (เจ้าของ): บิลประจำ (จำค่าจากครั้งก่อน) · หุ้นส่วนเบิก · อื่น ๆ (รวมรายรับอื่น) */
function NewEntry({ owners, onDone, initialBill }: { owners: Member[]; onDone: () => void; initialBill?: string | null }) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<Kind>('bill')
  const [bill, setBill] = useState('')
  const blank = { entry_date: ymd(), direction: 'expense' as 'income' | 'expense', amount: '', category: 'other', vendor: '', description: '', doc_no: '', inv_hp: false, channel: 'transfer' as Ch, holder: '' }
  const [mf, setMf] = useState(blank)
  const [mLines, setMLines] = useState<Line[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const pickKind = (k: Kind) => { setKind(k); setBill(''); setMsg(null); setMf({ ...blank, channel: k === 'partner' ? 'partner' : 'transfer' }) }
  const pickBill = async (k: string) => {
    const b = BILLS.find((x) => x.k === k)!
    setBill(k)
    // จำค่าจากครั้งก่อนของผู้รับเดียวกัน: ในนามห้าง + จ่ายจากไหน
    const { data } = await sb.from('ledger').select('invoice_to_hp, channel, holder_id, amount').eq('vendor', b.vendor).eq('direction', 'expense').order('entry_date', { ascending: false }).limit(1)
    const last = (data as { invoice_to_hp: boolean | null; channel: Ch | null; holder_id: string | null }[] | null)?.[0]
    setMf((v) => ({ ...v, vendor: b.vendor, category: b.cat, inv_hp: last?.invoice_to_hp ?? v.inv_hp,
      channel: last?.channel && last.channel !== 'cash' ? last.channel : 'transfer', holder: last?.holder_id ?? '' }))
  }
  useEffect(() => { if (initialBill && BILLS.some((b) => b.k === initialBill)) pickBill(initialBill) }, [initialBill]) // eslint-disable-line react-hooks/exhaustive-deps
  const amount = Number(mf.amount) || linesTotal(mLines)
  const ok = !!amount && !(needsWho(mf.channel) && !mf.holder) && (kind !== 'bill' || !!bill) && (kind !== 'partner' || !!mf.description.trim() || !!mf.vendor.trim())
  const [dup, setDup] = useState<Similar[]>([])
  const drawer = mf.channel === 'cash' && mf.direction === 'expense'
  const save = async (force = false) => {
    if (!ok) return
    setBusy(true)
    // กันลงซ้ำ: มีรายจ่ายยอดเท่ากันในช่วง ±3 วันแล้ว → ถามก่อน
    if (!force && mf.direction === 'expense') {
      const d = await findSimilar(amount, mf.entry_date)
      if (d.length) { setDup(d); setBusy(false); return }
    }
    setDup([])
    try {
      let receiptId: string | null = null
      if (file) {
        const path = await uploadPhoto(file, 'receipts')
        const { data: r, error } = await sb.from('receipts').insert({ photo_path: path, supplier_hint: mf.vendor || mf.description || null, vendor: mf.vendor || null, amount, kind: 'photo', status: 'posted' }).select('id').single()
        if (error) throw error
        receiptId = (r as { id: string }).id
      }
      const expense = mf.direction === 'expense'
      const { data: ins, error } = await sb.from('ledger').insert({ entry_date: mf.entry_date, direction: mf.direction, amount, category: kind === 'partner' && mf.category === 'other' ? 'supplies' : mf.category,
        vendor: mf.vendor || null, description: mf.description || null, doc_no: mf.doc_no || null, source: 'manual', channel: drawer ? null : mf.channel, receipt_id: receiptId,
        invoice_to_hp: expense && mf.inv_hp, holder_id: needsWho(mf.channel) ? mf.holder : null }).select('id').single()
      if (error) throw error
      if (drawer && await toDrawer((ins as { id: string }).id, mf.entry_date, true)) { setMsg({ ok: false, text: t('acct.drawer_later') }); setBusy(false); onDone(); return }
      if (mLines.length && await saveLedgerLines((ins as { id: string }).id, mLines)) throw new Error('lines')
      setMsg({ ok: true, text: t('common.saved') })
      setMf({ ...blank, channel: mf.channel, holder: kind === 'partner' ? mf.holder : '' }); setBill(''); setMLines([]); setFile(null)
      onDone()
    } catch { setMsg({ ok: false, text: t('common.save_failed') }) }
    setBusy(false)
  }
  return (
    <Card>
      <span className="text-[15px] font-semibold">{t('acct.new_title')}</span>
      <div role="group" aria-label={t('acct.new_kind')} className="grid grid-cols-3 gap-1.5">
        {(['bill', 'partner', 'other'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => pickKind(k)}
            className={`min-h-12 rounded-xl border-2 text-[13px] font-bold ${kind === k ? 'border-ink bg-ink text-white' : 'border-edge bg-white'}`}>{t(`acct.k_${k}`)}</button>
        ))}
      </div>
      {kind === 'bill' && (
        <>
          <div className="grid grid-cols-3 gap-1.5">
            {BILLS.map((b) => (
              <button key={b.k} type="button" aria-pressed={bill === b.k} onClick={() => pickBill(b.k)}
                className={`min-h-11 rounded-xl border-[1.5px] text-[13px] font-semibold ${bill === b.k ? 'border-amber bg-amberbg text-amberink' : 'border-edge bg-white'}`}>{t(`acct.b_${b.k}`)}</button>
            ))}
          </div>
          <span className="text-xs text-muted">{t('acct.bill_hint')}</span>
        </>
      )}
      {kind === 'partner' && (
        <>
          <Field label={t('acct.partner_who')}>
            <select className={inputCls} value={mf.holder} onChange={(e) => setMf({ ...mf, holder: e.target.value })}>
              <option value="">{t('common.choose')}</option>
              {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t('acct.partner_what')}><input className={inputCls} value={mf.description} placeholder={t('acct.partner_what_ph')} onChange={(e) => setMf({ ...mf, description: e.target.value })} /></Field>
            <Field label={t('acct.vendor')}><input className={inputCls} value={mf.vendor} onChange={(e) => setMf({ ...mf, vendor: e.target.value })} /></Field>
          </div>
          <span className="text-xs text-muted">{t('acct.partner_hint')}</span>
        </>
      )}
      {kind === 'other' && (
        <>
          <Seg label={t('acct.type')} value={mf.direction} onChange={(v) => setMf({ ...mf, direction: v, channel: 'transfer', holder: '' })} options={[{ value: 'expense', label: t('acct.expense') }, { value: 'income', label: t('acct.income') }]} />
          <div className="grid grid-cols-2 gap-2.5">
            <Field label={mf.direction === 'income' ? t('acct.payer') : t('acct.vendor')}><input className={inputCls} value={mf.vendor} onChange={(e) => setMf({ ...mf, vendor: e.target.value })} /></Field>
            <Field label={t('acct.category')}>
              <select className={inputCls} value={mf.category} onChange={(e) => setMf({ ...mf, category: e.target.value })}>{CATS.map((c) => <option key={c} value={c}>{t(`acct.c_${c}`)}</option>)}</select>
            </Field>
          </div>
          <Field label={t('common.note')}><input className={inputCls} value={mf.description} onChange={(e) => setMf({ ...mf, description: e.target.value })} /></Field>
        </>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t('common.amount')}><input className={inputCls} inputMode="decimal" value={mf.amount} placeholder={mLines.length ? String(linesTotal(mLines)) : ''} onChange={(e) => setMf({ ...mf, amount: e.target.value })} /></Field>
        <Field label={t('common.date')}><input type="date" className={inputCls} value={mf.entry_date} onChange={(e) => setMf({ ...mf, entry_date: e.target.value })} /></Field>
      </div>
      <label className="flex min-h-14 cursor-pointer items-center justify-center rounded-xl border-2 border-dashed border-edge bg-field px-3 text-sm text-muted">
        {file ? file.name : t('acct.photo_opt')}
        <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      {kind !== 'partner' && <PaidBy drawer channel={mf.channel} holder={mf.holder} owners={owners} income={mf.direction === 'income'} onChange={(c, h) => setMf({ ...mf, channel: c, holder: h })} />}
      {mf.direction === 'expense' && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-amberink" checked={mf.inv_hp} onChange={(e) => setMf({ ...mf, inv_hp: e.target.checked })} />{t('acct.inv_hp')}
        </label>
      )}
      <details className="rounded-xl bg-field px-3 py-2">
        <summary className="min-h-9 cursor-pointer text-sm font-semibold">{t('acct.more_detail')}</summary>
        <div className="flex flex-col gap-2.5 pt-2">
          <Field label={t('acct.doc_no')}><input className={inputCls} value={mf.doc_no} onChange={(e) => setMf({ ...mf, doc_no: e.target.value })} /></Field>
          <LineEditor lines={mLines} onChange={setMLines} />
        </div>
      </details>
      <Msg msg={msg} />
      <DupGuard list={dup} busy={busy} onCancel={() => setDup([])} onConfirm={() => save(true)} />
      <Button variant="primary" disabled={busy || !ok} onClick={() => save()}>{t('common.save')}{amount ? ` · ${fmtMoney(amount)}` : ''}</Button>
    </Card>
  )
}

/** บิลในโฟลเดอร์ Drive: รอบล่าสุด · จำนวนที่ AI อ่านเดือนนี้ · ปุ่มอ่านตอนนี้ */
function InboxPanel({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const [last, setLast] = useState<{ at?: string; read?: number; app_read?: number; failed?: number; left?: number; errors?: string[] } | null>(null)
  const [n, setN] = useState(0)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [inbox, setInbox] = useState<string | null>(null)
  useEffect(() => { sb.from('app_settings').select('value').eq('key', 'google').maybeSingle().then(({ data }) => setInbox((data as { value?: { inbox_folder_id?: string } } | null)?.value?.inbox_folder_id ?? null)) }, [])
  const load = useCallback(async () => {
    const [{ data }, { count }] = await Promise.all([
      sb.from('app_settings').select('value').eq('key', 'receipt_inbox_last').maybeSingle(),
      sb.from('receipts').select('id', { count: 'exact', head: true }).eq('ocr->>ai', 'true').gte('created_at', ymd().slice(0, 8) + '01T00:00:00+07:00'),
    ])
    setLast((data as { value: typeof last } | null)?.value ?? null); setN(count ?? 0)
  }, [])
  useEffect(() => { load() }, [load])
  const run = async () => {
    setBusy(true); setMsg(null)
    const { data, error } = await sb.functions.invoke('receipt-inbox', { body: {} })
    const r = data as { read?: number; app_read?: number; failed?: number; note?: string; errors?: string[]; found?: number; folders?: { inbox?: string } } | null
    if (r?.folders?.inbox) setInbox(r.folders.inbox)
    const tot = (r?.read ?? 0) + (r?.app_read ?? 0)
    setMsg(error || !r ? { ok: false, text: t('acct.inbox_failed') } : r.note === 'no_ai_key' ? { ok: false, text: t('acct.inbox_nokey') }
      : r.errors?.length ? { ok: false, text: r.errors.slice(0, 3).join(' · ') }
      : tot === 0 && !r.failed ? { ok: true, text: t('acct.inbox_none') }
      : { ok: !r.failed, text: t('acct.inbox_done2', { n: tot, a: r.app_read ?? 0, d: r.read ?? 0, f: r.failed ?? 0 }) })
    setBusy(false); load(); onDone()
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-field p-3 text-xs text-ink2">
      <b className="text-sm text-ink">{t('acct.inbox_title')}</b>
      <span>{t('acct.inbox_hint')}</span>
      {inbox && <a href={`https://drive.google.com/drive/folders/${inbox}`} target="_blank" rel="noreferrer" className="font-semibold text-ink underline">{t('acct.inbox_open')}</a>}
      <span>{t('acct.inbox_month', { n })}{last?.at ? ` · ${t('acct.inbox_last', { at: fmtDateTime(last.at), n: (last.read ?? 0) + (last.app_read ?? 0) })}` : ''}{last?.left ? ` · ${t('acct.inbox_left', { n: last.left })}` : ''}</span>
      {(last?.errors ?? []).slice(0, 3).map((e, i) => <span key={i} className="text-bad">⚠ {e}</span>)}
      <Msg msg={msg} />
      <Button small onClick={run} disabled={busy}>{busy ? t('acct.inbox_busy') : t('acct.inbox_run')}</Button>
    </div>
  )
}

export default function Accounting() {
  const { t } = useTranslation()
  const [month, setMonth] = useState(ymd().slice(0, 7))
  const [entries, setEntries] = useState<Entry[]>([])
  const [pending, setPending] = useState<Rcpt[]>([])
  const [unpaid, setUnpaid] = useState<Entry[]>([])
  const [owed, setOwed] = useState<Entry[]>([])
  const q = new URLSearchParams(window.location.search)
  const [showNew, setShowNew] = useState(q.get('new') === '1')
  // ลิงก์เดิม (?tab=, ?export=) พาไปแท็บใหม่ที่ตรงกัน
  type Tab = 'todo' | 'list' | 'money' | 'report'
  const x = q.get('tab')
  const [tab, setTab] = useState<Tab>(q.get('export') === 'prev' || x === 'pos' ? 'report' : x === 'bank' || x === 'bal' || x === 'cash' || x === 'money' ? 'money' : x === 'list' ? 'list' : 'todo')
  const [money, setMoney] = useState<'bal' | 'bank'>(x === 'bank' ? 'bank' : 'bal')
  const [dups, setDups] = useState(0)
  const cash = useCashNow()
  const [loaded, setLoaded] = useState(false)
  const [credit, setCredit] = useState<KegCredit | null>(null)
  const bank = useBankRecon()
  useEffect(() => { loadKegCredit().then(setCredit) }, [])
  const exportPrev = q.get('export') === 'prev'
  const [owners, setOwners] = useState<Member[]>([])
  const [lines, setLines] = useState<LineRow[]>([])
  const [open, setOpen] = useState<string | null>(null)
  // ประวัติการแก้ (0032) · ยังไม่ได้รัน migration → ready=false ใช้หน้าแก้แบบเดิม
  const [hist, setHist] = useState<Hist[]>([])
  const [cancelled, setCancelled] = useState<Hist[]>([])
  const [ready, setReady] = useState(false)
  const [reported, setReported] = useState<string | null>(null)
  useEffect(() => { sb.from('app_settings').select('value').eq('key', 'month_report').maybeSingle().then(({ data }) => setReported((data as { value?: { last?: string } } | null)?.value?.last ?? null)) }, [])
  useEffect(() => { loadMembers().then((ms) => setOwners(ms.filter((x) => x.role === 'owner'))) }, [])

  const load = useCallback(async () => {
    const { from, to } = monthRange(month)
    const [{ data: e }, { data: p }, { data: u }, ow] = await Promise.all([
      sb.from('ledger').select('*').gte('entry_date', from).lt('entry_date', to).order('entry_date', { ascending: false }),
      sb.from('receipts').select('*').eq('status', 'pending').order('created_at'),
      sb.from('ledger').select('*').eq('direction', 'expense').is('channel', null).in('source', ['keg', 'manual', 'receipt']).gte('entry_date', '2026-11-01').order('entry_date'),
      sb.from('ledger').select('*').eq('channel', 'partner').is('reimbursed_at', null).order('entry_date'),
    ])
    const num = (xs: unknown) => ((xs as Entry[]) ?? []).map((x) => ({ ...x, amount: Number(x.amount) }))
    const es = num(e)
    setEntries(es)
    const ps = (p as Rcpt[]) ?? []
    setPending(ps)
    // ใบรับของที่ยังรอตรวจ จะยืนยันพร้อมเลือกช่องทางในการ์ดใบเสร็จอยู่แล้ว → ไม่ซ้ำ
    const pids = new Set(ps.map((x) => x.id))
    setUnpaid(num(u).filter((x) => !x.receipt_id || !pids.has(x.receipt_id)))
    setOwed(ow.error ? [] : num(ow.data))
    // รายการสินค้าของรายการบัญชีเดือนนี้ (ของรายการบัญชีเอง + ที่พนักงานกรอกตอนจ่ายจากลิ้นชัก/รับของ)
    const ids = es.map((x) => x.id), mids = es.map((x) => x.cash_movement_id).filter(Boolean) as string[], rids = es.map((x) => x.receipt_id).filter(Boolean) as string[]
    const chunks = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / 100) }, (_, i) => xs.slice(i * 100, i * 100 + 100))
    const res = await Promise.all([
      ...chunks(ids).map((c) => sb.from('ledger_lines').select('*').in('ledger_id', c)),
      ...chunks(mids).map((c) => sb.from('ledger_lines').select('*').in('cash_movement_id', c)),
      ...chunks(rids).map((c) => sb.from('ledger_lines').select('*').in('receipt_id', c)),
    ])
    const [cx, ...hs] = await Promise.all([
      sb.from('ledger_history').select('*').eq('action', 'cancel').is('restored_at', null).gte('before->>entry_date', from).lt('before->>entry_date', to).order('created_at', { ascending: false }),
      ...chunks(ids).map((c) => sb.from('ledger_history').select('*').in('ledger_id', c)),
    ])
    setReady(!cx.error)
    setCancelled((cx.data as Hist[]) ?? [])
    setHist(hs.flatMap((r) => (r.data as Hist[]) ?? []).sort((x, y) => y.created_at.localeCompare(x.created_at)))
    setLines([...new Map(res.flatMap((r) => (r.data as LineRow[]) ?? []).map((l) => [l.id, l])).values()])
    setLoaded(true)
  }, [month])
  useEffect(() => { load() }, [load])
  // สรุปเดือน: คิดแบบเดียวกับแดชบอร์ด (ยอดขาย POS + ยอดชั่วคราวจากใบปิดกะ + ยอดขายบัญชีเก่า + รายรับอื่น)
  const [sum, setSum] = useState<{ sales: number; otherInc: number; expense: number } | null>(null)
  useEffect(() => {
    let live = true
    const { from, to } = monthRange(month)
    const end = addDays(to, -1) < ymd() ? addDays(to, -1) : ymd()
    setSum(null)
    loadPeriod(from, end).then((p) => { if (live) { const x = summarize(p, 'all'); setSum({ sales: x.sales, otherInc: x.otherInc, expense: x.expense }) } })
    return () => { live = false }
  }, [month, entries])

  const income = sum ? sum.sales + sum.otherInc : entries.filter((e) => e.direction === 'income').reduce((s, e) => s + e.amount, 0)
  const expense = sum ? sum.expense : entries.filter((e) => e.direction === 'expense').reduce((s, e) => s + e.amount, 0)
  const linesOf = (e: Entry) => {
    const own = lines.filter((l) => l.ledger_id === e.id)
    return (own.length ? own : lines.filter((l) => (e.cash_movement_id && l.cash_movement_id === e.cash_movement_id) || (e.receipt_id && l.receipt_id === e.receipt_id))).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
  }
  const ownerName = (id: string | null | undefined) => owners.find((o) => o.id === id)?.display_name ?? ''
  const [showExport, setShowExport] = useState(exportPrev)
  const waiting = pending.length + unpaid.length
  const todo = waiting + owed.length + bank.issues + dups
  const totalOf = (xs: { amount?: number | null }[]) => fmtMoney(xs.reduce((n, e) => n + Number(e.amount ?? 0), 0))
  const openBank = () => { setMoney('bank'); setTab('money'); window.scrollTo({ top: 0 }) }

  return (
    <Page title={t('acct.title')} right={tab === 'todo' ? undefined : <input type="month" aria-label={t('acct.month')} className="h-11 rounded-lg border border-line bg-white px-2 text-sm" value={month} onChange={(e) => setMonth(e.target.value)} />}>
      <Seg label={t('acct.mode')} value={tab} onChange={setTab} options={[
        { value: 'todo', label: todo ? `${t('acct.tab_todo')} (${todo})` : t('acct.tab_todo') }, { value: 'list', label: t('acct.tab_list') },
        { value: 'money', label: t('acct.tab_money') }, { value: 'report', label: t('acct.tab_report') }]} />

      {showNew && <><Button onClick={() => setShowNew(false)}>{t('acct.new_close')}</Button><NewEntry owners={owners} onDone={load} initialBill={q.get('bill')} /></>}

      {/* ต้องทำ: ซ่อนแทนการถอดออก ค่าที่กรอกค้างไว้จะไม่หายเมื่อสลับแท็บ */}
      <div hidden={tab !== 'todo'} className="flex flex-col gap-3">
        <BankAlert r={bank} onOpen={openBank} />
        {pending.length > 0 && (
          <Group title={t('acct.g_receipts')} n={pending.length}>
            {pending.map((r) => <ReceiptReview key={r.id + (r.ocr?.ai ? ':ai' : '')} r={r} owners={owners} onDone={load} />)}
          </Group>
        )}
        {unpaid.length > 0 && (
          <Group title={t('acct.g_unpaid')} n={unpaid.length} total={totalOf(unpaid)} initial={q.get('due') === '1'}>
            {unpaid.map((e) => <UnpaidRow key={e.id} e={e} owners={owners} credit={credit} onDone={load} />)}
          </Group>
        )}
        {owed.length > 0 && (
          <Group title={t('acct.owed')} n={owed.length} total={totalOf(owed)} tone="warn">
            {owed.map((e) => <OwedRow key={e.id} e={e} owners={owners} onDone={load} />)}
          </Group>
        )}
        <DupesCard onDone={load} onCount={setDups} initial={q.get('dupes') === '1'} />
        {loaded && bank.ready && !todo && <Card><Empty>{t('acct.all_clear')}</Empty></Card>}
      </div>

      {tab === 'list' && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Card className="!gap-0 !p-3"><span className="text-xs text-muted">{t('acct.income')}</span><b>{fmtMoney(income)}</b>{sum && <span className="text-[11px] text-muted">{t('acct.inc_split', { s: fmtMoney(sum.sales), o: fmtMoney(sum.otherInc) })}</span>}</Card>
            <Card className="!gap-0 !p-3"><span className="text-xs text-muted">{t('acct.expense')}</span><b>{fmtMoney(expense)}</b></Card>
            <Card className="!gap-0 !p-3"><span className="text-xs text-muted">{t('acct.net')}</span><b className={income - expense >= 0 ? 'text-ok' : 'text-bad'}>{fmtMoney(income - expense)}</b></Card>
          </div>
          <EntryList entries={entries} month={month} cats={CATS} render={(e) => {
          const ls = linesOf(e)
          return (
            <div key={e.id} className="flex flex-col gap-1.5 border-b border-line pb-2 last:border-0">
              <button type="button" className="flex min-h-11 w-full items-center justify-between gap-2 text-left" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{e.vendor || e.description || t(`acct.c_${e.category ?? 'other'}`)}{e.doc_no ? ` · #${e.doc_no}` : ''}</span>
                  <span className="text-xs text-muted">{t(`acct.c_${e.category ?? 'other'}`)} · {t(`acct.s_${e.source}`)}{e.channel ? ` · ${t(`acct.ch_${e.channel}`)}${needsWho(e.channel) ? ` (${ownerName(e.holder_id)})` : ''}` : ''}{e.entity ? ` · ${t(`acct.ent_${e.entity}`)}` : e.direction === 'expense' && e.source !== 'pos' ? ` · ${t(e.invoice_to_hp ? 'acct.ent_hp' : 'acct.ent_iew')}` : ''}{e.paid_on && e.paid_on !== e.entry_date ? ` · ${t('acct.paid_on_short', { d: fmtDate(e.paid_on) })}` : ''}{e.needs_check ? ` · ⚠ ${t('acct.needs_check')}` : ''}{ls.length ? ` · ${t('lines.n_items', { n: ls.length })}` : ''}</span>
                </span>
                <span className={`shrink-0 ${e.direction === 'income' ? 'text-ok' : ''}`}>{e.direction === 'income' ? '+' : '−'}{fmtMoney(e.amount)}</span>
              </button>
              {open === e.id && <EntryDetail e={e} lines={ls} owners={owners} ready={ready} hist={hist.filter((h) => h.ledger_id === e.id)} reported={reported} onSaved={load} />}
            </div>
          )
          }} />
          <CancelledCard list={cancelled} owners={owners} onDone={load} />
        </>
      )}

      {tab === 'money' && (
        <>
          <Seg label={t('acct.tab_money')} value={money} onChange={setMoney} options={[{ value: 'bal', label: t('acct.m_balance') }, { value: 'bank', label: bank.issues ? `${t('bank.tab')} (${bank.issues})` : t('bank.tab') }]} />
          {money === 'bal' ? (
            <BalanceTab drawer={cash.drawer} holders={cash.ready ? owners.map((o) => ({ id: o.id, name: o.display_name, amount: cash.bal(o.id) })) : []}>
              {(actions) => <CashTab month={month} owners={owners} onSaved={cash.load} actions={actions} />}
            </BalanceTab>
          ) : <div id="bank-report" className="flex flex-col gap-3"><BankMailTab r={bank} onDone={load} /></div>}
        </>
      )}

      {tab === 'report' && (
        <>
          <Button variant="primary" aria-expanded={showExport} onClick={() => setShowExport(!showExport)}>{t('acct.export_acc')}</Button>
          {showExport && <ExportPanel month={exportPrev ? prevMonth() : month} owners={owners} onClose={() => setShowExport(false)} />}
          <InboxPanel onDone={load} />
          <Group title={t('acct.pos_old')} initial={x === 'pos'}><PosTab month={month} /></Group>
          <p className="rounded-2xl bg-sand px-4 py-2.5 text-xs font-semibold leading-relaxed text-ink2">{t('acct.drive_note')}</p>
        </>
      )}

      {!showNew && (
        <>
          <div className="h-12" />
          <Button variant="primary" className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom)+var(--badge-h,0px))] right-[max(1rem,calc(50%-13rem))] z-10 !rounded-full shadow-lg" onClick={() => { setShowNew(true); window.scrollTo({ top: 0 }) }}>+ {t('acct.new_title')}</Button>
        </>
      )}
    </Page>
  )
}
