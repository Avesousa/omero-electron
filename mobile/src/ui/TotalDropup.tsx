import clsx from 'clsx'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { tap } from '../native/haptics'
import { Button } from './Button'

/**
 * Barra fija abajo con el total, cuántos ítems hay y el botón para seguir. La flecha la sube y muestra todo el detalle,
 * con el mismo botón a todo el ancho. Así la pantalla no crece ni se scrollea a medida que se agregan cosas.
 */
export function TotalDropup({
  total,
  count,
  title,
  cta,
  onCta,
  ctaDisabled,
  ctaStyle,
  empty,
  embedded,
  expandable = true,
  totalTone,
  children,
}: {
  /** Total ya formateado. */
  total: string
  /** Ej. "3 gastos cargados". */
  count: string
  /** Título del detalle desplegado. */
  title?: string
  cta: string
  onCta(): void
  ctaDisabled?: boolean
  ctaStyle?: React.CSSProperties
  /** Qué mostrar en el detalle si no hay nada cargado. */
  empty?: ReactNode
  /** false = solo la barra, sin flecha ni detalle. */
  expandable?: boolean
  /** Color del total (ej. un restante negativo). */
  totalTone?: 'danger'
  /** Dentro de otro panel (ej. debajo del teclado de la venta): sin borde ni sombra propios. */
  embedded?: boolean
  /** El detalle (lista de lo cargado). */
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!open) return setShown(false)
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [open])

  const toggle = () => {
    tap()
    setOpen(o => !o)
  }
  const go = () => {
    setOpen(false)
    onCta()
  }

  const figure = (
    <>
      <div className={clsx('truncate text-2xl leading-tight font-extrabold tabular-nums', totalTone === 'danger' && 'text-danger')}>{total}</div>
      <div className="truncate text-xs font-medium text-ink-3">{count}</div>
    </>
  )

  return (
    <>
      <div
        className={clsx(
          'relative z-20 shrink-0 bg-surface',
          embedded ? 'pt-1' : 'safe-bottom rounded-t-3xl px-3 pt-2 pb-3 shadow-[0_-6px_24px_rgb(0_0_0/0.12)] ring-1 ring-line',
        )}
      >
        {expandable && (
          <button
            type="button"
            onClick={toggle}
            aria-label="Ver el detalle"
            aria-expanded={open}
            className="mx-auto mb-1 flex h-6 w-16 items-center justify-center rounded-full text-ink-3 active:bg-muted"
          >
            <ChevronUp size={20} />
          </button>
        )}
        <div className="flex items-center gap-3">
          {expandable ? (
            <button type="button" onClick={toggle} className="min-w-0 flex-1 rounded-2xl px-1 text-left active:bg-muted">
              {figure}
            </button>
          ) : (
            <div className="min-w-0 flex-1 px-1">{figure}</div>
          )}
          <Button big disabled={ctaDisabled} onClick={go} style={ctaStyle} className="shrink-0 px-6">
            {cta}
          </Button>
        </div>
      </div>

      {open && expandable && (
        <div className="fixed inset-0 z-40 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={title ?? count}>
          <div
            className={clsx('absolute inset-0 bg-black/40 transition-opacity duration-200', shown ? 'opacity-100' : 'opacity-0')}
            onClick={toggle}
          />
          <div
            className={clsx(
              'safe-bottom relative flex max-h-[88%] flex-col rounded-t-3xl bg-surface shadow-2xl transition-transform duration-200 ease-out',
              shown ? 'translate-y-0' : 'translate-y-full',
            )}
          >
            <button
              type="button"
              onClick={toggle}
              aria-label="Cerrar el detalle"
              className="mx-auto mt-2 flex h-6 w-16 items-center justify-center rounded-full text-ink-3 active:bg-muted"
            >
              <ChevronDown size={20} />
            </button>
            <div className="flex items-baseline justify-between gap-3 px-4 pb-2">
              <h2 className="text-lg font-bold">{title ?? 'Detalle'}</h2>
              <span className="text-sm text-ink-3">{count}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto border-y border-line-soft">{children ?? empty}</div>
            <div className="p-3">
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-sm font-medium text-ink-3">Total</span>
                <span className={clsx('text-2xl font-extrabold tabular-nums', totalTone === 'danger' && 'text-danger')}>{total}</span>
              </div>
              <Button big className="w-full" disabled={ctaDisabled} onClick={go} style={ctaStyle}>
                {cta}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
