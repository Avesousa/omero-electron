import { Delete, Loader2, Plus, ScanBarcode, Trash2, X } from 'lucide-react'
import type { KeypadState } from '../keypad'
import { PadKey } from './PadKey'
import { useTyping } from '../../../ui/useTyping'

/** Visor del código (o de la cantidad, con ×) y el botón de la cámara. */
export function CodeDisplay({ state, scanning, onScan }: { state: KeypadState; scanning: boolean; onScan(): void }) {
  const quantity = state.mode === 'quantity'
  return (
    <div className="flex gap-2">
      <div
        className={`flex h-16 min-w-0 flex-1 flex-col justify-center rounded-2xl px-4 ${quantity ? 'bg-warn-soft ring-2 ring-warn/40' : 'bg-muted'}`}
        aria-live="polite"
      >
        <span className="truncate text-xs font-medium text-ink-3">
          {quantity ? `Cantidad de ${state.target?.name ?? ''} · + para confirmar` : 'Código'}
        </span>
        <span className={`truncate text-right text-3xl font-bold tabular-nums ${state.input ? 'text-ink' : 'text-ink-4'}`}>
          {quantity ? `× ${state.input || '1'}` : state.input || '—'}
        </span>
      </div>
      <button
        type="button"
        onClick={onScan}
        disabled={scanning}
        aria-label="Escanear con la cámara"
        className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-inverse text-on-inverse active:scale-95 disabled:opacity-60"
      >
        {scanning ? <Loader2 size={28} className="animate-spin" /> : <ScanBarcode size={30} />}
      </button>
    </div>
  )
}

/**
 * Teclado de la venta. Cada tecla manda la tecla lógica del escritorio: × = `*`, quitar último = `-`.
 *   7 8 9 ⌫ / 4 5 6 × / 1 2 3 quitar / 00 0 000 +
 */
export function SaleKeypad({ onKey }: { onKey(key: string): void }) {
  const d = (k: string) => <PadKey key={k} label={k} onPress={() => onKey(k)} />
  if (useTyping()) return null
  return (
    <div className="grid grid-cols-4 gap-2">
      {d('7')}
      {d('8')}
      {d('9')}
      <PadKey label={<Delete size={24} />} ariaLabel="Borrar" tone="action" onPress={() => onKey('Backspace')} />
      {d('4')}
      {d('5')}
      {d('6')}
      <PadKey label={<X size={26} strokeWidth={2.5} />} ariaLabel="Cantidad del último producto" tone="action" onPress={() => onKey('*')} />
      {d('1')}
      {d('2')}
      {d('3')}
      <PadKey label={<Trash2 size={22} />} ariaLabel="Quitar el último producto" tone="danger" onPress={() => onKey('-')} />
      <PadKey label="00" className="text-xl" onPress={() => onKey('00')} />
      {d('0')}
      <PadKey label="000" className="text-lg" ariaLabel="000, precio libre" onPress={() => onKey('000')} />
      <PadKey label={<Plus size={28} strokeWidth={3} />} ariaLabel="Agregar" tone="brand" onPress={() => onKey('+')} />
    </div>
  )
}
