import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sb, ymd, fmtMoney, fmtDateTime } from '../lib/db'
import { acctKeys, fetchBankTxns, getGmailToken } from '../lib/bankMail'
import { billParts, CLOSE_SALES_FROM } from '../../supabase/functions/account-sync/logic'
import { Button, Card, Empty, Msg, Row } from './ui'

interface Tx { id: string; gmail_id: string; ref_no: string | null; acct: string; occurred_at: string; kind: 'out' | 'in'; amount: number; fee: number; payee: string | null; balance_after: number | null; status: 'new' | 'posted' | 'ignored'; ledger_id: string | null }
interface Led { id: string; entry_date: string; amount: number; vendor: string | null; category: string | null; channel: string | null; paid_on: string | null }

/** เงินเข้าโดยประมาณ = ยอดคงเหลือหลังรายการนี้ + ยอดที่จ่าย − ยอดคงเหลือหลังรายการก่อนหน้า (ของบัญชีเดียวกัน) */
export function inflows(txs: Tx[]) {
  const out: { acct: string; from: string; to: string; amount: number }[] = []
  const by = new Map<string, Tx[]>()
  for (const x of txs) if (x.balance_after != null) by.set(x.acct, [...(by.get(x.acct) ?? []), x])
  by.forEach((list, acct) => {
    list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    for (let i = 1; i < list.length; i++) {
      const amount = Math.round((Number(list[i].balance_after) + Number(list[i].amount) + Number(list[i].fee) - Number(list[i - 1].balance_after)) * 100) / 100
      out.push({ acct, from: list[i - 1].occurred_at, to: list[i].occurred_at, amount })
    }
  })
  return out.sort((a, b) => b.to.localeCompare(a.to))
}

