import { LifeBuoy } from 'lucide-react'
import { create } from 'zustand'
import { OMERO_LINKS } from '../config'
import { Sheet } from '../features/venta/components/Sheet'
import { tap } from '../native/haptics'
import { Button } from './Button'

/** Aviso cuando el servidor rechaza algo por el plan o el pago: sin hablar de planes ni de pagos, lleva a la ayuda. */
export const useAccountNotice = create<{ open: boolean }>(() => ({ open: false }))
export const showAccountNotice = () => useAccountNotice.setState({ open: true })

export function AccountNotice() {
  const open = useAccountNotice(s => s.open)
  if (!open) return null
  const close = () => useAccountNotice.setState({ open: false })
  return (
    <Sheet title="No se pudo completar" onClose={close}>
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-2xl bg-muted p-3">
          <LifeBuoy size={22} className="mt-0.5 shrink-0 text-brand" />
          <p className="text-sm text-ink-2">
            Hay un tema con la cuenta del negocio que no deja hacer esto desde la caja. En la ayuda de Omero está cómo
            resolverlo, y si no, escribinos a soporte.
          </p>
        </div>
        <a
          href={OMERO_LINKS.help.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            tap()
            close()
          }}
          className="flex min-h-14 items-center justify-center rounded-2xl bg-brand px-5 text-lg font-semibold text-white active:bg-brand-dark"
        >
          Ver la ayuda
        </a>
        <a
          href={OMERO_LINKS.whatsapp.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={tap}
          className="flex min-h-12 items-center justify-center rounded-2xl font-semibold text-ink-2 ring-1 ring-line active:bg-muted"
        >
          Escribir a soporte
        </a>
        <Button variant="ghost" big onClick={close}>
          Cerrar
        </Button>
      </div>
    </Sheet>
  )
}
