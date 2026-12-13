import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

/** ถ่าย/เลือกรูปได้หลายรูป (ใบเสร็จหลายใบ ใบปิดกะหลายหน้า) · เห็นตัวอย่างทุกรูป ลบทีละรูปได้ */
export default function PhotoPicker({ files, onChange, big, label, invalid }: { files: File[]; onChange: (f: File[]) => void; big?: boolean; label?: string; invalid?: boolean }) {
  const { t } = useTranslation()
  const [urls, setUrls] = useState<string[]>([])
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const u = files.map((f) => URL.createObjectURL(f))
    setUrls(u)
    return () => u.forEach((x) => URL.revokeObjectURL(x))
  }, [files])
  const add = (list: FileList | null) => {
    if (!list?.length) return
    onChange([...files, ...Array.from(list)])
    if (input.current) input.current.value = ''
  }
  return (
    <div className="flex flex-col gap-2">
      {files.length > 0 && (
        <div className={big ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap gap-2'}>
          {files.map((_, i) => (
            <div key={i} className={`relative overflow-hidden rounded-xl bg-ink ${big ? 'h-44' : 'h-20 w-20'}`}>
              <img src={urls[i]} alt={t('photo.n', { n: i + 1 })} className="h-full w-full object-cover" />
              <button type="button" aria-label={t('photo.remove')} onClick={() => onChange(files.filter((_, j) => j !== i))}
                className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-ink/70 text-white">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
          ))}
        </div>
      )}
      <label className={`flex min-h-11 cursor-pointer items-center justify-center rounded-xl text-sm font-semibold ${files.length ? 'border-[1.5px] border-edge bg-white text-ink' : `bg-ink text-white ${big ? 'h-40' : ''}`} ${invalid ? 'outline outline-2 outline-bad' : ''}`}>
        {files.length ? `+ ${t('photo.add_more')}` : (label ?? t('photo.add'))}
        <input ref={input} type="file" accept="image/*" multiple className="sr-only" onChange={(e) => add(e.target.files)} />
      </label>
      {files.length > 0 && <span className="text-xs text-muted">{t('photo.count', { n: files.length })}</span>}
    </div>
  )
}
