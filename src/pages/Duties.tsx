import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { sb, ymd, addDays, loadMembers, loadShiftTypes, photoUrl, type Member, type ShiftType } from '../lib/db'
import { autoTranslate } from '../lib/translate'
import { dutyTitle, onDay, OWNER_KINDS, STAFF_KINDS, type CheckKind, type Duty } from '../lib/duties'
import { Button, Card, Empty, Field, Loading, Msg, Page, Pill, Row, Seg, inputCls } from '../components/ui'

const DAYS = [1, 2, 3, 4, 5, 6, 0]
const chip = (on: boolean) => `min-h-11 rounded-xl border-[1.5px] px-3 text-sm font-semibold ${on ? 'border-amberink bg-amber text-ink' : 'border-edge bg-white text-ink'}`

type Form = { id?: string; title_th: string; title_en: string; title_my: string; for_role: 'staff' | 'owner'; shift_codes: string[]; owner_id: string;
  check_kind: CheckKind; required: boolean; weekdays: number[]; due_time: string; allow_na: boolean; active: boolean }
const blank = (role: 'staff' | 'owner'): Form => ({ title_th: '', title_en: '', title_my: '', for_role: role, shift_codes: [], owner_id: '',
  check_kind: 'tick', required: role === 'staff', weekdays: [], due_time: '', allow_na: false, active: true })

