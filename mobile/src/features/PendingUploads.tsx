import { AlertTriangle, CloudUpload } from 'lucide-react'
import { useState } from 'react'
import { formatMoney } from '../domain/money'
import { describeItem, outbox, useOutboxStatus, type StoredItem } from '../outbox'
import { Button } from '../ui/Button'
import { toast } from '../ui/Toast'
import { Sheet } from './venta/components/Sheet'

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** Ventas y movimientos de caja que todavía no llegaron al servidor, y los que el servidor rechazó. */
export function PendingUploads() {
  const { pending, rejected, otherBusiness } = useOutboxStatus()
  const [sending, setSending] = useState(false)
  const [discarding, setDiscarding] = useState<StoredItem | null>(null)

  if (!pending && !rejected.length && !otherBusiness) return null

  const sendNow = async () => {
    setSending(true)
    const r = await outbox.flush()
    setSending(false)
    if (r.offline) toast('Sin conexión: se suben solas cuando vuelva la señal', 'info')
    else if (r.pending === 0 && r.rejected === 0) toast('Todo subido', 'success')
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
      {pending > 0 && (
        <div className="flex items-center gap-3">
          <CloudUpload className="shrink-0 text-amber-600" size={24} />
          <p className="flex-1 text-sm">
            <span className="font-semibold">{pending === 1 ? '1 movimiento sin subir' : `${pending} movimientos sin subir`}</span>
            <br />
            <span className="text-slate-500">Se suben solos cuando hay conexión.</span>
          </p>
          <Button variant="secondary" disabled={sending} onClick={() => void sendNow()}>
            Subir ahora
          </Button>
        </div>
      )}

      {rejected.map(s => {
        const { label, total } = describeItem(s.item)
        return (
          <div key={s.item.clientId} className="flex items-start gap-3 rounded-xl bg-red-50 p-3">
            <AlertTriangle className="mt-0.5 shrink-0 text-red-600" size={20} />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold">
                {label}
                {total != null && ` de ${formatMoney(total)}`} no se registró
              </p>
              <p className="text-slate-600">{s.rejected?.message || 'El servidor no la aceptó.'}</p>
              <p className="text-xs text-slate-400">{when(s.item.createdAt)}</p>
            </div>
            <Button variant="ghost" onClick={() => setDiscarding(s)}>
              Descartar
            </Button>
          </div>
        )
      })}

      {otherBusiness > 0 && (
        <p className="text-sm text-slate-500">
          {otherBusiness === 1 ? 'Hay 1 movimiento' : `Hay ${otherBusiness} movimientos`} de otro negocio que se suben cuando
          vuelva a entrar ese negocio en este celular.
        </p>
      )}

      {discarding && (
        <Sheet title="¿Descartar este movimiento?" onClose={() => setDiscarding(null)}>
          <p className="mb-4 text-sm text-slate-600">
            El servidor no lo aceptó, así que no está registrado en Omero. Si lo descartás, se borra de este celular. Si fue
            una venta real, cargala de nuevo.
          </p>
          <div className="flex flex-col gap-2">
            <Button
              variant="danger"
              big
              onClick={async () => {
                await outbox.dismissRejected(discarding.item.clientId)
                setDiscarding(null)
              }}
            >
              Descartar
            </Button>
            <Button variant="ghost" big onClick={() => setDiscarding(null)}>
              Volver
            </Button>
          </div>
        </Sheet>
      )}
    </section>
  )
}
