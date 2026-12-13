import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { uploadPhoto } from '../lib/db'
import { dutyLink, dutyTitle, isAuto, logDuty, type DutyRow } from '../lib/duties'
import { Pill, inputCls } from './ui'

const btn = 'flex min-h-11 items-center justify-center rounded-xl border-[1.5px] px-3 text-[13px] font-semibold'

/** รายการหน้าที่ + ปุ่มทำ / วันนี้ไม่มี / ทำไม่ได้ */
export default function DutyList({ rows, date, onChange, allowCant = false, names = {} }: {
  rows: DutyRow[]; date: string; onChange: () => void; allowCant?: boolean; names?: Record<string, string>
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState<string | null>(null)
  const [cantFor, setCantFor] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)

  const act = async (id: string, fn: () => Promise<{ error: unknown } | void>) => {
    setBusy(id); setErr(null)
    try {
      const r = await fn()
      if (r && r.error) throw r.error
      onChange()
    } catch { setErr(t('common.save_failed')) }
    setBusy(null)
  }

  return (
    <div className="flex flex-col gap-2">
      {rows.map(({ duty: d, state, by, late, count }) => {
        const done = state !== 'todo'
        const link = dutyLink[d.check_kind]
        return (
          <div key={d.id} className={`flex flex-col gap-2 rounded-xl px-3 py-2.5 ${done ? 'bg-tealbg' : late ? 'bg-amberbg' : 'bg-field'}`}>
            <div className="flex items-start gap-2.5">
              <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${done ? 'bg-teal text-white' : 'border-2 border-edge bg-white'}`}>{done ? '✓' : ''}</span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className={`text-sm font-semibold ${done ? 'text-tealink' : 'text-ink'}`}>{dutyTitle(d)}</span>
                <span className="flex flex-wrap gap-1.5">
                  {!!count && !done && <Pill tone="warn">{t('duty.count', { n: count })}</Pill>}
                  {d.required && !done && <Pill tone="bad">{t('duty.required')}</Pill>}
                  {d.for_role === 'owner' && !d.owner_id && !done && <Pill>{t('duty.no_owner')}</Pill>}
                  {state === 'na' && <Pill>{t('duty.na_done')}</Pill>}
                  {state === 'cant' && <Pill tone="warn">{t('duty.cant_done')}</Pill>}
                  {late && <Pill tone="warn">{t('duty.late', { time: d.due_time?.slice(0, 5) })}</Pill>}
                  {!done && d.due_time && !late && <Pill>{t('duty.by_time', { time: d.due_time.slice(0, 5) })}</Pill>}
                  {state === 'done' && by && names[by] && <span className="text-xs text-tealink">{t('duty.done_by', { name: names[by] })}</span>}
                  {state === 'done' && isAuto(d.check_kind) && !by && <span className="text-xs text-tealink">{t('duty.auto_ok')}</span>}
                </span>
              </span>
            </div>
            {!done && (
              <div className="flex flex-wrap gap-1.5 pl-[34px]">
                {d.check_kind === 'tick' && (
                  <button type="button" disabled={!!busy} onClick={() => act(d.id, () => logDuty(d.id, date, 'done'))} className={`${btn} border-teal bg-teal text-white`}>{t('duty.mark_done')}</button>
                )}
                {d.check_kind === 'photo' && (
                  <label className={`${btn} cursor-pointer border-teal bg-teal text-white`}>
                    {busy === d.id ? t('duty.uploading') : t('duty.take_photo')}
                    <input type="file" accept="image/*" className="sr-only" disabled={!!busy} onChange={(e) => {
                      const f = e.target.files?.[0]; if (!f) return
                      act(d.id, async () => logDuty(d.id, date, 'done', { photo_path: await uploadPhoto(f, 'duty') }))
                    }} />
                  </label>
                )}
                {link && <Link to={link} className={`${btn} border-edge bg-white text-ink`}>{t('duty.go')} ›</Link>}
                {d.allow_na && (
                  <button type="button" disabled={!!busy} onClick={() => act(d.id, () => logDuty(d.id, date, 'na'))} className={`${btn} border-edge bg-white text-muted`}>{t('duty.na')}</button>
                )}
                {allowCant && d.required && cantFor !== d.id && (
                  <button type="button" onClick={() => { setCantFor(d.id); setReason('') }} className={`${btn} border-edge bg-white text-muted`}>{t('duty.cant')}</button>
                )}
              </div>
            )}
            {!done && cantFor === d.id && (
              <div className="flex flex-col gap-1.5 pl-[34px]">
                <input className={inputCls} aria-label={t('duty.cant_reason')} placeholder={t('duty.cant_reason')} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex gap-1.5">
                  <button type="button" disabled={!reason.trim() || !!busy} onClick={() => act(d.id, async () => { const r = await logDuty(d.id, date, 'cant', { reason: reason.trim() }); setCantFor(null); return r })}
                    className={`${btn} flex-1 border-amber bg-amber text-ink disabled:opacity-50`}>{t('duty.cant_save')}</button>
                  <button type="button" onClick={() => setCantFor(null)} className={`${btn} border-edge bg-white`}>{t('common.cancel')}</button>
                </div>
              </div>
            )}
          </div>
        )
      })}
      {err && <span className="text-sm text-bad">{err}</span>}
    </div>
  )
}
