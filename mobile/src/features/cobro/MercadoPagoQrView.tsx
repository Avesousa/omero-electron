import { CheckCircle2, Loader2, X } from 'lucide-react'
import { toDataURL } from 'qrcode'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatMoney } from '../../domain/money'
import { failure, success, tap } from '../../native/haptics'
import {
  cancelQrOrder,
  classifyCreateError,
  createQrOrder,
  getQrOrder,
  isFailedStatus,
  statusMessage,
  type QrCreateError,
} from './mercadoPagoQr'

const POLL_MS = 2000
/** Al cerrar se espera la respuesta del cancel como mucho esto (por si el pago entró justo). */
const CANCEL_WAIT_MS = 4000

type View =
  | { kind: 'creating' }
  | { kind: 'waiting'; orderId: string; qr: string }
  | { kind: 'failed'; message: string }
  | { kind: 'error'; error: QrCreateError }
  | { kind: 'paid' }
  | { kind: 'closing' }

interface Props {
  amount: number
  /** clientId de la venta: el backend no cobra dos veces el mismo. */
  clientRef: string
  businessName: string
  /** Pago acreditado: `amount` es el importe que confirmó Mercado Pago. */
  onPaid(amount: number): void
  /** Volver a la pantalla de cobro sin cobrar. */
  onClose(): void
}

/** QR dinámico de Mercado Pago a pantalla completa, con consulta del estado cada 2 s. */
export function MercadoPagoQrView({ amount, clientRef, businessName, onPaid, onClose }: Props) {
  const [view, setView] = useState<View>({ kind: 'creating' })
  const alive = useRef(true)
  const orderId = useRef<string | null>(null)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const done = useRef(false)

  const stopPolling = () => {
    clearTimeout(pollTimer.current)
    pollTimer.current = undefined
  }

  const markPaid = useCallback(
    (paidAmount: number) => {
      if (done.current) return
      done.current = true
      stopPolling()
      success()
      setView({ kind: 'paid' })
      setTimeout(() => onPaid(paidAmount), 900)
    },
    [onPaid],
  )

  const poll = useCallback(
    (id: string) => {
      pollTimer.current = setTimeout(async () => {
        const r = await getQrOrder(id)
        if (!alive.current || done.current || orderId.current !== id) return
        if (r.ok && r.data) {
          if (r.data.status === 'processed') return markPaid(r.data.amount ?? amount)
          if (isFailedStatus(r.data.status)) {
            failure()
            setView({ kind: 'failed', message: statusMessage(r.data.status) })
            return
          }
        }
        // Sin señal o error del servidor: se sigue consultando.
        poll(id)
      }, POLL_MS)
    },
    [amount, markPaid],
  )

  const create = useCallback(async () => {
    stopPolling()
    orderId.current = null
    setView({ kind: 'creating' })
    const r = await createQrOrder(amount, clientRef)
    if (!alive.current) return
    if (!r.ok) {
      failure()
      setView({ kind: 'error', error: classifyCreateError(r) })
      return
    }
    const order = r.data
    orderId.current = order.id
    if (order.status === 'processed') return markPaid(order.amount ?? amount)
    if (isFailedStatus(order.status)) {
      setView({ kind: 'failed', message: statusMessage(order.status) })
      return
    }
    try {
      const qr = await toDataURL(order.qrData, { margin: 1, width: 640, errorCorrectionLevel: 'M' })
      if (!alive.current) return
      setView({ kind: 'waiting', orderId: order.id, qr })
      poll(order.id)
    } catch {
      setView({ kind: 'error', error: { kind: 'other', message: 'No se pudo mostrar el QR. Probá de nuevo.' } })
    }
  }, [amount, clientRef, markPaid, poll])

  useEffect(() => {
    alive.current = true
    void create()
    return () => {
      alive.current = false
      stopPolling()
    }
    // Solo al abrir: reintentar es una acción explícita.
  }, [])

  const close = async () => {
    tap()
    stopPolling()
    const id = orderId.current
    if (!id || view.kind === 'paid') return onClose()
    setView({ kind: 'closing' })
    // Se cancela la orden (los errores se ignoran); si justo se pagó, el cancel lo informa y se toma como cobrado.
    const r = await Promise.race([
      cancelQrOrder(id).catch(() => null),
      new Promise<null>(resolve => setTimeout(() => resolve(null), CANCEL_WAIT_MS)),
    ])
    if (!alive.current) return
    if (r && r.ok && r.data?.status === 'processed') return markPaid(r.data.amount ?? amount)
    orderId.current = null
    onClose()
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-slate-950 text-white" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="flex justify-end p-3">
        <button
          type="button"
          onClick={() => void close()}
          disabled={view.kind === 'closing' || view.kind === 'paid'}
          className="flex min-h-11 items-center gap-1 rounded-full bg-white/10 px-4 text-base font-semibold active:bg-white/20 disabled:opacity-40"
        >
          Cerrar <X size={20} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-8 text-center">
        <p className="text-lg font-semibold text-white/80">{businessName}</p>
        <p className="mt-4 text-xs font-bold uppercase tracking-[0.2em] text-white/60">Total a cobrar</p>
        <p className="mt-1 text-5xl font-extrabold tabular-nums">{formatMoney(amount)}</p>

        <div className="mt-8 flex w-full max-w-sm flex-1 flex-col items-center justify-start">
          {view.kind === 'waiting' && (
            <>
              <div className="w-full rounded-3xl bg-white p-4 shadow-2xl">
                <img src={view.qr} alt="Código QR de Mercado Pago" className="aspect-square w-full" draggable={false} />
              </div>
              <p className="mt-6 text-base text-white/80">Tu cliente lo escanea con la app de Mercado Pago.</p>
              <p className="mt-3 flex items-center gap-2 text-sm text-white/50">
                <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" /> Esperando el pago…
              </p>
            </>
          )}

          {(view.kind === 'creating' || view.kind === 'closing') && (
            <div className="flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-3xl bg-white/5">
              <Loader2 size={40} className="animate-spin text-white/70" />
              <p className="text-white/70">{view.kind === 'creating' ? 'Generando el QR…' : 'Cancelando el cobro…'}</p>
            </div>
          )}

          {view.kind === 'paid' && (
            <div className="flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-3xl bg-green-600/20">
              <CheckCircle2 size={72} className="text-green-400" />
              <p className="text-2xl font-bold">¡Pago recibido!</p>
            </div>
          )}

          {(view.kind === 'failed' || view.kind === 'error') && (
            <div className="flex w-full flex-col items-center gap-4 rounded-3xl bg-white/5 p-6">
              <p className="text-lg font-semibold">{view.kind === 'failed' ? view.message : view.error.message}</p>
              {view.kind === 'failed' && <p className="text-sm text-white/60">Podés generar un QR nuevo o cobrar con otro medio.</p>}
              <div className="flex w-full flex-col gap-2">
                {!(view.kind === 'error' && view.error.kind === 'not-connected') && (
                  <button
                    type="button"
                    onClick={() => {
                      tap()
                      void create()
                    }}
                    className="min-h-14 rounded-2xl bg-sky-500 text-lg font-semibold active:bg-sky-600"
                  >
                    {view.kind === 'failed' ? 'Generar otro QR' : 'Reintentar'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    tap()
                    orderId.current = null
                    onClose()
                  }}
                  className="min-h-14 rounded-2xl bg-white/10 text-lg font-semibold active:bg-white/20"
                >
                  Elegir otro medio
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
