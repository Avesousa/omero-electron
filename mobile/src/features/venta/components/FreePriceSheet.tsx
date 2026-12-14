import { useState } from 'react'
import { formatMoney } from '../../../domain/money'
import { Button } from '../../../ui/Button'
import { toast } from '../../../ui/Toast'
import { numberInputKey, numberInputValue } from '../numberInput'
import { useHardwareKeys } from '../useHardwareKeys'
import { NumberPad } from './NumberPad'
import { Sheet } from './Sheet'

const OPTS = { decimals: 2, maxInteger: 9 }

/** Código 000: producto de precio libre. Se carga el importe y entra como una línea propia. */
export function FreePriceSheet({ onConfirm, onClose }: { onConfirm(amount: number): void; onClose(): void }) {
  const [input, setInput] = useState('')
  const value = numberInputValue(input)
  const key = (k: string) => {
    if (k === 'Enter' || k === '+') {
      if (value) onConfirm(value)
      return
    }
    if (k === 'Escape' && !input) return onClose()
    setInput(prev => numberInputKey(prev, k, OPTS))
  }
  useHardwareKeys({ onKey: key, onScan: () => toast('Cargá el importe o cerrá el precio libre', 'error') })

  return (
    <Sheet title="Precio libre" subtitle="Ingresá el importe del producto" onClose={onClose}>
      <div className="mb-3 rounded-2xl bg-slate-100 px-4 py-3 text-right">
        <p className="text-4xl font-bold tabular-nums">{value ? formatMoney(value) : formatMoney(0)}</p>
        <p className="text-sm text-slate-500 tabular-nums">{input ? input.replace('.', ',') : ' '}</p>
      </div>
      <NumberPad onKey={key} extra="." />
      <Button big className="mt-3 w-full" disabled={!value} onClick={() => value && onConfirm(value)}>
        Agregar {value ? formatMoney(value) : ''}
      </Button>
    </Sheet>
  )
}
