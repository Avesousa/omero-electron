import clsx from 'clsx'
import { Delete } from 'lucide-react'
import type { ReactNode } from 'react'
import { getMoneyLocale } from '../../domain/money'
import { tap } from '../../native/haptics'

/** Separador decimal de la región del negocio («,» en Argentina). */
function decimalSeparator(): string {
  try {
    return (1.5).toLocaleString(getMoneyLocale().locale).replace(/\d/g, '') || ','
  } catch {
    return ','
  }
}

/** Lo que se está tipeando («1234.5») como se lee en la región («$ 1.234,5»). */
export function displayInput(input: string): string {
  if (!input) return '$ 0'
  const [int, dec] = input.split('.')
  let grouped = int
  try {
    grouped = Number(int || '0').toLocaleString(getMoneyLocale().locale, { maximumFractionDigits: 0 })
  } catch {
    /* se muestra sin separar miles */
  }
  return `$ ${grouped}${dec !== undefined ? decimalSeparator() + dec : ''}`
}

/** Importe grande que se está cargando con el teclado. */
export function AmountDisplay({ label, input, placeholder, muted }: { label: string; input: string; placeholder?: string; muted?: boolean }) {
  return (
    <div className="rounded-3xl bg-white px-4 py-5 text-center ring-1 ring-slate-200">
      <div className="text-sm font-medium text-slate-500">{label}</div>
      <div className={clsx('mt-1 text-4xl font-extrabold tabular-nums', muted || (!input && placeholder) ? 'text-slate-400' : 'text-ink')}>
        {!input && placeholder ? placeholder : displayInput(input)}
      </div>
    </div>
  )
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'Backspace'] as const

/** Teclado numérico propio (no abre el del sistema). Las teclas son las de `typeCashAmount`. */
export function Keypad({ onKey, disabled }: { onKey: (key: string) => void; disabled?: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Teclado numérico">
      {KEYS.map(k => (
        <button
          key={k}
          type="button"
          disabled={disabled}
          aria-label={k === 'Backspace' ? 'Borrar' : k === '.' ? 'Coma decimal' : k}
          onClick={() => {
            tap()
            onKey(k)
          }}
          className="flex min-h-14 items-center justify-center rounded-2xl bg-white text-2xl font-semibold ring-1 ring-slate-200 transition active:scale-[0.97] active:bg-slate-100 disabled:opacity-40"
        >
          {k === 'Backspace' ? <Delete size={26} /> : k === '.' ? decimalSeparator() : k}
        </button>
      ))}
    </div>
  )
}

export function Row({ label, value, strong, tone }: { label: ReactNode; value: ReactNode; strong?: boolean; tone?: 'danger' | 'success' | 'muted' }) {
  return (
    <div className={clsx('flex items-baseline justify-between gap-4 py-1', strong ? 'text-lg font-bold' : 'text-base')}>
      <span className={tone === 'muted' ? 'text-slate-500' : undefined}>{label}</span>
      <span
        className={clsx(
          'tabular-nums',
          tone === 'danger' && 'text-red-600',
          tone === 'success' && 'text-brand',
          tone === 'muted' && 'text-slate-500',
        )}
      >
        {value}
      </span>
    </div>
  )
}

export function Card({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-2xl bg-white p-4 ring-1 ring-slate-200', className)}>
      {title && <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h3>}
      {children}
    </section>
  )
}

export function Figure({ label, value, note, color }: { label: string; value: string; note?: string | null; color?: string }) {
  return (
    <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
      <div className="text-sm font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-extrabold tabular-nums" style={color ? { color } : undefined}>
        {value}
      </div>
      {note && <div className="mt-1 text-sm text-slate-500">{note}</div>}
    </div>
  )
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' | 'error' }) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={clsx(
        'rounded-xl p-3 text-sm',
        tone === 'info' && 'bg-slate-100 text-slate-700',
        tone === 'warning' && 'bg-amber-50 text-amber-800',
        tone === 'error' && 'bg-red-50 text-red-700',
      )}
    >
      {children}
    </p>
  )
}
