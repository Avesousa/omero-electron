import { ChevronRight, Instagram, LifeBuoy, MessageCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import logo from '../assets/omero-icono.png'
import { APP_FLAVOR, APP_NAME, OMERO_LINKS } from '../config'
import { tap } from '../native/haptics'
import { appVersionInfo } from '../native/appInfo'

/** Identificación de la app en Configuración: logo, versión y los canales de Omero. */
export function AboutOmero() {
  const [v, setV] = useState<{ version: string; build: string | null } | null>(null)
  useEffect(() => {
    void appVersionInfo().then(setV)
  }, [])

  const links = [
    { ...OMERO_LINKS.whatsapp, icon: MessageCircle, note: 'Estamos las 24 horas' },
    { ...OMERO_LINKS.instagram, icon: Instagram, note: 'Instagram' },
    { ...OMERO_LINKS.help, icon: LifeBuoy, note: 'Cómo seguir desde la web' },
  ]

  return (
    <section className="rounded-2xl bg-surface ring-1 ring-line" aria-label="Sobre Omero Caja">
      <div className="flex items-center gap-4 p-4">
        <img src={logo} alt="" className="size-14 rounded-2xl shadow-card" draggable={false} />
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-lg font-bold">
            {APP_NAME.replace(' Beta', '')}
            {APP_FLAVOR === 'beta' && <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-bold text-warn">BETA</span>}
          </p>
          <p className="text-sm text-ink-3">
            Versión {v?.version ?? '…'}
            {v?.build && <span className="text-ink-4"> · build {v.build}</span>}
          </p>
          <p className="text-xs text-ink-4">La caja de Omero para vender desde el celular.</p>
        </div>
      </div>
      <ul className="divide-y divide-line-soft border-t border-line-soft">
        {links.map(({ label, url, icon: Icon, note }) => (
          <li key={url}>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={tap}
              className="flex min-h-14 items-center gap-3 px-4 active:bg-muted"
            >
              <span className="flex size-9 items-center justify-center rounded-full bg-brand-soft text-brand">
                <Icon size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{label}</span>
                <span className="block truncate text-xs text-ink-3">{note}</span>
              </span>
              <ChevronRight size={18} className="text-ink-4" />
            </a>
          </li>
        ))}
      </ul>
      <p className="border-t border-line-soft px-4 py-3 text-center text-xs text-ink-4">© {new Date().getFullYear()} Omero · omero.ar</p>
    </section>
  )
}
