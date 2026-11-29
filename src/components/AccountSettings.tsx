import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, fmtDate } from '../lib/db'
import { Button, Card, Field, Msg, Row, inputCls } from './ui'

interface Rule { id: number; channel: string; from_date: string; entity: 'hp' | 'iew' }

/** ตั้งค่า → Sheet บัญชี: เวลาซิงก์ · ตัดวันทำการ · ค่าคลาดเคลื่อน · กฎ "รับเงินในนาม" */
export default function AccountSettings() {
  const { t } = useTranslation()
  const [cfg, setCfg] = useState({ time: '05:00', cutoff_hour: '6', tolerance: '100' })
  const [rules, setRules] = useState<Rule[]>([])
  const [nr, setNr] = useState({ channel: 'transfer', from_date: '', entity: 'hp' as 'hp' | 'iew' })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const load = async () => {
    const [{ data: c }, { data: r }] = await Promise.all([
      sb.from('app_settings').select('value').eq('key', 'account_sync').maybeSingle(),
      sb.from('entity_rules').select('*').order('channel').order('from_date'),
    ])
    const v = ((c as { value: Record<string, unknown> } | null)?.value ?? {})
    setCfg({ time: String(v.time ?? '05:00'), cutoff_hour: String(v.cutoff_hour ?? 6), tolerance: String(v.tolerance ?? 100) })
    setRules((r as Rule[]) ?? [])
  }
  useEffect(() => { load() }, [])

  const save = async () => {
    setBusy(true); setMsg(null)
    const { error: e1 } = await sb.rpc('set_account_sync_time', { p_time: cfg.time })
    const { error: e2 } = await sb.from('app_settings').upsert({ key: 'account_sync', updated_at: new Date().toISOString(),
      value: { time: cfg.time, cutoff_hour: Math.min(12, Math.max(0, Number(cfg.cutoff_hour) || 0)), tolerance: Math.max(0, Number(cfg.tolerance) || 0) } }, { onConflict: 'key' })
    setMsg(e1 || e2 ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    setBusy(false); load()
  }
  const addRule = async () => {
    if (!nr.from_date) return
    const { error } = await sb.from('entity_rules').upsert(nr, { onConflict: 'channel,from_date' })
    setMsg(error ? { ok: false, text: t('common.save_failed') } : { ok: true, text: t('common.saved') })
    setNr({ ...nr, from_date: '' }); load()
  }
  const delRule = async (id: number) => { await sb.from('entity_rules').delete().eq('id', id); load() }

  return (
    <Card>
      <span className="text-[15px] font-semibold">{t('accset.title')}</span>
      <span className="text-xs text-muted">{t('accset.body')}</span>
      <div className="grid grid-cols-3 gap-2">
        <Field label={t('accset.time')}><input type="time" className={inputCls} value={cfg.time} onChange={(e) => setCfg({ ...cfg, time: e.target.value })} /></Field>
        <Field label={t('accset.cutoff')}><input className={inputCls} inputMode="numeric" value={cfg.cutoff_hour} onChange={(e) => setCfg({ ...cfg, cutoff_hour: e.target.value })} /></Field>
        <Field label={t('accset.tolerance')}><input className={inputCls} inputMode="decimal" value={cfg.tolerance} onChange={(e) => setCfg({ ...cfg, tolerance: e.target.value })} /></Field>
      </div>
      <span className="text-xs text-muted">{t('accset.cutoff_hint', { h: cfg.cutoff_hour })}</span>
      <Button disabled={busy} onClick={save}>{t('common.save')}</Button>

      <span className="pt-2 text-[13px] font-semibold">{t('accset.rules')}</span>
      <span className="text-xs text-muted">{t('accset.rules_hint')}</span>
      {rules.map((r) => (
        <Row key={r.id}>
          <span className="text-sm">{t(`pos.ch_${r.channel}`)} · {t('accset.from', { d: fmtDate(r.from_date) })} → <b>{t(`acct.ent_${r.entity}`)}</b></span>
          <button type="button" className="min-h-11 px-2 text-sm text-bad" onClick={() => delRule(r.id)}>{t('common.delete')}</button>
        </Row>
      ))}
      <div className="grid grid-cols-3 gap-2">
        <Field label={t('accset.channel')}>
          <select className={inputCls} value={nr.channel} onChange={(e) => setNr({ ...nr, channel: e.target.value })}>
            {['transfer', 'cash', 'card', 'other'].map((c) => <option key={c} value={c}>{t(`pos.ch_${c}`)}</option>)}
          </select>
        </Field>
        <Field label={t('accset.from_date')}><input type="date" className={inputCls} value={nr.from_date} onChange={(e) => setNr({ ...nr, from_date: e.target.value })} /></Field>
        <Field label={t('accset.entity')}>
          <select className={inputCls} value={nr.entity} onChange={(e) => setNr({ ...nr, entity: e.target.value as 'hp' | 'iew' })}>
            <option value="hp">{t('acct.ent_hp')}</option><option value="iew">{t('acct.ent_iew')}</option>
          </select>
        </Field>
      </div>
      <Button small disabled={!nr.from_date} onClick={addRule}>{t('accset.add_rule')}</Button>
      <Msg msg={msg} />
    </Card>
  )
}
