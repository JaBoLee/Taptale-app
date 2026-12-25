import { useState, type ReactNode } from 'react'
import { Pill } from './ui'

/** หัวข้อพับได้: เห็นชื่อ จำนวน ยอดรวม · แตะเพื่อเปิด (ซ่อนด้วย hidden ค่าที่กรอกค้างไว้ไม่หาย) */
export function Group({ title, n, total, tone, initial, children }: { title: string; n?: number; total?: string; tone?: 'bad' | 'warn'; initial?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!!initial)
  const bg = tone === 'bad' ? 'bg-badbg' : tone === 'warn' ? 'bg-amberbg' : 'bg-white shadow-[0_1px_0_var(--color-line)]'
  return (
    <section className={`rounded-[18px] px-4 py-2 ${bg}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center gap-2 text-left">
        <span className="min-w-0 flex-1 text-[15px] font-bold">{title}</span>
        {total && <span className="shrink-0 text-sm font-semibold tabular-nums">{total}</span>}
        {n != null && <Pill tone={tone === 'bad' ? 'bad' : 'warn'}>{n}</Pill>}
        <span aria-hidden="true" className="w-4 shrink-0 text-center text-muted">{open ? '▴' : '▾'}</span>
      </button>
      <div hidden={!open} className="flex flex-col gap-2.5 pb-2 pt-1">{children}</div>
    </section>
  )
}
