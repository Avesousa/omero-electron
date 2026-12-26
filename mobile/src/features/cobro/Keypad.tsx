import { Delete } from 'lucide-react'
import { tap } from '../../native/haptics'
import type { KeypadKey } from './checkoutSale'
import { useTyping } from '../../ui/useTyping'

const KEYS: KeypadKey[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'back']

/** Teclado numérico propio (sin el teclado del sistema). Mantener apretado ⌫ borra todo. */
export function Keypad({ onKey, dark }: { onKey(key: KeypadKey): void; dark?: boolean }) {
  if (useTyping()) return null
  return (
    <div className="grid grid-cols-3 gap-2">
      {KEYS.map(k => (
        <button
          key={k}
          type="button"
          aria-label={k === 'back' ? 'Borrar' : k === ',' ? 'Coma' : k}
          onClick={() => {
            tap()
            onKey(k)
          }}
          onContextMenu={e => {
            e.preventDefault()
            if (k === 'back') onKey('clear')
          }}
          className={
            'flex h-14 items-center justify-center rounded-2xl text-2xl font-semibold transition active:scale-[0.96] ' +
            (dark ? 'bg-white/10 text-white active:bg-white/20' : 'bg-surface text-ink ring-1 ring-line active:bg-muted')
          }
        >
          {k === 'back' ? <Delete size={26} /> : k}
        </button>
      ))}
    </div>
  )
}
