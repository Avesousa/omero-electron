import clsx from 'clsx'
import { Calculator, List, Menu, Wallet } from 'lucide-react'
import { NavLink, Outlet } from 'react-router-dom'
import { tap } from '../native/haptics'

/** Menú de ventas: barra fija abajo, como una app nativa. */
const TABS = [
  { to: '/vender', label: 'Vender', icon: Calculator },
  { to: '/productos', label: 'Productos', icon: List },
  { to: '/caja', label: 'Caja', icon: Wallet },
  { to: '/menu', label: 'Menú', icon: Menu },
]

export function AppShell() {
  return (
    <div className="flex h-full flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
      <nav className="safe-bottom grid grid-cols-4 border-t border-slate-200 bg-white">
        {TABS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={tap}
            className={({ isActive }) =>
              clsx('flex flex-col items-center gap-0.5 py-2 text-xs font-medium', isActive ? 'text-brand' : 'text-slate-500')
            }
          >
            <Icon size={22} />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
