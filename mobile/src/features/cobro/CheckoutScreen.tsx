import clsx from 'clsx'
import { ChevronLeft, QrCode, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatMoney } from '../../domain/money'
import { paymentColor, paymentDescription, type PaymentMethod } from '../../domain/paymentMethods'
import { addPaymentLine, type PaymentLine } from '../../domain/payments'
import { failure, tap } from '../../native/haptics'
import { newClientId } from '../../outbox'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'
import { useCheckout } from '../venta/checkout'
import {
  amountToKeypad,
  computeChange,
  isCovered,
  keypadAmount,
  pressKey,
  quickCashAmounts,
  remainingAmount,
  type KeypadKey,
} from './checkoutSale'
import { completeSale } from './completeSale'
import { Keypad } from './Keypad'
import { MercadoPagoQrView } from './MercadoPagoQrView'
import { SaleDoneOverlay } from './SaleDoneOverlay'
import { useBusinessName } from './useBusinessName'
import { usePaymentMethods } from './usePaymentMethods'

const MP_BLUE = '#0284c7'

/** Cobro de la venta en curso (frente "Cobro"): medios de pago, efectivo con vuelto, pagos combinados y QR de MP. */
export function CheckoutScreen() {
  const navigate = useNavigate()
  // Las líneas (con promos) siguen al carrito hasta que entra el primer pago; desde ahí quedan fijas, así el total
  // no cambia a mitad del cobro (p. ej. una promo por horario que vence).
  const live = useCheckout()
  const [frozen, setFrozen] = useState<typeof live | null>(null)
  const { items, total } = frozen ?? live
  const freeze = () => setFrozen(f => f ?? live)
  const methods = usePaymentMethods()
  const businessName = useBusinessName()
  // Id de la venta: también es el clientRef del QR de MP, así reintentar no cobra dos veces.
  const [clientId] = useState(newClientId)

  const [lines, setLines] = useState<PaymentLine[]>([])
  const [methodId, setMethodId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [qrAmount, setQrAmount] = useState<number | null>(null)
  const [completing, setCompleting] = useState(false)
  const [done, setDone] = useState<{ total: number; change: number } | null>(null)

  const remaining = remainingAmount(total, lines)
  const method = useMemo(
    () => methods.find(m => m.id === methodId) ?? methods.find(m => m.kind === 'CASH') ?? methods[0] ?? null,
    [methods, methodId],
  )
  const mpPaid = lines.some(l => l.kind === 'MERCADOPAGO')
  const cashId = methods.find(m => m.kind === 'CASH')?.id ?? null

  // Al cambiar de medio o de saldo el importe arranca vacío: se escribe o se elige uno de los montos de abajo.
  // (En efectivo, vacío = el importe justo.)
  const methodKey = method?.id
  useEffect(() => {
    setInput('')
  }, [methodKey, remaining])

  const isCash = method?.kind === 'CASH'
  const isMp = method?.kind === 'MERCADOPAGO'
  // En efectivo, sin escribir nada se toma el importe justo.
  const amount = input ? keypadAmount(input) : isCash ? remaining : 0
  const overLimit = !!method && !isCash && amount > remaining
  const prospective = method && amount > 0 && !overLimit ? addPaymentLine(lines, method, amount) : lines
  const change = computeChange(total, prospective)
  const stillDue = remainingAmount(total, prospective)

  const finish = async (finalLines: PaymentLine[]) => {
    if (completing) return
    freeze()
    setCompleting(true)
    try {
      await completeSale({ clientId, items, total, lines: finalLines })
      setDone({ total, change: computeChange(total, finalLines) })
    } catch {
      failure()
      toast('No se pudo guardar la venta. Probá de nuevo.', 'error')
      setCompleting(false)
    }
  }

  const pickMethod = (m: PaymentMethod) => {
    if (m.kind === 'MERCADOPAGO' && mpPaid) {
      failure()
      toast('Ya cobraste con Mercado Pago en esta venta.', 'info')
      return
    }
    setMethodId(m.id)
  }

  const onKey = (k: KeypadKey) => setInput(t => pressKey(t, k))

  const goBack = () => {
    if (mpPaid) {
      failure()
      toast('Ya cobraste con Mercado Pago: terminá el cobro.', 'error')
      return
    }
    navigate('/vender')
  }

  const removeLine = (l: PaymentLine) => setLines(ls => ls.filter(x => x.methodId !== l.methodId))

  // ── Acción principal ──
  let action: { label: string; disabled?: boolean; run?: () => void; mp?: boolean }
  if (isMp && amount > 0 && !overLimit && remaining > 0) {
    action = {
      label: `Mostrar QR · ${formatMoney(amount)}`,
      mp: true,
      run: () => {
        freeze()
        setQrAmount(amount)
      },
    }
  } else if (total > 0 && isCovered(total, prospective)) {
    action = { label: change > 0 ? `Cobrar · vuelto ${formatMoney(change)}` : 'Cobrar', run: () => void finish(prospective) }
  } else if (amount > 0 && !overLimit && method) {
    action = {
      label: `Sumar ${formatMoney(amount)} en ${method.name}`,
      run: () => {
        freeze()
        setLines(prospective)
        setMethodId(cashId ?? method.id)
      },
    }
  } else {
    action = { label: 'Cobrar', disabled: true }
  }

  const onQrPaid = (paid: number) => {
    const mp = methods.find(m => m.kind === 'MERCADOPAGO')
    setQrAmount(null)
    if (!mp) return
    const next = addPaymentLine(lines, mp, paid)
    if (isCovered(total, next)) {
      void finish(next)
    } else {
      setLines(next)
      setMethodId(cashId)
      toast(`Mercado Pago acreditó ${formatMoney(paid)}. Falta ${formatMoney(remainingAmount(total, next))}.`, 'success')
    }
  }

  if (done) {
    return <SaleDoneOverlay total={done.total} change={done.change} onClose={() => navigate('/vender', { replace: true })} />
  }

  if (items.length === 0 && !completing) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-lg font-semibold">No hay productos para cobrar.</p>
        <Button big onClick={() => navigate('/vender', { replace: true })}>
          Volver a vender
        </Button>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-canvas">
      {/* Encabezado */}
      <header className="flex items-center gap-1 border-b border-line bg-surface px-2 py-2">
        <button
          type="button"
          onClick={() => {
            tap()
            goBack()
          }}
          className="flex min-h-11 items-center gap-0.5 rounded-xl px-2 font-medium text-ink-2 active:bg-muted"
        >
          <ChevronLeft size={24} /> Volver
        </button>
        <h1 className="flex-1 pr-20 text-center text-lg font-bold">Cobrar</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {/* Total */}
        <section className="pt-4 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-ink-3">Total</p>
          <p className="text-5xl font-extrabold tabular-nums">{formatMoney(total)}</p>
          <p className="mt-1 h-7 text-lg font-semibold tabular-nums">
            {change > 0 ? (
              <span className="text-brand">Vuelto {formatMoney(change)}</span>
            ) : stillDue > 0 && stillDue < total ? (
              <span className="text-warn">Falta {formatMoney(stillDue)}</span>
            ) : null}
          </p>
        </section>

        {/* Pagos ya cargados */}
        {lines.length > 0 && (
          <ul className="no-scrollbar -mx-4 mt-2 flex snap-x gap-2 overflow-x-auto px-4 pb-1" aria-label="Pagos cargados">
            {lines.map(l => (
              <li
                key={l.methodId}
                className="flex shrink-0 snap-start items-center gap-2 rounded-full py-1.5 pl-3 pr-1.5 text-sm font-semibold whitespace-nowrap text-white"
                style={{ backgroundColor: paymentColor(l.color).bg }}
              >
                {l.name} {formatMoney(l.amount)}
                {l.kind !== 'MERCADOPAGO' ? (
                  <button
                    type="button"
                    aria-label={`Quitar ${l.name}`}
                    onClick={() => {
                      tap()
                      removeLine(l)
                    }}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/20 active:bg-black/30"
                  >
                    <X size={14} />
                  </button>
                ) : (
                  <span className="pr-1.5 text-xs font-medium opacity-80">pagado</span>
                )}
              </li>
            ))}
          </ul>
        )}

        {/* Medios de pago */}
        <section className="no-scrollbar -mx-4 mt-3 flex snap-x gap-2 overflow-x-auto px-4 py-2" aria-label="Medios de pago">
          {methods.map(m => {
            const c = paymentColor(m.color)
            const selected = method?.id === m.id
            const disabled = m.kind === 'MERCADOPAGO' && mpPaid
            const desc = paymentDescription(m)
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  tap()
                  pickMethod(m)
                }}
                className={clsx(
                  'flex min-h-16 min-w-32 max-w-48 shrink-0 snap-start flex-col items-start justify-center rounded-2xl px-4 py-2 text-left transition active:scale-[0.97]',
                  selected ? 'ring-4 ring-offset-2 ring-offset-canvas' : 'opacity-75',
                  disabled && 'opacity-30',
                )}
                style={{ backgroundColor: c.bg, color: c.text, ...(selected ? { ['--tw-ring-color' as string]: c.border } : {}) }}
              >
                <span className="flex items-center gap-1.5 text-base font-bold">
                  {m.kind === 'MERCADOPAGO' && <QrCode size={18} />}
                  {m.name}
                </span>
                {desc && <span className="line-clamp-1 text-xs opacity-85">{desc}</span>}
              </button>
            )
          })}
        </section>

        {/* Importe */}
        {method && remaining > 0 && (
          <section className="mt-4">
            <div className="flex items-baseline justify-between rounded-2xl bg-surface px-4 py-3 ring-1 ring-line">
              <span className="text-sm font-medium text-ink-3">{isCash ? 'Te dan' : `Con ${method.name}`}</span>
              <span className={clsx('text-3xl font-bold tabular-nums', !input && 'text-ink-4')}>
                {input ? `$ ${input}` : formatMoney(isCash ? remaining : 0)}
              </span>
            </div>
            {overLimit && (
              <p className="mt-1 text-center text-sm font-medium text-danger">
                No puede superar lo que falta ({formatMoney(remaining)}).
              </p>
            )}

            <div className="no-scrollbar -mx-4 mt-2 flex snap-x gap-2 overflow-x-auto px-4 pb-1" aria-label="Montos rápidos">
              {(isCash ? quickCashAmounts(remaining) : [remaining]).map((v, i) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => {
                    tap()
                    setInput(amountToKeypad(v))
                  }}
                  className="min-h-11 shrink-0 snap-start rounded-xl bg-muted-strong px-4 text-sm font-semibold whitespace-nowrap text-ink active:bg-muted-stronger"
                >
                  {i === 0 ? `Justo ${formatMoney(v)}` : formatMoney(v)}
                </button>
              ))}
            </div>

            <div className="mt-2">
              <Keypad onKey={onKey} />
            </div>
          </section>
        )}
      </div>

      {/* Acción principal */}
      <footer className="safe-bottom border-t border-line bg-surface p-3">
        <Button
          big
          className="w-full"
          style={action.mp ? { backgroundColor: MP_BLUE } : undefined}
          disabled={action.disabled || completing}
          onClick={() => action.run?.()}
        >
          {completing ? 'Cobrando…' : action.label}
        </Button>
      </footer>

      {qrAmount != null && (
        <MercadoPagoQrView
          amount={qrAmount}
          clientRef={clientId}
          businessName={businessName}
          onPaid={onQrPaid}
          onClose={() => setQrAmount(null)}
        />
      )}
    </div>
  )
}
