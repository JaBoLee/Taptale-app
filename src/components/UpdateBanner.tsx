import { useTranslation } from 'react-i18next'
import { useRegisterSW } from 'virtual:pwa-register/react'
import '../i18n'

/** แอปที่ติดตั้งบนมือถือค้างรุ่นเก่าได้นาน: เช็ครุ่นใหม่ทุกครั้งที่กลับเข้าแอป แล้วให้กดอัปเดตเอง (ไม่รีโหลดทับข้อมูลที่กรอกค้าง) */
export default function UpdateBanner() {
  const { t } = useTranslation()
  const { needRefresh: [need], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      if (!reg) return
      const check = () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}) }
      document.addEventListener('visibilitychange', check)
      setInterval(check, 30 * 60_000)
    },
  })
  if (!need) return null
  return (
    <button type="button" onClick={() => updateServiceWorker(true)} className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.5rem)] z-30 mx-auto min-h-12 max-w-md rounded-2xl bg-ink px-4 text-sm font-bold text-white shadow-lg">
      {t('common.update_ready')}
    </button>
  )
}
