import { useState } from 'react'
import { parseCashAmount, typeCashAmount } from '../../domain/cash/cashAmount'
import { cashSessionLabel } from '../../domain/cash/format'
import type { CashSession } from '../../domain/cash/types'
import { formatMoney } from '../../domain/money'
import { failure, success } from '../../native/haptics'
import { openCash } from '../../state/cashSession'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'
import { AmountDisplay, Keypad, Notice } from './parts'

interface Props {
  /** Fondo propuesto (restante del último cierre); null = no se conoce o queda "a definir". */
  suggested: number | null
  /** Cierre anterior sin confirmar: el fondo queda "a definir". */
  pendingClosing: CashSession | null
  busy: boolean
  offline: boolean
}

function hint(input: string, suggested: number | null, pending: CashSession | null): string {
  if (input) return 'La caja se abre con este monto.'
  if (pending) return `Se completa al confirmar el cierre pendiente de ${cashSessionLabel(pending)}. También podés escribir un monto.`
  if (suggested === null) return 'Se toma lo que quedó en el último cierre. También podés escribir un monto.'
  return 'Es lo que quedó en el último cierre. Si en el cajón hay otra cosa, escribí el monto.'
}

/** «Abrir caja» (R2, flujo 1): confirmar o corregir el fondo inicial con el teclado numérico. */
export function OpenCashFlow({ suggested, pendingClosing, busy, offline }: Props) {
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  const proposed = pendingClosing ? null : suggested
  const typed = parseCashAmount(input)

  const submit = async () => {
    if (typed === null) {
      setError('Revisá el importe: no es válido.')
      failure()
      return
    }
    setError(null)
    const r = await openCash({ kind: 'MANUAL', ...(typed !== undefined ? { openingAmount: typed } : {}) })
    if (!r.ok) {
      setError(r.error)
      failure()
      return
    }
    success()
    toast(r.queued ? 'Caja abierta. Se sube cuando vuelva la conexión.' : 'Caja abierta', 'success')
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold">Abrir caja</h1>
        <p className="text-slate-600">Contá el efectivo con el que arrancás.</p>
      </div>
      <AmountDisplay
        label="Fondo inicial"
        input={input}
        placeholder={proposed !== null ? formatMoney(proposed) : 'A definir'}
        muted={!input}
      />
      <p className="text-center text-sm text-slate-500">{hint(input, suggested, pendingClosing)}</p>
      {offline && <Notice tone="warning">Sin conexión: la caja se abre en el celular y se sube sola cuando vuelva la señal.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <Keypad onKey={k => setInput(v => typeCashAmount(v, k))} disabled={busy} />
      <Button big onClick={() => void submit()} disabled={busy}>
        {busy
          ? 'Abriendo…'
          : typed !== undefined && typed !== null
            ? `Abrir caja con ${formatMoney(typed)}`
            : proposed !== null
              ? `Abrir caja con ${formatMoney(proposed)}`
              : 'Abrir caja'}
      </Button>
    </div>
  )
}
