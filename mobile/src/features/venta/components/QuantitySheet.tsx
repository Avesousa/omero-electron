import { Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import { formatMoney } from '../../../domain/money'
import { lineTotal } from '../../../domain/quantity'
import { tap } from '../../../native/haptics'
import { Button } from '../../../ui/Button'
import { toast } from '../../../ui/Toast'
import { numberInputKey, numberInputValue } from '../numberInput'
import { useHardwareKeys } from '../useHardwareKeys'
import { NumberPad } from './NumberPad'
import { Sheet } from './Sheet'

const OPTS = { decimals: 0, maxInteger: 4 }

/**
 * Cantidad de unidades: para cambiar una línea del carrito o agregar varias desde la lista.
 * Arranca con `initial`; el primer número tipeado lo reemplaza.
 */
export function QuantitySheet({ title, subtitle, unitPrice, initial, confirmLabel, onConfirm, onRemove, onClose }: {
  title: string
  subtitle?: string
  unitPrice: number
  initial: number
  confirmLabel(quantity: number): string
  /** Devuelve false si no se pudo (p. ej. falta stock): la hoja queda abierta. */
  onConfirm(quantity: number): boolean
  onRemove?(): void
  onClose(): void
}) {
  // Un solo estado: varias teclas seguidas de un teclado físico no deben leer un `fresh` viejo.
  const [{ input, fresh }, setEntry] = useState({ input: String(initial), fresh: true })
  const quantity = numberInputValue(input)

  const key = (k: string) => {
    if (k === 'Enter' || k === '+') {
      if (quantity && onConfirm(quantity)) onClose()
      return
    }
    if (k === 'Escape') return onClose()
    setEntry(prev => ({
      input: numberInputKey(prev.fresh && /^\d+$/.test(k) ? '' : prev.input, k, OPTS),
      fresh: false,
    }))
  }
  const step = (delta: number) => {
    tap()
    setEntry(prev => ({ input: String(Math.max(1, (numberInputValue(prev.input) ?? 0) + delta)), fresh: false }))
  }
  useHardwareKeys({ onKey: key, onScan: () => toast('Cerrá la cantidad antes de escanear', 'error') })

  return (
    <Sheet title={title} subtitle={subtitle} onClose={onClose}>
      <div className="mb-3 flex items-center gap-3">
        <StepButton label="Uno menos" onPress={() => step(-1)} icon={<Minus size={24} />} />
        <div className="flex-1 rounded-2xl bg-slate-100 py-2 text-center">
          <p className={`text-4xl font-bold tabular-nums ${fresh ? 'text-slate-400' : ''}`}>{input || '0'}</p>
          <p className="text-sm font-semibold text-brand tabular-nums">{formatMoney(lineTotal(quantity ?? 0, unitPrice))}</p>
        </div>
        <StepButton label="Uno más" onPress={() => step(1)} icon={<Plus size={24} />} />
      </div>
      <NumberPad onKey={key} extra="00" />
      <div className="mt-3 flex gap-2">
        {onRemove && (
          <Button
            variant="secondary"
            big
            className="text-red-600"
            onClick={() => {
              onRemove()
              onClose()
            }}
          >
            Quitar
          </Button>
        )}
        <Button big className="flex-1" disabled={!quantity} onClick={() => key('Enter')}>
          {quantity ? confirmLabel(quantity) : 'Ingresá la cantidad'}
        </Button>
      </div>
    </Sheet>
  )
}

function StepButton({ label, icon, onPress }: { label: string; icon: React.ReactNode; onPress(): void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onPress}
      className="flex size-14 items-center justify-center rounded-2xl bg-slate-200 text-slate-700 active:scale-95 active:bg-slate-300"
    >
      {icon}
    </button>
  )
}
