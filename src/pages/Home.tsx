import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../lib/auth'
import { sb, fmtTime, ymd, pickName, fmtNum, loadShiftTypes, getPosition, shiftWindow, type ShiftType } from '../lib/db'
import { expectedGlasses, type Keg } from './Kegs'
import { useStockData, menuAvailable, needList, qtyOf } from '../lib/stock'
import LangSwitch from '../components/LangSwitch'
import InstallApp from '../components/InstallApp'
import { Button, Card, LinkButton, Msg, Pill, Row } from '../components/ui'
import StaffDuties from '../components/StaffDuties'

const tileTone = {
  teal: 'bg-tealbg text-tealink',
  amber: 'bg-amberbg text-amberink',
  bad: 'bg-badbg text-bad',
  ink: 'bg-sand text-ink',
} as const

function Tile({ to, tone, label, icon }: { to: string; tone: keyof typeof tileTone; label: string; icon: ReactNode }) {
  return (
    <Link to={to} className="flex min-h-24 flex-col gap-2.5 rounded-[18px] bg-white p-3.5 text-sm font-semibold shadow-[0_1px_0_var(--color-line)]">
      <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${tileTone[tone]}`}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
      </span>
      {label}
    </Link>
  )
}

interface Att { kind: 'in' | 'out'; at: string; distance_m: number }


function ClockCard({ onClocked }: { onClocked: () => void }) {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const [today, setToday] = useState<Att[]>([])
  const [shift, setShift] = useState<ShiftType | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(() => ((window.history.state?.usr as { closedOut?: boolean } | undefined)?.closedOut ? { ok: true, text: t('close.closed_out') } : null))
  const [unclosed, setUnclosed] = useState(false)

  const load = useCallback(async () => {
    if (!profile) return
    const start = new Date(Date.now() - 18 * 3600 * 1000).toISOString()
    const [{ data: att }, types, { data: asg }] = await Promise.all([
      sb.from('attendance').select('kind, at, distance_m').eq('profile_id', profile.id).gte('at', start).order('at'),
      loadShiftTypes(),
      sb.from('shift_assignments').select('shift_code, status').eq('profile_id', profile.id).eq('work_date', ymd()).maybeSingle(),
    ])
    setToday((att as Att[]) ?? [])
    const a = asg as { shift_code: string | null; status: string } | null
    setShift(a?.status === 'work' ? types.find((s) => s.code === a.shift_code) ?? null : null)
    // ลงเวลาออกแล้วแต่ยังไม่ได้ส่งปิดกะ → แถบเตือนให้กลับไปปิดกะ
    const atts = (att as Att[]) ?? []
    const lastAtt = atts[atts.length - 1]
    if (lastAtt?.kind === 'out') {
      const { data: sc } = await sb.from('shift_closes').select('id').eq('profile_id', profile.id).gte('created_at', new Date(new Date(lastAtt.at).getTime() - 3 * 3600e3).toISOString()).limit(1)
      setUnclosed(!sc?.length)
    } else setUnclosed(false)
  }, [profile])
  useEffect(() => { load() }, [load])

  const last = today[today.length - 1]
  const nextKind: 'in' | 'out' = last?.kind === 'in' ? 'out' : 'in'
  // มีกะวันนี้ เลยเวลาเริ่ม 15 นาทีแล้วยังไม่ลงเวลาเข้า → เตือน
  const lateIn = (() => {
    if (!shift || nextKind !== 'in') return false
    const w = shiftWindow(ymd(), shift.start_time, shift.end_time)
    const now = Date.now()
    return now > w.start.getTime() + 15 * 60e3 && now < w.end.getTime() && !today.some((a) => a.kind === 'in' && Date.parse(a.at) > w.start.getTime() - 2 * 3600e3)
  })()

  const navigate = useNavigate()
  const clock = async () => {
    setBusy(true)
    setMsg(null)
    // พนักงานกดลงเวลาออก → ไปหน้าปิดกะเสมอ (ตรวจหน้าที่บังคับ ปิดกะ แล้วลงเวลาออกที่นั่น)
    if (nextKind === 'out' && profile?.role !== 'owner') { setBusy(false); navigate('/shift-close', { state: { clockOut: true } }); return }
    try {
      const pos = await getPosition()
      const { error } = await sb.rpc('clock', { p_kind: nextKind, p_lat: pos.coords.latitude, p_lng: pos.coords.longitude })
      if (error) {
        const m = error.message.match(/outside radius: (\d+)/)
        setMsg({ ok: false, text: m ? t('clock.too_far', { m: m[1] }) : error.message.includes('location not set') ? t('clock.no_shop') : t('clock.failed') })
      } else {
        setMsg({ ok: true, text: nextKind === 'in' ? t('clock.done_in') : t('clock.done_out') })
        load(); onClocked()
      }
    } catch {
      setMsg({ ok: false, text: t('clock.no_gps') })
    }
    setBusy(false)
  }

  return (
    <Card tone="dark" className="gap-3 !rounded-[22px] !p-[18px]">
      <Row>
        <span className="text-herosub">{t('clock.today')}</span>
        <span className="rounded-full bg-ink2 px-2.5 py-0.5 text-xs font-bold text-amberbg">{shift ? `${t('clock.shift')} ${shift.code} · ${shift.start_time.slice(0, 5)}–${shift.end_time.slice(0, 5)}` : t('clock.no_shift')}</span>
      </Row>
      <span className="text-[22px] font-bold">
        {last ? (last.kind === 'in' ? t('clock.in_at', { time: fmtTime(last.at) }) : t('clock.out_at', { time: fmtTime(last.at) })) : t('clock.not_yet')}
      </span>
      {lateIn && <span className="rounded-xl bg-amber px-3.5 py-2 text-sm font-bold text-ink">{t('clock.late_in', { time: shift!.start_time.slice(0, 5) })}</span>}
      <Msg msg={msg} />
      <Button variant="primary" disabled={busy} onClick={clock}>
        {busy ? t('clock.locating') : nextKind === 'in' ? t('clock.clock_in') : t('clock.clock_out')}
      </Button>
      {unclosed && <Link to="/shift-close" className="flex min-h-11 items-center justify-between rounded-xl bg-amber px-3.5 text-sm font-bold text-ink">{t('home.unclosed')}<span aria-hidden="true">›</span></Link>}
      <span className="text-xs text-herosub">{t('clock.gps_note')}</span>
    </Card>
  )
}

export default function Home() {
  const { t } = useTranslation()
  const { profile, signOut } = useAuth()
  const { data } = useStockData()
  const [emptyKegs, setEmptyKegs] = useState(0)
  const [dutyKey, setDutyKey] = useState(0)
  const isOwner = profile?.role === 'owner' && profile.active

  useEffect(() => {
    if (!profile?.active || isOwner) return
    sb.from('kegs').select('id', { count: 'exact', head: true }).eq('status', 'empty').then(({ count }) => setEmptyKegs(count ?? 0))
  }, [profile, isOwner])

  const header = (
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-col">
        <img src={`${import.meta.env.BASE_URL ?? '/'}logo.png`} alt="Tap&Tale" width={56} height={50} className="mb-1 h-10 w-auto mix-blend-multiply" />
        <span className="text-2xl font-bold">{profile ? t('home.hello', { name: profile.display_name }) : 'Tap&Tale'}</span>
      </div>
      <LangSwitch />
    </header>
  )

  if (!profile || !profile.active) {
    return (
      <main className="mx-auto flex min-h-full max-w-md flex-col gap-4 px-4 py-5">
        {header}
        <Card>
          <span className="text-[15px] font-semibold">
            {!profile ? t('home.no_profile') : profile.approved_at ? t('home.disabled_title') : t('home.pending_title')}
          </span>
          {profile && <p className="text-sm text-muted">{profile.approved_at ? t('home.disabled_body') : t('home.pending_body')}</p>}
        </Card>
        <Button onClick={signOut}>{t('home.logout')}</Button>
      </main>
    )
  }

  // เจ้าของไม่ลงเวลา/ไม่ปิดกะ → หน้าแรกของเจ้าของคือ "วันนี้"
  if (isOwner) return <Navigate to="/owner" replace />

  const unavailable = data ? data.menus.filter((m) => m.active && !menuAvailable(data, m)) : []
  const market = data?.suppliers.find((s) => s.kind === 'market')
  const marketList = data && market ? needList(data, market.id) : []

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-3 px-4 pb-[calc(7rem+var(--badge-h,0px))] pt-5">
      {header}
      <InstallApp />
      <ClockCard onClocked={() => setDutyKey((k) => k + 1)} />
      <StaffDuties me={profile.id} refreshKey={dutyKey} />
      <KegLow />

      <Link to="/receipt" className="flex min-h-[76px] items-center gap-3.5 rounded-[18px] bg-amberbg p-4 text-ink">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-amber">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7l9-4 9 4-9 4-9-4z" /><path d="M3 7v10l9 4 9-4V7" /><path d="M12 11v10" /></svg>
        </span>
        <span className="flex min-w-0 flex-1 flex-col"><b className="text-[17px]">{t('home.q_receive')}</b><span className="text-[13px] text-amberink">{t('home.q_receive_sub')}</span></span>
        <span aria-hidden="true" className="text-2xl text-amberink">›</span>
      </Link>
      <div className="grid grid-cols-2 gap-2.5">
        <Tile to="/stock" tone="teal" label={t('home.q_count')} icon={<><path d="M9 4h6M9 4v3h6V4M6 6h12v15H6z" /><path d="M9 12l2 2 4-4" /></>} />
        <Tile to="/kegs" tone="ink" label={t('home.q_kegs')} icon={<><path d="M6 4h12l-1 16H7z" /><path d="M6.5 9h11" /></>} />
      </div>

      {unavailable.length > 0 && (
        <Card tone="bad">
          <Row><span className="text-[15px] font-semibold">{t('home.unavailable')}</span><Pill tone="bad">{unavailable.length}</Pill></Row>
          {unavailable.map((m) => <Link key={m.id} to="/recipes" className="text-sm">{pickName(m)}</Link>)}
        </Card>
      )}

      {marketList.length > 0 && (
        <Card>
          <Row><span className="text-[15px] font-bold">{t('home.market')}</span><Pill tone="warn">{marketList.length}</Pill></Row>
          {marketList.map((n) => {
            const have = data ? qtyOf(data, n.item.id) : 0
            const pct = n.item.safety_stock > 0 ? Math.min(100, Math.round((have / n.item.safety_stock) * 100)) : 0
            return (
              <div key={n.item.id} className="flex flex-col gap-1.5">
                <Row><span>{pickName(n.item)}</span><span className="font-semibold">{fmtNum(have)} / {fmtNum(n.item.safety_stock)} {n.item.count_unit}</span></Row>
                <div className="h-1.5 rounded-full bg-sand"><div className="h-1.5 rounded-full bg-amber" style={{ width: `${pct}%` }} /></div>
              </div>
            )
          })}
          <LinkButton to="/receipt?pay=drawer">{t('home.market_bought')}</LinkButton>
          <span className="text-xs text-muted">{t('home.market_hint')}</span>
        </Card>
      )}

      {emptyKegs > 0 && (
        <Link to="/kegs" className="flex min-h-12 items-center justify-between rounded-[18px] bg-tealbg p-4 text-tealink">
          <span className="text-[15px] font-semibold">{t('home.empty_kegs', { count: emptyKegs })}</span>
          <span className="text-sm font-semibold">{t('home.view')}</span>
        </Link>
      )}

    </main>
  )
}

/** ถังบนหัวจ่ายที่น่าจะใกล้หมด (ตัวนับ ≥ 90% ของแก้วที่ควรได้) → ให้ตรวจถัง ลดการลืมกด "เบียร์หมด" */
function KegLow() {
  const { t } = useTranslation()
  const [low, setLow] = useState<{ id: string; name: string; tap: number | null; pct: number }[]>([])
  useEffect(() => {
    (async () => {
      const { data: ks } = await sb.from('kegs').select('*').eq('status', 'on_tap')
      const kegs = (ks as Keg[]) ?? []
      if (!kegs.length) return
      const { data: rd } = await sb.from('keg_readings').select('keg_id, counter, created_at').in('keg_id', kegs.map((k) => k.id)).order('created_at', { ascending: false })
      const lastBy = new Map<string, number>()
      for (const r of (rd as { keg_id: string; counter: number }[]) ?? []) if (!lastBy.has(r.keg_id)) lastBy.set(r.keg_id, Number(r.counter))
      setLow(kegs.map((k) => ({ id: k.id, name: k.beer_name, tap: k.tap_no, pct: expectedGlasses(k) ? (lastBy.get(k.id) ?? 0) / expectedGlasses(k) : 0 }))
        .filter((x) => x.pct >= 0.9).map((x) => ({ ...x, pct: Math.round(x.pct * 100) })))
    })()
  }, [])
  if (!low.length) return null
  return (
    <Link to="/kegs" className="flex flex-col gap-1 rounded-[18px] bg-amberbg px-4 py-3">
      <span className="text-[15px] font-bold text-amberink">{t('kegs.low_title')} ›</span>
      {low.map((k) => <span key={k.id} className="text-sm">{k.tap ? `${t('kegs.low_tap', { n: k.tap })} · ` : ''}{k.name} · {t('kegs.low_pct', { n: k.pct })}</span>)}
      <span className="text-xs text-ink2">{t('kegs.low_hint')}</span>
    </Link>
  )
}
