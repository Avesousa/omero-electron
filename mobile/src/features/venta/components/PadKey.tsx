import clsx from 'clsx'
import type { ReactNode } from 'react'
import { tap } from '../../../native/haptics'

type Tone = 'digit' | 'action' | 'brand' | 'danger'

/** Tecla del teclado propio: grande, responde al apoyar el dedo (sin esperar a soltarlo). */
export function PadKey({ label, onPress, tone = 'digit', ariaLabel, className, disabled }: {
  label: ReactNode
  onPress(): void
  tone?: Tone
  ariaLabel?: string
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        tap()
        onPress()
      }}
      onClick={e => {
        // Lectores de pantalla y teclado (sin puntero): el click llega sin detalle.
        if (e.detail === 0) onPress()
      }}
      className={clsx(
        'flex h-[3.25rem] select-none items-center justify-center rounded-2xl text-2xl font-semibold tabular-nums transition active:scale-[0.96] disabled:opacity-40',
        tone === 'digit' && 'bg-white text-ink shadow-sm ring-1 ring-slate-200 active:bg-slate-100',
        tone === 'action' && 'bg-slate-200 text-slate-700 active:bg-slate-300',
        tone === 'brand' && 'bg-brand text-white active:bg-brand-dark',
        tone === 'danger' && 'bg-red-50 text-red-600 ring-1 ring-red-100 active:bg-red-100',
        className,
      )}
    >
      {label}
    </button>
  )
}
