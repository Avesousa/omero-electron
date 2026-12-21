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
        tone === 'digit' && 'bg-surface text-ink shadow-sm ring-1 ring-line active:bg-muted',
        tone === 'action' && 'bg-muted-strong text-ink-soft active:bg-muted-stronger',
        tone === 'brand' && 'bg-brand text-white active:bg-brand-dark',
        tone === 'danger' && 'bg-danger-soft text-danger ring-1 ring-danger/20 active:bg-danger-soft',
        className,
      )}
    >
      {label}
    </button>
  )
}