function DutyForm({ init, types, owners, onDone }: { init: Form; types: ShiftType[]; owners: Member[]; onDone: () => void }) {
  const { t } = useTranslation()
  const [f, setF] = useState<Form>(init)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const kinds = f.for_role === 'staff' ? STAFF_KINDS : OWNER_KINDS
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

  const translate = async () => {
    if (!f.title_th.trim()) return
    const r = await autoTranslate([f.title_th], 'text')
    if (r) setF((p) => ({ ...p, title_en: r.en[0] || p.title_en, title_my: r.my[0] || p.title_my }))
  }
  const save = async () => {
    if (!f.title_th.trim()) { setMsg({ ok: false, text: t('duty.need_title') }); return }
    setBusy(true)
    const row = { title_th: f.title_th.trim(), title_en: f.title_en.trim() || null, title_my: f.title_my.trim() || null, for_role: f.for_role,
      shift_codes: f.for_role === 'staff' ? f.shift_codes : [], owner_id: f.for_role === 'owner' ? f.owner_id || null : null,
      check_kind: f.check_kind, required: f.for_role === 'staff' && f.required, weekdays: f.weekdays, due_time: f.due_time || null,
      allow_na: f.allow_na, active: f.active, updated_at: new Date().toISOString() }
    let error
    if (f.id) ({ error } = await sb.from('duties').update(row).eq('id', f.id))
    else {
      const { data: mx } = await sb.from('duties').select('sort').order('sort', { ascending: false }).limit(1)
      ;({ error } = await sb.from('duties').insert({ ...row, sort: (((mx as { sort: number }[]) ?? [])[0]?.sort ?? 0) + 1 }))
    }
    setBusy(false)
    if (error) setMsg({ ok: false, text: t('common.save_failed') })
    else onDone()
  }

  return (
    <div className="flex flex-col gap-3 rounded-2xl border-[1.5px] border-amber bg-white p-3.5">
      <Field label={t('duty.f_title')}>
        <input className={inputCls} value={f.title_th} onChange={(e) => setF({ ...f, title_th: e.target.value })} onBlur={() => { if (!f.title_en && !f.title_my) translate() }} />
      </Field>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-muted">{t('duty.f_langs')}</summary>
        <div className="flex flex-col gap-2">
          <Field label="English"><input className={inputCls} value={f.title_en} onChange={(e) => setF({ ...f, title_en: e.target.value })} /></Field>
          <Field label="မြန်မာ"><input className={inputCls} value={f.title_my} onChange={(e) => setF({ ...f, title_my: e.target.value })} /></Field>
          <Button small onClick={translate}>{t('duty.f_retranslate')}</Button>
        </div>
      </details>

      {f.for_role === 'staff' ? (
        <Field label={t('duty.f_shifts')} hint={t('duty.f_shifts_hint')}>
          <div className="flex flex-wrap gap-1.5">
            {types.map((x) => <button key={x.code} type="button" aria-pressed={f.shift_codes.includes(x.code)} className={chip(f.shift_codes.includes(x.code))}
              onClick={() => setF({ ...f, shift_codes: toggle(f.shift_codes, x.code) })}>{t('clock.shift')} {x.code}</button>)}
          </div>
        </Field>
      ) : (
        <Field label={t('duty.f_owner')} hint={t('duty.f_owner_hint')}>
          <select className={inputCls} value={f.owner_id} onChange={(e) => setF({ ...f, owner_id: e.target.value })}>
            <option value="">–</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
          </select>
        </Field>
      )}

      <Field label={t('duty.f_kind')} hint={t(`duty.k_${f.check_kind}_hint`)}>
        <select className={inputCls} value={f.check_kind} onChange={(e) => setF({ ...f, check_kind: e.target.value as CheckKind })}>
          {kinds.map((k) => <option key={k} value={k}>{t(`duty.k_${k}`)}</option>)}
        </select>
      </Field>

      <Field label={t('duty.f_days')} hint={t('duty.f_days_hint')}>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((d) => <button key={d} type="button" aria-pressed={f.weekdays.includes(d)} className={chip(f.weekdays.includes(d)) + ' min-w-11'}
            onClick={() => setF({ ...f, weekdays: toggle(f.weekdays, d) })}>{t(`duty.d${d}`)}</button>)}
        </div>
      </Field>
      <Field label={t('duty.f_due')} hint={t('duty.f_due_hint')}>
        <input type="time" className={inputCls} value={f.due_time} onChange={(e) => setF({ ...f, due_time: e.target.value })} />
      </Field>

      {f.for_role === 'staff' && (
        <label className="flex min-h-11 items-start gap-2.5 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 accent-amberink" checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} />
          <span className="flex flex-col"><b>{t('duty.f_required')}</b><span className="text-xs text-muted">{t('duty.f_required_hint')}</span></span></label>
      )}
      <label className="flex min-h-11 items-start gap-2.5 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 accent-amberink" checked={f.allow_na} onChange={(e) => setF({ ...f, allow_na: e.target.checked })} />
        <span className="flex flex-col"><b>{t('duty.f_na')}</b><span className="text-xs text-muted">{t('duty.f_na_hint')}</span></span></label>
      {f.id && (
        <label className="flex min-h-11 items-center gap-2.5 text-sm"><input type="checkbox" className="h-5 w-5 accent-amberink" checked={!f.active} onChange={(e) => setF({ ...f, active: !e.target.checked })} />{t('duty.f_off')}</label>
      )}
      <Msg msg={msg} />
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onDone}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={save}>{t('common.save')}</Button>
      </div>
    </div>
  )
}

