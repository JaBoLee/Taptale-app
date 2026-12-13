import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb } from '../lib/db'
import { loadKegCredit } from '../lib/ownerTodo'
import { Button, Card, Field, Msg, inputCls } from './ui'

/** ตั้งค่า: เครดิตค่าเบียร์ (วัน) ค่าเริ่มต้น + แบรนด์ที่ได้ไม่เท่ากัน · ใช้เตือน "จ่ายค่าเบียร์ที่ใกล้ครบกำหนด" */
export default function KegCreditSettings() {
  const { t } = useTranslation()
  const [def, setDef] = useState('20')
  const [rows, setRows] = useState<{ brand: string; days: string }[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => { loadKegCredit().then((c) => { setDef(String(c.default_days)); setRows(Object.entries(c.brands).map(([brand, d]) => ({ brand, days: String(d) }))) }) }, [])
  const save = async () => {
    const brands = Object.fromEntries(rows.filter((r) => r.brand.trim() && Number(r.days) > 0).map((r) => [r.brand.trim(), Number(r.days)]))
    const { error } = await sb.from('app_settings').upsert({ key: 'keg_credit', value: { default_days: Number(def) || 20, brands } }, { onConflict: 'key' })
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
  }
  return (
    <Card>
      <span className="text-[15px] font-semibold">{t('credit.title')}</span>
      <span className="text-xs text-muted">{t('credit.hint')}</span>
      <Field label={t('credit.default')}><input className={inputCls} inputMode="numeric" value={def} onChange={(e) => setDef(e.target.value)} /></Field>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_90px_44px] items-end gap-2">
          <Field label={t('credit.brand')}><input className={inputCls} value={r.brand} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, brand: e.target.value } : x)))} /></Field>
          <Field label={t('credit.days')}><input className={inputCls} inputMode="numeric" value={r.days} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))} /></Field>
          <button type="button" aria-label={t('common.delete')} className="h-11 rounded-lg border border-line text-lg" onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <Button small onClick={() => setRows([...rows, { brand: '', days: '' }])}>+ {t('credit.add')}</Button>
      <Msg msg={msg} />
      <Button variant="primary" onClick={save}>{t('common.save')}</Button>
    </Card>
  )
}
