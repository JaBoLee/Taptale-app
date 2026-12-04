import { useCallback, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../lib/auth'
import { sb, uploadPhoto, fmtTime, fmtMoney } from '../lib/db'
import { Button, Card, Field, Msg, Page, Pill, Row, inputCls } from '../components/ui'
import { LineEditor, emptyLine, linesTotal, toRows, validLines, type Line } from '../components/LineEditor'

interface R { id: string; supplier_hint: string | null; vendor?: string | null; amount?: number | null; status: 'pending' | 'posted' | 'rejected'; created_at: string }
interface Sup { id: string; name: string; kind: string }
interface Mv { id: string; amount: number; reason: string; note: string | null; created_at: string }
type Pay = 'bill' | 'drawer'
/** จ่ายจากลิ้นชัก: ร้าน → เหตุผลของเงินออก */
const DRAWER_SHOPS = [{ id: 'market', reason: 'fresh_food' }, { id: 'seven', reason: 'fresh_food' }, { id: 'delivery', reason: 'delivery' }, { id: 'other', reason: 'other' }] as const

/** รับของเข้าร้าน: พนักงานถ่ายใบเสร็จ + คีย์รายการของที่เข้ามาจริง → สต๊อกเพิ่มทันที · ระบบลงบัญชีรายจ่ายให้ · เจ้าของตรวจทีหลัง */
export default function Receipt() {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const params = new URLSearchParams(useLocation().search)
  const [pay, setPay] = useState<Pay>(params.get('pay') === 'drawer' ? 'drawer' : 'bill')
  const [dshop, setDshop] = useState<string>('market')
  const [moves, setMoves] = useState<Mv[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [sups, setSups] = useState<Sup[]>([])
  const [sup, setSup] = useState<string>('')          // supplier id หรือ 'other'
  const [vendor, setVendor] = useState('')
  const [docNo, setDocNo] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [lines, setLines] = useState<Line[]>([{ ...emptyLine(), to_stock: true }])
  const [list, setList] = useState<R[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    if (!profile) return
    const since = new Date(Date.now() - 14 * 3600e3).toISOString()
    const [{ data }, { data: s }, { data: mv }] = await Promise.all([
      sb.from('receipts').select('*').eq('uploaded_by', profile.id).eq('kind', 'goods').gte('created_at', since).order('created_at', { ascending: false }),
      sb.from('suppliers').select('id, name, kind').order('name'),
      sb.from('cash_movements').select('id, amount, reason, note, created_at').eq('created_by', profile.id).eq('direction', 'out').gte('created_at', since).order('created_at', { ascending: false }),
    ])
    setList((data as R[]) ?? [])
    setMoves((mv as Mv[]) ?? [])
    setSups(((s as Sup[]) ?? []).filter((x) => x.kind !== 'market'))
  }, [profile])
  useEffect(() => { load() }, [load])

  const pick = (f: File | null) => {
    setFile(f)
    if (preview) URL.revokeObjectURL(preview)
    setPreview(f ? URL.createObjectURL(f) : null)
  }
  const supName = sup === 'other' ? vendor.trim() : sups.find((s) => s.id === sup)?.name ?? ''
  const total = Number(amount) || linesTotal(lines)
  const switchPay = (p: Pay) => { setPay(p); setMsg(null); setLines([{ ...emptyLine(), to_stock: p === 'bill' || dshop !== 'delivery' }]) }
  const dName = dshop === 'other' ? vendor.trim() : t(`receipt.d_${dshop}`)

  /** จ่ายจากลิ้นชัก: เงินออกจากลิ้นชัก + รายจ่ายเงินสด (trigger) + รายการสินค้าเข้าสต๊อก · โผล่ในหน้าปิดกะเอง */
  const sendDrawer = async () => {
    const reason = DRAWER_SHOPS.find((x) => x.id === dshop)?.reason ?? 'other'
    if (!total) { setMsg({ ok: false, text: t('receipt.need_amount') }); return }
    if (!dName) { setMsg({ ok: false, text: t('receipt.need_vendor') }); return }
    setBusy(true)
    try {
      let receiptId: string | null = null
      if (file) {
        const path = await uploadPhoto(file, 'receipts')
        const { data: r, error } = await sb.from('receipts').insert({ photo_path: path, supplier_hint: dName, note: note || null, uploaded_by: profile?.id, kind: 'cash' }).select('id').single()
        if (error) throw error
        receiptId = (r as { id: string }).id
      }
      const memo = [dName, note.trim()].filter(Boolean).join(' · ')
      const { data: mv, error } = await sb.from('cash_movements').insert({ direction: 'out', amount: total, reason, note: memo || null, receipt_id: receiptId, created_by: profile?.id }).select('id').single()
      if (error) throw error
      if (validLines(lines).length) {
        const { error: le } = await sb.from('ledger_lines').insert(toRows(lines, { cash_movement_id: (mv as { id: string }).id }))
        if (le) throw le
      }
      setMsg({ ok: true, text: t('receipt.sent_drawer', { amount: fmtMoney(total) }) })
      pick(null); setAmount(''); setNote(''); setVendor(''); setLines([{ ...emptyLine(), to_stock: dshop !== 'delivery' }]); load()
    } catch { setMsg({ ok: false, text: t('common.save_failed') }) }
    setBusy(false)
  }

  const send = async () => {
    if (!file) { setMsg({ ok: false, text: t('receipt.need_photo') }); return }
    if (!supName) { setMsg({ ok: false, text: t('receipt.need_vendor') }); return }
    if (!total) { setMsg({ ok: false, text: t('receipt.need_amount') }); return }
    setBusy(true)
    try {
      const path = await uploadPhoto(file, 'receipts')
      const { data: r, error } = await sb.from('receipts').insert({ photo_path: path, supplier_hint: supName, vendor: supName, doc_no: docNo.trim() || null,
        amount: total, kind: 'goods', supplier_id: sup && sup !== 'other' ? sup : null, note: note || null, uploaded_by: profile?.id }).select('id').single()
      if (error) throw error
      if (validLines(lines).length) {
        const { error: le } = await sb.from('ledger_lines').insert(toRows(lines, { receipt_id: (r as { id: string }).id }))
        if (le) throw le
      }
      setMsg({ ok: true, text: t('receipt.sent_goods') })
      pick(null); setDocNo(''); setAmount(''); setNote(''); setLines([{ ...emptyLine(), to_stock: true }]); load()
    } catch { setMsg({ ok: false, text: t('common.save_failed') }) }
    setBusy(false)
  }

  return (
    <Page title={t('receipt.title_goods')}>
      <div role="group" aria-label={t('receipt.pay_how')} className="grid grid-cols-2 gap-2">
        {(['bill', 'drawer'] as const).map((p) => (
          <button key={p} type="button" aria-pressed={pay === p} onClick={() => switchPay(p)}
            className={`flex min-h-[84px] flex-col gap-0.5 rounded-2xl border-2 px-3 py-2.5 text-left ${pay === p ? 'border-ink bg-ink text-white' : 'border-edge bg-white text-ink'}`}>
            <b className="text-sm">{t(`receipt.pay_${p}`)}</b><span className="text-xs leading-snug opacity-80">{t(`receipt.pay_${p}_sub`)}</span>
          </button>
        ))}
      </div>
      <Card>
        <span className="text-xs text-muted">{t(pay === 'bill' ? 'receipt.goods_hint' : 'receipt.drawer_hint')}</span>
        <label className="flex h-56 cursor-pointer items-center justify-center overflow-hidden rounded-xl bg-ink text-sm text-white">
          {preview ? <img src={preview} alt={t('receipt.preview')} className="h-full w-full object-contain" /> : t(pay === 'bill' ? 'receipt.tap_to_shoot' : 'receipt.tap_to_shoot_opt')}
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        </label>
        {pay === 'drawer' ? (
          <div className="flex flex-col gap-1 text-xs text-muted">
            {t('receipt.from')}
            <div className="flex flex-wrap gap-2">
              {DRAWER_SHOPS.map((d) => (
                <button key={d.id} type="button" aria-pressed={dshop === d.id} onClick={() => { setDshop(d.id); if (d.id === 'delivery') setLines(lines.map((l) => ({ ...l, to_stock: false }))) }}
                  className={`min-h-11 rounded-full border px-4 text-[13px] ${dshop === d.id ? 'border-ink bg-ink text-white' : 'border-edge bg-white text-ink'}`}>{t(`receipt.d_${d.id}`)}</button>
              ))}
            </div>
          </div>
        ) : (
        <div className="flex flex-col gap-1 text-xs text-muted">
          {t('receipt.from')}
          <div className="flex flex-wrap gap-2">
            {[...sups.map((s) => ({ id: s.id, name: s.name })), { id: 'other', name: t('receipt.other') }].map((s) => (
              <button key={s.id} type="button" aria-pressed={sup === s.id} onClick={() => setSup(s.id)}
                className={`min-h-11 rounded-full border px-4 text-[13px] ${sup === s.id ? 'border-ink bg-ink text-white' : 'border-edge bg-white text-ink'}`}>{s.name}</button>
            ))}
          </div>
        </div>
        )}
        {(pay === 'bill' ? sup === 'other' : dshop === 'other') && <Field label={t('acct.vendor')}><input className={inputCls} value={vendor} onChange={(e) => setVendor(e.target.value)} /></Field>}
        {pay === 'bill' && <Field label={t('acct.doc_no')}><input className={inputCls} value={docNo} onChange={(e) => setDocNo(e.target.value)} /></Field>}
        <LineEditor lines={lines} onChange={setLines} stockDefault={pay === 'bill' || dshop !== 'delivery'} />
        <Field label={t('acct.total')} hint={t('acct.total_hint')}>
          <input className={inputCls} inputMode="decimal" value={amount} placeholder={lines.length ? String(linesTotal(lines)) : ''} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label={t('common.note')}><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <span className="text-xs text-muted">{t(pay === 'bill' ? 'receipt.bill_after' : 'receipt.drawer_after')}</span>
        <Msg msg={msg} />
        <Button variant="primary" disabled={busy} onClick={pay === 'bill' ? send : sendDrawer}>{t(pay === 'bill' ? 'receipt.send_goods' : 'receipt.send_drawer')}{total ? ` · ${fmtMoney(total)}` : ''}</Button>
      </Card>
      {moves.length > 0 && (
        <Card>
          <span className="text-[15px] font-semibold">{t('receipt.drawer_today')}</span>
          {moves.map((m) => <Row key={m.id}><span className="min-w-0 truncate">{m.note || t(`close.r_${m.reason}`)} · {fmtTime(m.created_at)}</span><b className="text-bad">−{fmtMoney(Number(m.amount))}</b></Row>)}
        </Card>
      )}
      {list.length > 0 && (
        <Card>
          <span className="text-[15px] font-semibold">{t('receipt.today')}</span>
          {list.map((r) => (
            <Row key={r.id}>
              <span>{r.vendor || r.supplier_hint} · {fmtTime(r.created_at)}{r.amount ? ` · ${fmtMoney(Number(r.amount))}` : ''}</span>
              <Pill tone={r.status === 'posted' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn'}>{t(`receipt.st_${r.status}`)}</Pill>
            </Row>
          ))}
        </Card>
      )}
    </Page>
  )
}