/** ตั้งค่าหน้าที่ (เจ้าของ) */
export function DutySetup() {
  const { t } = useTranslation()
  const [role, setRole] = useState<'staff' | 'owner'>('staff')
  const [list, setList] = useState<Duty[] | null>(null)
  const [types, setTypes] = useState<ShiftType[]>([])
  const [owners, setOwners] = useState<Member[]>([])
  const [edit, setEdit] = useState<Form | null>(null)
  const [showOff, setShowOff] = useState(false)

  const load = useCallback(async () => {
    const [{ data }, ty, mem] = await Promise.all([sb.from('duties').select('*').order('sort'), loadShiftTypes(), loadMembers()])
    setList((data as Duty[]) ?? []); setTypes(ty); setOwners(mem.filter((m) => m.role === 'owner'))
  }, [])
  useEffect(() => { load() }, [load])

  if (!list) return <Page title={t('duty.setup_title')} back="/more"><Loading /></Page>
  const mine = list.filter((d) => d.for_role === role && (showOff || d.active))
  const groups: { key: string; label: string; items: Duty[] }[] = role === 'staff'
    ? [{ key: '*', label: t('duty.g_all_shifts'), items: mine.filter((d) => !d.shift_codes.length) },
       ...types.map((x) => ({ key: x.code, label: `${t('clock.shift')} ${x.code} · ${x.start_time.slice(0, 5)}–${x.end_time.slice(0, 5)}`, items: mine.filter((d) => d.shift_codes.includes(x.code)) }))]
    : [...owners.map((o) => ({ key: o.id, label: o.display_name, items: mine.filter((d) => d.owner_id === o.id) })),
       { key: '-', label: t('duty.g_unassigned'), items: mine.filter((d) => !d.owner_id) }]
  const days = (d: Duty) => (d.weekdays.length ? DAYS.filter((x) => d.weekdays.includes(x)).map((x) => t(`duty.d${x}`)).join(' ') : t('duty.every_day'))
  const toForm = (d: Duty): Form => ({ id: d.id, title_th: d.title_th, title_en: d.title_en ?? '', title_my: d.title_my ?? '', for_role: d.for_role, shift_codes: d.shift_codes,
    owner_id: d.owner_id ?? '', check_kind: d.check_kind, required: d.required, weekdays: d.weekdays, due_time: d.due_time?.slice(0, 5) ?? '', allow_na: d.allow_na, active: d.active })

  return (
    <Page title={t('duty.setup_title')} back="/more" right={<Link to="/duties/report" className="flex min-h-11 items-center text-sm font-semibold underline">{t('duty.report')}</Link>}>
      <Seg label={t('duty.setup_title')} value={role} onChange={(v) => { setRole(v); setEdit(null) }} options={[{ value: 'staff', label: t('duty.for_staff') }, { value: 'owner', label: t('duty.for_owner') }]} />
      <span className="text-xs text-muted">{t(role === 'staff' ? 'duty.setup_staff_hint' : 'duty.setup_owner_hint')}</span>
      {edit && !edit.id && <DutyForm init={edit} types={types} owners={owners} onDone={() => { setEdit(null); load() }} />}
      {!edit && <Button variant="primary" onClick={() => setEdit(blank(role))}>+ {t('duty.add')}</Button>}
      {groups.filter((g) => g.items.length || g.key !== '-').map((g) => (
        <Card key={g.key}>
          <Row><span className="text-[15px] font-bold">{g.label}</span><Pill>{g.items.length}</Pill></Row>
          {g.key === '-' && g.items.length > 0 && <span className="text-xs text-amberink">{t('duty.unassigned_hint')}</span>}
          {!g.items.length && <span className="text-sm text-muted">{t('duty.none')}</span>}
          {g.items.map((d) => edit?.id === d.id
            ? <DutyForm key={d.id} init={edit} types={types} owners={owners} onDone={() => { setEdit(null); load() }} />
            : (
              <button key={d.id} type="button" onClick={() => setEdit(toForm(d))} className={`flex min-h-11 flex-col gap-1 rounded-xl px-3 py-2 text-left ${d.active ? 'bg-field' : 'bg-sand opacity-60'}`}>
                <span className="text-sm font-semibold">{dutyTitle(d)}</span>
                <span className="flex flex-wrap gap-1.5">
                  {d.required && <Pill tone="bad">{t('duty.required')}</Pill>}
                  <Pill>{t(`duty.k_${d.check_kind}`)}</Pill>
                  <Pill>{days(d)}</Pill>
                  {d.due_time && <Pill>{t('duty.by_time', { time: d.due_time.slice(0, 5) })}</Pill>}
                  {d.allow_na && <Pill>{t('duty.na')}</Pill>}
                  {!d.active && <Pill tone="warn">{t('duty.off')}</Pill>}
                </span>
              </button>
            ))}
        </Card>
      ))}
      <label className="flex min-h-11 items-center gap-2 text-sm text-muted"><input type="checkbox" className="h-5 w-5 accent-amberink" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />{t('duty.show_off')}</label>
    </Page>
  )
}

