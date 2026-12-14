import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { BiometricOffer } from '../features/auth/BiometricOffer'
import { LockScreen } from '../features/auth/LockScreen'
import { CashScreen } from '../features/caja/CashScreen'
import { CheckoutScreen } from '../features/cobro/CheckoutScreen'
import { LoginScreen } from '../features/auth/LoginScreen'
import { MenuScreen } from '../features/MenuScreen'
import { RegisterScreen } from '../features/auth/RegisterScreen'
import { ProductsScreen } from '../features/venta/ProductsScreen'
import { SaleScreen } from '../features/venta/SaleScreen'
import { startOutboxSync } from '../outbox'
import { loadCatalogFromCache, refreshCatalog } from '../state/catalog'
import { loadCashSession } from '../state/cashSession'
import { bootSession, useSession } from '../state/session'
import { Toast } from '../ui/Toast'
import { AppShell } from './AppShell'
import { installSessionHooks } from './sessionHooks'

installSessionHooks()

export function App() {
  const status = useSession(s => s.status)

  useEffect(() => {
    void bootSession()
  }, [])

  useEffect(() => {
    if (status !== 'signed-in') return
    void loadCatalogFromCache().then(() => refreshCatalog())
    startOutboxSync()
    void loadCashSession()
  }, [status])

  if (status === 'loading') {
    return <div className="flex h-full items-center justify-center text-slate-500">Cargando…</div>
  }

  if (status === 'locked') return <LockScreen />

  return (
    <HashRouter>
      <Toast />
      {status === 'signed-out' ? (
        <Routes>
          <Route path="/registro" element={<RegisterScreen />} />
          <Route path="*" element={<LoginScreen />} />
        </Routes>
      ) : (
        <>
        <BiometricOffer />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/vender" element={<SaleScreen />} />
            <Route path="/productos" element={<ProductsScreen />} />
            <Route path="/caja" element={<CashScreen />} />
            <Route path="/menu" element={<MenuScreen />} />
          </Route>
          {/* Cobro a pantalla completa, sin el menú de abajo. */}
          <Route path="/cobrar" element={<CheckoutScreen />} />
          <Route path="*" element={<Navigate to="/vender" replace />} />
        </Routes>
        </>
      )}
    </HashRouter>
  )
}
