import type { ReactNode } from 'react'
import logo from '../../assets/omero-icono.png'
import { APP_NAME } from '../../config'
import { ThemeSwitch } from '../../ui/ThemeSwitch'

/** Marco común de las pantallas de entrada: marca arriba, tarjeta con el formulario y pie. */
export function AuthLayout({
  title,
  subtitle,
  icon,
  children,
  footer,
}: {
  title: string
  subtitle?: ReactNode
  /** Reemplaza el logo (ej. un ícono propio en otra pantalla de entrada). */
  icon?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="flex min-h-full flex-col px-5 pt-3 pb-6">
      <div className="flex justify-end">
        <ThemeSwitch compact />
      </div>
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-7 py-6">
        <header className="flex flex-col items-center gap-3 text-center">
          {icon ?? <img src={logo} alt="" className="size-16 rounded-2xl shadow-card" draggable={false} />}
          <div>
            <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">{title}</h1>
            {subtitle && <p className="mt-1.5 text-ink-2">{subtitle}</p>}
          </div>
        </header>
        <div className="rounded-3xl bg-surface p-5 shadow-card ring-1 ring-line">{children}</div>
        {footer && <div className="text-center text-ink-2">{footer}</div>}
      </div>
      <p className="text-center text-xs text-ink-4">{APP_NAME} · omero.ar</p>
    </div>
  )
}
