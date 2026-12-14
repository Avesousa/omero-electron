import { X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { tap } from '../../../native/haptics'

/** Hoja que sube desde abajo (como en las apps nativas). Tocar el fondo la cierra. */
export function Sheet({ title, subtitle, onClose, children }: {
  title: string
  subtitle?: ReactNode
  onClose(): void
  children: ReactNode
}) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [])

  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <div
        className={`absolute inset-0 bg-black/40 transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`}
        onClick={onClose}
      />
      <div
        className={`safe-bottom relative max-h-[92%] overflow-y-auto rounded-t-3xl bg-white px-4 pt-2 pb-4 shadow-2xl transition-transform duration-200 ease-out ${shown ? 'translate-y-0' : 'translate-y-full'}`}
      >
        <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-slate-300" />
        <div className="mb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold">{title}</h2>
            {subtitle && <div className="text-sm text-slate-500">{subtitle}</div>}
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={() => {
              tap()
              onClose()
            }}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600 active:bg-slate-200"
          >
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
