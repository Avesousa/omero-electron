import clsx from 'clsx'
import { Calculator, LayoutGrid, List, Wallet } from 'lucide-react'
import { NavLink, Outlet } from 'react-router-dom'
import { tap } from '../native/haptics'
import { useOutboxStatus } from '../outbox'

/** Menú de ventas: barra fija abajo, como una app nativa. */
const TABS = [
  { to: '/vender', label: 'Vender', icon: Calculator },
  { to: '/productos', label: 'Productos', icon: List },
  { to: '/caja', label: 'Caja', icon: Wallet },
  { to: '/panel', label: 'Panel', icon: LayoutGrid },
]

export function AppShell() {
  const rejected = useOutboxStatus(s => s.rejected.length)
  const pending = useOutboxStatus(s => s.pending)
  // Punto en Panel: rojo si el servidor rechazó algo, ámbar si hay movimientos esperando conexión.
  const dot = rejected > 0 ? 'bg-red-600' : pending > 0 ? 'bg-amber-500' : null
  return (
    <div className="flex h-full flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
      <nav className="safe-bottom grid grid-cols-4 border-t border-line bg-surface">
        {TABS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={tap}
            className={({ isActive }) =>
              clsx('flex flex-col items-center gap-0.5 py-2 text-xs font-medium', isActive ? 'text-brand' : 'text-ink-3')
            }
          >
            <span className="relative">
              <Icon size={22} />
              {to === '/panel' && dot && (
                <span className={clsx('absolute -top-0.5 -right-1 size-2.5 rounded-full ring-2 ring-surface', dot)} />
              )}
            </span>
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