interface SessRow { profile_id: string; work_date: string; shift_codes: string[]; items: { duty_id: string; title: string; required: boolean; status: string }[] }
interface LogRow { duty_id: string; work_date: string; status: string; reason: string | null; photo_path: string | null; profile_id: string }
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null)
const tone = (p: number | null) => (p == null ? 'mute' : p >= 90 ? 'ok' : p >= 70 ? 'warn' : 'bad') as 'ok' | 'warn' | 'bad' | 'mute'

/** สรุป % ทำครบ: พนักงาน 14 วัน / เจ้าของรายเดือน */
export function DutyReport() {
  const { t } = useTranslation()
  const [view, setView] = useState<'staff' | 'owner'>('staff')
  const [month, setMonth] = useState(ymd().slice(0, 7))
  const [names, setNames] = useState<Record<string, string>>({})
  const [sess, setSess] = useState<SessRow[] | null>(null)
  const [cants, setCants] = useState<LogRow[]>([])
  const [owner, setOwner] = useState<{ duties: Duty[]; logs: LogRow[] } | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => { loadMembers().then((m) => setNames(Object.fromEntries(m.map((x) => [x.id, x.display_name])))) }, [])
  useEffect(() => {
    if (view !== 'staff') return
    const from = addDays(ymd(), -13)
    Promise.all([
      sb.from('duty_sessions').select('profile_id, work_date, shift_codes, items').gte('work_date', from).order('work_date'),
      sb.from('duty_logs').select('*').or('status.eq.cant,photo_path.not.is.null').gte('work_date', from).order('created_at', { ascending: false }),
    ]).then(([a, b]) => { setSess((a.data as SessRow[]) ?? []); setCants((b.data as LogRow[]) ?? []) })
  }, [view])
  useEffect(() => {
    if (view !== 'owner') return
    const from = `${month}-01`, to = addDays(from, 32).slice(0, 7) + '-01'
    Promise.all([
      sb.from('duties').select('*').eq('for_role', 'owner').not('owner_id', 'is', null),
      sb.from('duty_logs').select('*').gte('work_date', from).lt('work_date', to),
    ]).then(([a, b]) => setOwner({ duties: (a.data as Duty[]) ?? [], logs: (b.data as LogRow[]) ?? [] }))
  }, [view, month])

  const staff = useMemo(() => {
    const by = new Map<string, { shifts: number; req: number; reqDone: number; all: number; allDone: number; cant: number; missed: Map<string, number> }>()
    for (const s of sess ?? []) {
      const r = by.get(s.profile_id) ?? { shifts: 0, req: 0, reqDone: 0, all: 0, allDone: 0, cant: 0, missed: new Map() }
      r.shifts++
      for (const it of s.items) {
        if (it.status === 'na') continue
        r.all++; if (it.status === 'done') r.allDone++
        if (it.required) { r.req++; if (it.status === 'done') r.reqDone++ }
        if (it.status === 'cant') r.cant++
        if (it.status === 'missed' || it.status === 'cant') r.missed.set(it.title, (r.missed.get(it.title) ?? 0) + 1)
      }
      by.set(s.profile_id, r)
    }
    return [...by.entries()].map(([id, r]) => ({ id, ...r, p: pct(r.allDone, r.all), pr: pct(r.reqDone, r.req) })).sort((a, b) => (a.p ?? 0) - (b.p ?? 0))
  }, [sess])

  const owners = useMemo(() => {
    if (!owner) return []
    const today = ymd(), first = `${month}-01`
    const out = new Map<string, { exp: number; done: number; rows: { title: string; exp: number; done: number }[] }>()
    for (const d of owner.duties) {
      const start = d.created_at.slice(0, 10) > first ? d.created_at.slice(0, 10) : first
      let exp = 0, done = 0
      for (let day = start; day.slice(0, 7) === month && day <= today; day = addDays(day, 1)) {
        if (!onDay(d, day)) continue
        const logs = owner.logs.filter((l) => l.duty_id === d.id && l.work_date === day)
        if (logs.some((l) => l.status === 'na')) continue
        exp++
        if (logs.some((l) => l.status === 'done')) done++
      }
      if (!exp) continue
      const r = out.get(d.owner_id!) ?? { exp: 0, done: 0, rows: [] }
      r.exp += exp; r.done += done; r.rows.push({ title: dutyTitle(d), exp, done })
      out.set(d.owner_id!, r)
    }
    return [...out.entries()].map(([id, r]) => ({ id, ...r, p: pct(r.done, r.exp) }))
  }, [owner, month])

  return (
    <Page title={t('duty.report')} back="/duties">
      <Seg label={t('duty.report')} value={view} onChange={setView} options={[{ value: 'staff', label: t('duty.r_staff') }, { value: 'owner', label: t('duty.r_owner') }]} />
      {view === 'staff' && (!sess ? <Loading /> : !staff.length ? <Empty>{t('duty.r_empty')}</Empty> : (
        <>
          <span className="text-xs text-muted">{t('duty.r_staff_hint')}</span>
          {staff.map((r) => (
            <Card key={r.id}>
              <button type="button" className="flex min-h-11 flex-col gap-1 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
                <Row className="w-full"><b className="text-[15px]">{names[r.id] ?? '–'}</b><Pill tone={tone(r.p)}>{r.p ?? '–'}%</Pill></Row>
                <span className="text-xs text-muted">{t('duty.r_line', { n: r.shifts, req: r.pr ?? '–', cant: r.cant })}</span>
              </button>
              {open === r.id && (
                <div className="flex flex-col gap-1.5 border-t border-line pt-2">
                  {[...r.missed.entries()].sort((a, b) => b[1] - a[1]).map(([title, n]) => <Row key={title} className="text-sm"><span>{title}</span><Pill tone="warn">{t('duty.r_missed', { n })}</Pill></Row>)}
                  {!r.missed.size && <span className="text-sm text-tealink">{t('duty.r_perfect')}</span>}
                  {cants.filter((c) => c.profile_id === r.id && c.status === 'cant').slice(0, 5).map((c, i) => <span key={i} className="text-xs text-muted">{c.work_date} · {t('duty.cant_done')}: {c.reason}</span>)}
                  {cants.filter((c) => c.profile_id === r.id && c.photo_path).slice(0, 6).map((c, i) => (
                    <button key={'p' + i} type="button" className="flex min-h-11 items-center text-sm font-semibold underline"
                      onClick={async () => { const u = await photoUrl(c.photo_path); if (u) window.open(u, '_blank', 'noopener') }}>{t('duty.r_photo', { date: c.work_date })}</button>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </>
      ))}
      {view === 'owner' && (
        <>
          <Field label={t('duty.r_month')}><input type="month" className={inputCls} value={month} max={ymd().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
          <span className="text-xs text-muted">{t('duty.r_owner_hint')}</span>
          {!owner ? <Loading /> : !owners.length ? <Empty>{t('duty.r_empty')}</Empty> : owners.map((r) => (
            <Card key={r.id}>
              <Row><b className="text-[15px]">{names[r.id] ?? '–'}</b><Pill tone={tone(r.p)}>{r.p ?? '–'}%</Pill></Row>
              {r.rows.map((x) => <Row key={x.title} className="text-sm"><span>{x.title}</span><span className="text-muted">{x.done}/{x.exp}</span></Row>)}
            </Card>
          ))}
        </>
      )}
    </Page>
  )
}
