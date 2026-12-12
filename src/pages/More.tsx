import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../lib/auth'
import LangSwitch from '../components/LangSwitch'
import InstallApp from '../components/InstallApp'
import { Button, Page } from '../components/ui'

interface Item { to: string; label: string; sub?: string }

/** เพิ่มเติม: ฟังก์ชันที่ใช้ไม่บ่อย จัดเป็นกลุ่ม */
export default function More() {
  const { t } = useTranslation()
  const { profile, signOut } = useAuth()
  const owner = profile?.role === 'owner'
  const groups: { title: string; items: Item[] }[] = owner ? [
    { title: t('more.g_people'), items: [
      { to: '/users', label: t('owner.l_users'), sub: t('more.users_sub') },
      { to: '/duties', label: t('duty.setup_title'), sub: t('duty.more_sub') },
      { to: '/duties/report', label: t('duty.report'), sub: t('duty.report_sub') },
      { to: '/team', label: t('owner.l_team') },
      { to: '/payroll', label: t('owner.l_payroll') },
    ] },
    { title: t('more.g_shop'), items: [
      { to: '/kegs', label: t('nav.kegs'), sub: t('more.kegs_sub') },
      { to: '/items', label: t('owner.l_items') },
      { to: '/recipes', label: t('owner.l_menus') },
      { to: '/orders', label: t('owner.l_orders') },
      { to: '/empty-kegs', label: t('owner.l_empty') },
      { to: '/stock/waste', label: t('home.q_waste') },
    ] },
    { title: t('more.g_system'), items: [{ to: '/settings', label: t('owner.l_settings') }] },
  ] : [
    { title: t('more.g_work'), items: [
      { to: '/stock/waste', label: t('home.q_waste') },
      { to: '/recipes', label: t('nav.recipes') },
      { to: '/schedule', label: t('nav.schedule'), sub: t('more.schedule_sub') },
      { to: '/shift-close', label: t('close.title'), sub: t('more.close_sub') },
    ] },
  ]
  return (
    <Page title={t('nav.more')} right={<LangSwitch />}>
      {groups.map((g) => (
        <section key={g.title} className="flex flex-col gap-1.5">
          <h2 className="text-[13px] font-bold text-muted">{g.title}</h2>
          <div className="flex flex-col rounded-[18px] bg-white shadow-[0_1px_0_var(--color-line)]">
            {g.items.map((it) => (
              <Link key={it.to} to={it.to} className="flex min-h-[52px] items-center justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
                <span className="flex flex-col"><span className="text-[15px]">{it.label}</span>{it.sub && <span className="text-xs text-muted">{it.sub}</span>}</span>
                <span aria-hidden="true" className="text-lg text-muted">›</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
      <InstallApp />
      <Button onClick={signOut}>{t('home.logout')}</Button>
    </Page>
  )
}
