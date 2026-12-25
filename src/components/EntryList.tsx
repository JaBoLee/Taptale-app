import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, fmtMoney, fmtDate } from '../lib/db'
import { entityFor, type Rule } from '../../supabase/functions/account-sync/logic'
import { Button, Card, Empty, Row, Seg, inputCls } from './ui'

export interface ListEntry { id: string; entry_date: string; direction: 'income' | 'expense'; amount: number; category: string | null; vendor: string | null; description: string | null
  source: string; channel?: string | null; doc_no?: string | null; entity?: 'hp' | 'iew' | null; invoice_to_hp?: boolean }

/** รายการเดือนนี้: ตัวกรอง + จัดกลุ่มตามวัน */
export function EntryList<T extends ListEntry>({ entries, month, cats, render }: { entries: T[]; month: string; cats: string[]; render: (e: T) => ReactNode }) {
  const { t } = useTranslation()
  const [dir, setDir] = useState<'all' | 'expense' | 'income'>('all')
  const [cat, setCat] = useState('')
  const [ent, setEnt] = useState<'' | 'hp' | 'iew'>('')
  const [find, setFind] = useState('')
  const [all, setAll] = useState(false)
  const [rules, setRules] = useState<Rule[]>([])
  useEffect(() => { sb.from('entity_rules').select('*').then(({ data }) => setRules((data as Rule[]) ?? [])) }, [])
  useEffect(() => { setAll(false) }, [month])
  // ในนามใคร: แบบเดียวกับไฟล์ส่งสำนักบัญชี
  const entOf = (e: T) => e.entity ?? (e.direction === 'expense' ? (e.invoice_to_hp ? 'hp' : 'iew') : entityFor(rules, e.channel ?? 'other', e.entry_date))
  const s = find.trim().toLowerCase()
  const hit = entries.filter((e) => (dir === 'all' || e.direction === dir) && (!cat || (e.category ?? 'other') === cat) && (!ent || entOf(e) === ent)
    && (!s || [e.vendor, e.description, e.doc_no, String(e.amount)].some((x) => x?.toLowerCase().includes(s))))
  const filtered = dir !== 'all' || !!cat || !!ent || !!s
  const shown = filtered || all ? hit : hit.slice(0, 30)
  const total = (xs: T[], d: T['direction']) => xs.reduce((n, e) => n + (e.direction === d ? e.amount : 0), 0)
  const sums = (xs: T[]) => [total(xs, 'income') ? `+${fmtMoney(total(xs, 'income'))}` : '', total(xs, 'expense') ? `−${fmtMoney(total(xs, 'expense'))}` : ''].filter(Boolean).join(' · ')
  const days = [...new Set(shown.map((e) => e.entry_date))]
  return (
    <>
      <Card>
        <Seg label={t('acct.type')} value={dir} onChange={setDir} options={[{ value: 'all', label: t('acct.f_all') }, { value: 'expense', label: t('acct.expense') }, { value: 'income', label: t('acct.income') }]} />
        <div className="grid grid-cols-2 gap-2">
          <select aria-label={t('acct.category')} className={inputCls} value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">{t('acct.f_cat')}</option>
            {cats.map((c) => <option key={c} value={c}>{t(`acct.c_${c}`)}</option>)}
          </select>
          <select aria-label={t('acct.f_ent')} className={inputCls} value={ent} onChange={(e) => setEnt(e.target.value as '' | 'hp' | 'iew')}>
            <option value="">{t('acct.f_ent')}</option>
            <option value="hp">{t('acct.ent_hp')}</option>
            <option value="iew">{t('acct.ent_iew')}</option>
          </select>
        </div>
        <input type="search" aria-label={t('acct.search')} placeholder={t('acct.search')} className={inputCls} value={find} onChange={(e) => setFind(e.target.value)} />
        {filtered && <Row className="text-ink2"><span>{t('acct.f_hit', { n: hit.length })}</span><b className="tabular-nums">{sums(hit)}</b></Row>}
      </Card>
      <Card>
        <span className="text-[15px] font-semibold">{t('acct.entries')}</span>
        {hit.length === 0 && <Empty>{t('common.none')}</Empty>}
        {days.map((d) => (
          <div key={d} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 rounded-lg bg-sand px-2.5 py-1 text-xs font-bold text-ink2"><span>{fmtDate(d)}</span><span className="tabular-nums">{sums(hit.filter((e) => e.entry_date === d))}</span></div>
            {shown.filter((e) => e.entry_date === d).map(render)}
          </div>
        ))}
        {hit.length > shown.length && <Button onClick={() => setAll(true)}>{t('acct.show_all', { n: hit.length })}</Button>}
      </Card>
    </>
  )
}
