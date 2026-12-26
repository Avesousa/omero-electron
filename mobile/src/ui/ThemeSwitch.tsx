import clsx from 'clsx'
import { Moon, Smartphone, Sun } from 'lucide-react'
import { tap } from '../native/haptics'
import { useTheme, type ThemeChoice } from '../state/theme'

const OPTIONS: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Como el celular', icon: Smartphone },
  { value: 'light', label: 'Claro', icon: Sun },
  { value: 'dark', label: 'Oscuro', icon: Moon },
]

/** Elegir claro, oscuro o igual que el celular. `compact` muestra solo los íconos (para el login). */
export function ThemeSwitch({ compact = false }: { compact?: boolean }) {
  const { choice, setChoice } = useTheme()
  return (
    <div
      role="radiogroup"
      aria-label="Tema de la app"
      className={clsx('inline-flex rounded-full bg-muted p-1 ring-1 ring-line', !compact && 'w-full')}
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const on = choice === value
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={label}
            onClick={() => {
              tap()
              setChoice(value)
            }}
            className={clsx(
              'flex items-center justify-center gap-1.5 rounded-full font-medium transition',
              compact ? 'size-9' : 'min-h-10 flex-1 px-2 text-sm',
              on ? 'bg-surface text-ink shadow-card' : 'text-ink-3 active:text-ink',
            )}
          >
            <Icon size={compact ? 18 : 16} />
            {!compact && <span className="truncate">{label}</span>}
          </button>
        )
      })}
    </div>
  )
}
