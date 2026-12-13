import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb } from '../lib/db'
import { bizDate, evaluate, isAuto, loadDuties, logDuty, onDay, type DutyRow } from '../lib/duties'
import DutyList from './DutyList'
import { Card, Pill, Row } from './ui'

/** หน้า "วันนี้" ของเจ้าของ: เฉพาะหน้าที่ที่ตัวเองรับผิดชอบ */
export default function OwnerDuties({ me }: { me: string }) {
  const { t } = useTranslation()
  const [rows, setRows] = useState<DutyRow[]>([])
  const date = bizDate()

  const load = useCallback(async () => {
    const today = (await loadDuties('owner')).filter((d) => onDay(d, date))
    // ของตัวเอง + ข้อที่ยังไม่มีคนรับผิดชอบ (ให้ทุกคนเห็นจนกว่าจะตั้งคน)
    const mine = today.filter((d) => d.owner_id === me || !d.owner_id)
    const autos = today.filter((d) => d.owner_id && isAuto(d.check_kind))
    const since = new Date(`${date}T06:00:00+07:00`).toISOString()
    // หน้าที่ที่ระบบตรวจเองแล้วผ่าน (ของทุกคน) → บันทึกว่าเสร็จวันนี้ ใช้ทำรายงานรายเดือน · วันที่ไม่ผ่านเลยทั้งวัน = ไม่ได้ทำ
    if (autos.length) {
      const [ev, { data: logged }] = await Promise.all([
        evaluate(autos, { since, me, date }),
        sb.from('duty_logs').select('duty_id').in('duty_id', autos.map((d) => d.id)).eq('work_date', date),
      ])
      const has = new Set(((logged as { duty_id: string }[]) ?? []).map((l) => l.duty_id))
      await Promise.all(ev.filter((x) => x.state === 'done' && !has.has(x.duty.id)).map((x) => logDuty(x.duty.id, date, 'done')))
    }
    setRows(mine.length ? await evaluate(mine, { since, me, date }) : [])
  }, [me, date])
  useEffect(() => { load() }, [load])

  if (!rows.length) return null
  // แสดงเฉพาะที่ยังค้าง (ไม่รก) · เสร็จแล้วแสดงแค่จำนวน
  const todo = rows.filter((r) => r.state === 'todo')
  return (
    <Card tone={todo.length ? 'warn' : undefined}>
      <Row>
        <span className="text-[15px] font-bold">{t('duty.my_duties')}</span>
        {todo.length ? <Pill tone="warn">{t('duty.left', { n: todo.length })}</Pill> : <Pill tone="ok">{t('duty.all_done')}</Pill>}
      </Row>
      {todo.length > 0 && <DutyList rows={todo} date={date} onChange={load} />}
    </Card>
  )
}
