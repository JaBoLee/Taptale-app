import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, fmtTime, loadMembers, loadShiftTypes, type ShiftType } from '../lib/db'
import { currentSession, myShiftDuties, blocking, loadDuties, evaluate, forShifts, onDay, type DutyRow, type Session } from '../lib/duties'
import DutyList from './DutyList'
import { Card, Pill, Row } from './ui'

interface Handover { note: string; display_name: string; closed_at: string }

/** หน้าแรกพนักงาน: หน้าที่กะนี้ (แสดงเมื่อลงเวลาเข้าแล้ว) */
export default function StaffDuties({ me, refreshKey = 0 }: { me: string; refreshKey?: number }) {
  const { t } = useTranslation()
  const [s, setS] = useState<Session | null>(null)
  const [rows, setRows] = useState<DutyRow[]>([])
  const [types, setTypes] = useState<ShiftType[]>([])
  const [pick, setPick] = useState<string[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [hand, setHand] = useState<Handover | null>(null)
  const [others, setOthers] = useState<DutyRow[]>([])

  const load = useCallback(async () => {
    const sess = await currentSession(me)
    setS(sess)
    if (!sess) { setRows([]); return }
    const [r, ty, mem, ho] = await Promise.all([myShiftDuties(me, sess), loadShiftTypes(), loadMembers(), sb.rpc('latest_handover')])
    setRows(r); setTypes(ty)
    setNames(Object.fromEntries(mem.map((m) => [m.id, m.display_name])))
    setHand(((ho.data as Handover[] | null) ?? [])[0] ?? null)
    // หน้าที่ของกะอื่นที่ติ๊ก/ถ่ายรูปได้ → ทำแทนได้ ไม่มีผลต่อการลงเวลาออก
    const all = await loadDuties('staff')
    const extra = all.filter((d) => !forShifts(d, sess.codes) && onDay(d, sess.date) && (d.check_kind === 'tick' || d.check_kind === 'photo'))
    setOthers(extra.length ? (await evaluate(extra, { since: sess.in_at, me, date: sess.date })).filter((r) => r.state === 'todo') : [])
  }, [me])
  useEffect(() => { load() }, [load, refreshKey])

  if (!s) return null

  // ยังไม่รู้ว่าทำกะไหน (ไม่มีตารางกะวันนี้) → ให้เลือก ควบกะได้
  if (!s.codes.length) {
    return (
      <Card tone="warn">
        <span className="text-[15px] font-bold">{t('duty.pick_shift')}</span>
        <span className="text-xs text-amberink">{t('duty.pick_shift_hint')}</span>
        <div className="flex flex-wrap gap-1.5">
          {types.map((x) => (
            <button key={x.code} type="button" aria-pressed={pick.includes(x.code)}
              onClick={() => setPick(pick.includes(x.code) ? pick.filter((c) => c !== x.code) : [...pick, x.code])}
              className={`min-h-11 rounded-xl border-[1.5px] px-3.5 text-sm font-semibold ${pick.includes(x.code) ? 'border-amberink bg-amber text-ink' : 'border-edge bg-white'}`}>
              {t('clock.shift')} {x.code} · {x.start_time.slice(0, 5)}–{x.end_time.slice(0, 5)}
            </button>
          ))}
        </div>
        <button type="button" disabled={!pick.length} onClick={async () => { await sb.rpc('set_my_shifts', { p_codes: pick }); load() }}
          className="min-h-11 rounded-xl bg-ink text-sm font-bold text-white disabled:opacity-40">{t('duty.pick_save')}</button>
      </Card>
    )
  }

  const left = blocking(rows, false).length
  const doneN = rows.filter((r) => r.state !== 'todo').length
  return (
    <>
      {hand && (
        <Card tone="warn">
          <span className="text-xs font-bold text-amberink">{t('duty.handover_from', { name: hand.display_name, time: fmtTime(hand.closed_at) })}</span>
          <span className="whitespace-pre-wrap text-sm">{hand.note}</span>
        </Card>
      )}
      {rows.length > 0 && (
        <Card>
          <Row>
            <span className="text-[15px] font-bold">{t('duty.this_shift', { codes: s.codes.join(' + ') })}</span>
            {left > 0 ? <Pill tone="bad">{t('duty.left', { n: left })}</Pill> : <Pill tone="ok">{doneN}/{rows.length}</Pill>}
          </Row>
          <DutyList rows={rows} date={s.date} onChange={load} names={names} />
          <span className="text-xs text-muted">{t('duty.staff_hint')}</span>
        </Card>
      )}
      {others.length > 0 && (
        <details className="rounded-[18px] bg-white p-4 shadow-[0_1px_0_var(--color-line)]">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{t('duty.others', { n: others.length })}</summary>
          <span className="mb-2 block text-xs text-muted">{t('duty.others_hint')}</span>
          <DutyList rows={others.map((r) => ({ ...r, duty: { ...r.duty, required: false } }))} date={s.date} onChange={load} names={names} />
        </details>
      )}
    </>
  )
}
