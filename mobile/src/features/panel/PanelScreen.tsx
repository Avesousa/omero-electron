import { ChartLine, ChevronRight, Settings, type LucideIcon } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { tap } from '../../native/haptics'
import { useOutboxStatus } from '../../outbox'
import { useSession } from '../../state/session'

/** Menú del Panel: Dashboard (solo con permiso de verlo) y Configuración. */
export function PanelScreen() {
  const user = useSession(s => s.user)
  const canDashboard = useSession(s => !!s.user?.permissions?.includes('DASHBOARD_VER'))
  const rejected = useOutboxStatus(s => s.rejected.length)
  const pending = useOutboxStatus(s => s.pending)
  const configNote =
    rejected > 0 ? 'Hay movimientos que el servidor no aceptó' : pending > 0 ? `${pending} movimiento${pending === 1 ? '' : 's'} sin subir` : 'Apariencia, huella, productos y tu cuenta'
  return (
    <div className="flex flex-col gap-4 p-4">
      <h1 className="px-1 pt-1 text-2xl font-bold">Panel</h1>
      <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
        <p className="font-semibold">{user?.name}</p>
        <p className="text-sm text-ink-3">{user?.email}</p>
      </div>
      <div className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
        {canDashboard && (
          <Row to="/panel/dashboard" icon={ChartLine} title="Dashboard" note="Cuánto vendiste, ganancia y cómo te pagaron" />
        )}
        <Row to="/panel/configuracion" icon={Settings} title="Configuración" note={configNote} alert={rejected > 0 ? 'danger' : pending > 0 ? 'warn' : undefined} />
      </div>
    </div>
  )
}

function Row({ to, icon: Icon, title, note, alert }: {
  to: string
  icon: LucideIcon
  title: string
  note: string
  alert?: 'danger' | 'warn'
}) {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      onClick={() => {
        tap()
        navigate(to)
      }}
      className="flex w-full items-center gap-3 border-b border-line-soft px-4 py-3.5 text-left last:border-b-0 active:bg-muted"
    >
      <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
        <Icon size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className={`block truncate text-sm ${alert === 'danger' ? 'text-danger' : alert === 'warn' ? 'text-warn' : 'text-ink-3'}`}>{note}</span>
      </span>
      <ChevronRight size={20} className="text-ink-4" />
    </button>
  )
}
