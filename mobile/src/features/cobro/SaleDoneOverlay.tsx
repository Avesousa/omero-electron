import { useEffect, useRef } from 'react'
import { formatMoney } from '../../domain/money'
import { Button } from '../../ui/Button'

/** Sin vuelto que dar, el aviso se cierra solo después de este tiempo. */
const AUTO_CLOSE_MS = 2200

/** Pantalla completa con un check animado: la venta quedó registrada. Si hay vuelto, queda hasta que se toque. */
export function SaleDoneOverlay({ total, change, onClose }: { total: number; change: number; onClose(): void }) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (change > 0) return
    const t = setTimeout(() => close.current(), AUTO_CLOSE_MS)
    return () => clearTimeout(t)
  }, [change])

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Venta cobrada"
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-canvas px-6 text-center"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <svg viewBox="0 0 52 52" className="anim-pop size-32 text-ok" aria-hidden>
        <circle cx="26" cy="26" r="25" fill="currentColor" opacity="0.15" />
        <circle cx="26" cy="26" r="20" fill="currentColor" />
        <path
          className="anim-draw"
          d="M16 27 l7 7 l14 -15"
          fill="none"
          stroke="var(--surface)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div className="anim-fade-up">
        <p className="text-3xl font-extrabold">¡Venta cobrada!</p>
        <p className="mt-1 text-lg text-ink-2 tabular-nums">{formatMoney(total)}</p>
      </div>
      {change > 0 && (
        <div className="anim-fade-up rounded-3xl bg-surface px-8 py-4 ring-1 ring-line">
          <p className="text-sm font-semibold tracking-wide text-ink-3 uppercase">Vuelto</p>
          <p className="text-5xl font-extrabold text-ok tabular-nums">{formatMoney(change)}</p>
        </div>
      )}
      <div className="anim-fade-up safe-bottom absolute inset-x-0 bottom-0 p-4">
        <Button
          big
          className="w-full"
          onClick={e => {
            e.stopPropagation()
            onClose()
          }}
        >
          Nueva venta
        </Button>
      </div>
    </div>
  )
}
