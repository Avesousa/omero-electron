import { ExternalLink, PackagePlus } from 'lucide-react'
import { WEB_URL } from '../../config'
import { tap } from '../../native/haptics'

/**
 * Cuando el negocio todavía no tiene productos: se cargan en el panel web de Omero (la app solo vende). Ahí también
 * está la prueba gratis y todo lo de la cuenta.
 */
export function NoProductsHint({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? 'mx-3 mt-3 rounded-2xl bg-brand-soft p-3' : 'mx-auto max-w-sm rounded-2xl bg-surface p-5 text-center ring-1 ring-line'}>
      {!compact && <PackagePlus size={32} className="mx-auto mb-2 text-brand" />}
      <p className={compact ? 'text-sm font-semibold text-ink' : 'text-lg font-semibold'}>Cargá tus productos desde la web</p>
      <p className={compact ? 'mt-0.5 text-sm text-ink-2' : 'mt-1 text-sm text-ink-3'}>
        Entrá a Omero en la computadora con este mismo email y contraseña. Cuando los cargues, tocá actualizar acá.
      </p>
      <a
        href={WEB_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={tap}
        className={
          compact
            ? 'mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand'
            : 'mt-4 inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand px-5 font-semibold text-white active:bg-brand-dark'
        }
      >
        Abrir Omero web <ExternalLink size={16} />
      </a>
    </div>
  )
}