export function BankMailTab({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const [clientId, setClientId] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<string[]>([])
  const [txs, setTxs] = useState<Tx[]>([])
  const [led, setLed] = useState<Led[]>([])
  const [pos, setPos] = useState<{ sold_at: string; received: number; pay_kind: string; split: Record<string, number> | null }[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 45 * 86400000).toISOString()
    const [s1, s2, tx, lg, pb] = await Promise.all([
      sb.from('app_settings').select('value').eq('key', 'bank_mail').maybeSingle(),
      sb.from('app_settings').select('value').eq('key', 'money_accounts').maybeSingle(),
      sb.from('bank_txns').select('*').gte('occurred_at', since).order('occurred_at', { ascending: false }).limit(300),
      sb.from('ledger').select('id,entry_date,amount,vendor,category,channel,paid_on').eq('direction', 'expense').gte('entry_date', ymd(new Date(Date.now() - 90 * 86400000))).limit(2000),
      sb.from('pos_bills').select('sold_at,received,pay_kind,split,business_date').gte('sold_at', since).lt('business_date', CLOSE_SALES_FROM).limit(5000),
    ])
    // ตั้งแต่ CLOSE_SALES_FROM ยอดโอนมาจากใบปิดกะ (หลังแก้ช่องทางที่กดผิด) แทน POS
    const [{ data: cl }, { data: fx }] = await Promise.all([
      sb.from('shift_closes').select('id, closed_at, pay_qr').gte('closed_at', since).not('pay_qr', 'is', null),
      sb.from('payment_fixes').select('shift_close_id, amount, recorded_as, actual').gte('created_at', since),
    ])
    const fixes = (fx ?? []) as { shift_close_id: string | null; amount: number; recorded_as: string; actual: string }[]
    const fromCloses = ((cl ?? []) as { id: string; closed_at: string; pay_qr: number }[]).map((c) => ({
      sold_at: c.closed_at, pay_kind: 'transfer', split: null,
      received: Number(c.pay_qr) + fixes.filter((f) => f.shift_close_id === c.id).reduce((n, f) => n + (f.actual === 'qr' ? Number(f.amount) : 0) - (f.recorded_as === 'qr' ? Number(f.amount) : 0), 0),
    }))
    setClientId((s1.data as { value?: { client_id?: string } } | null)?.value?.client_id ?? '')
    setAccounts(((s2.data as { value?: string[] } | null)?.value ?? []).filter(Boolean))
    setTxs((tx.data ?? []) as Tx[]); setLed((lg.data ?? []) as Led[]); setPos([...((pb.data ?? []) as typeof pos), ...fromCloses])
  }, [])
  useEffect(() => { load() }, [load])

  const pull = async () => {
    if (!clientId) return
    setBusy(true); setMsg(null)
    try {
      const token = await getGmailToken(clientId)
      const last = txs[0]?.occurred_at
      const days = last ? Math.min(45, Math.max(3, Math.ceil((Date.now() - new Date(last).getTime()) / 86400000) + 2)) : 30
      const { txns, skipped } = await fetchBankTxns(token, acctKeys(accounts), days)
      const known = new Set(txs.map((x) => x.gmail_id))
      const fresh = txns.filter((x) => !known.has(x.gmail_id))
      if (fresh.length) {
        const { error } = await sb.from('bank_txns').upsert(fresh.map((x) => ({ ...x, kind: 'out' })), { onConflict: 'gmail_id', ignoreDuplicates: true })
        if (error) throw error
      }
      setMsg({ ok: true, text: t('bank.pulled', { n: fresh.length, s: skipped }) })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: t('bank.failed', { e: (e as Error)?.message ?? '' }) })
    }
    setBusy(false)
  }

  const hist = useMemo(() => {
    const m = new Map<string, Led>()
    for (const l of led) if (l.vendor && !m.has(l.vendor.toLowerCase())) m.set(l.vendor.toLowerCase(), l)
    return m
  }, [led])
  const matchFor = (x: Tx) => led.filter((l) => Math.abs(Number(l.amount) - Number(x.amount)) < 0.01 && (!l.channel || l.channel === 'transfer') && l.paid_on !== x.occurred_at.slice(0, 10))
  const dupFor = (x: Tx) => led.some((l) => Math.abs(Number(l.amount) - Number(x.amount)) < 0.01 && l.paid_on === x.occurred_at.slice(0, 10) && l.channel === 'transfer')

  const setStatus = async (x: Tx, status: Tx['status'], ledger_id: string | null = null) => {
    setBusy(true)
    const { error } = await sb.from('bank_txns').update({ status, ledger_id }).eq('id', x.id)
    setMsg(error ? { ok: false, text: t('common.save_failed') } : null); setBusy(false); await load(); onDone()
  }
  const link = async (x: Tx, l: Led) => {
    const { error } = await sb.from('ledger').update({ channel: 'transfer', paid_on: x.occurred_at.slice(0, 10) }).eq('id', l.id)
    if (error) { setMsg({ ok: false, text: t('common.save_failed') }); return }
    await setStatus(x, 'posted', l.id)
  }
  const create = async (x: Tx) => {
    const h = x.payee ? hist.get(x.payee.toLowerCase()) : undefined
    const hp = x.acct.startsWith('KBank ห้าง')
    const { data, error } = await sb.from('ledger').insert({
      entry_date: x.occurred_at.slice(0, 10), paid_on: x.occurred_at.slice(0, 10), direction: 'expense', amount: Number(x.amount) + Number(x.fee), category: h?.category ?? 'other', vendor: x.payee,
      description: t('bank.desc', { a: x.acct }), source: 'manual', channel: 'transfer', entity: hp ? 'hp' : 'iew', needs_check: t('bank.check'),
    }).select('id').single()
    if (error || !data) { setMsg({ ok: false, text: t('common.save_failed') }); return }
    await setStatus(x, 'posted', (data as { id: string }).id)
  }

  const fresh = txs.filter((x) => x.status === 'new')
  const flows = useMemo(() => inflows(txs).slice(0, 12), [txs])
  const posBetween = (from: string, to: string) => pos.filter((b) => b.sold_at > from && b.sold_at <= to).reduce((n, b) => n + (billParts({ received: Number(b.received), pay_kind: b.pay_kind as never, split: b.split })['transfer'] ?? 0), 0)

  return (
    <Card>
      <span className="text-[15px] font-semibold">{t('bank.title')}</span>
      <span className="text-xs text-muted">{t('bank.hint')}</span>
      {clientId === '' && <Msg msg={{ ok: false, text: t('bank.no_client') }} />}
      <Msg msg={msg} />
      <Button variant="primary" onClick={pull} disabled={busy || !clientId}>{busy ? t('bank.busy') : t('bank.pull')}</Button>

      {fresh.length === 0 ? <Empty>{t('bank.none')}</Empty> : fresh.map((x) => {
        const ms = matchFor(x)
        const h = x.payee ? hist.get(x.payee.toLowerCase()) : undefined
        return (
          <div key={x.id} className="flex flex-col gap-1.5 rounded-xl bg-field p-3 text-sm">
            <Row><b>{x.payee || '–'}</b><b className="tabular-nums">−{fmtMoney(Number(x.amount) + Number(x.fee))}</b></Row>
            <span className="text-xs text-muted">{fmtDateTime(x.occurred_at)} · {x.acct}{x.balance_after != null ? ` · ${t('bank.balance')} ${fmtMoney(Number(x.balance_after))}` : ''}</span>
            {h && <span className="text-xs text-ink2">{t('bank.guess', { c: t(`cat.${h.category ?? 'other'}`, { defaultValue: h.category ?? '' }) })}</span>}
            {dupFor(x) && <span className="text-xs font-semibold text-warn">{t('bank.dup')}</span>}
            {ms.slice(0, 3).map((l) => (
              <Button key={l.id} small onClick={() => link(x, l)} disabled={busy}>{t('bank.link', { v: l.vendor ?? '–', d: l.entry_date })}</Button>
            ))}
            <div className="grid grid-cols-2 gap-2">
              <Button small variant="primary" onClick={() => create(x)} disabled={busy}>{t('bank.create')}</Button>
              <Button small onClick={() => setStatus(x, 'ignored')} disabled={busy}>{t('bank.ignore')}</Button>
            </div>
          </div>
        )
      })}

      {flows.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-xl bg-paper p-3 text-sm tabular-nums">
          <b>{t('bank.flows')}</b>
          <span className="text-xs text-muted">{t('bank.flows_hint')}</span>
          {flows.map((f, i) => {
            const p = f.acct.startsWith('KBank ห้าง') ? posBetween(f.from, f.to) : null
            const diff = p == null ? null : f.amount - p
            return (
              <div key={i} className="flex flex-col border-t border-line pt-1.5">
                <Row><span className="text-xs">{f.acct}</span><b>+{fmtMoney(f.amount)}</b></Row>
                <span className="text-xs text-muted">{fmtDateTime(f.from)} → {fmtDateTime(f.to)}</span>
                {p != null && <span className={`text-xs ${Math.abs(diff ?? 0) <= 100 ? 'text-ok' : 'text-bad'}`}>{t('bank.vs_pos', { p: fmtMoney(p), d: `${(diff ?? 0) > 0 ? '+' : ''}${fmtMoney(diff ?? 0)}` })}</span>}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}
