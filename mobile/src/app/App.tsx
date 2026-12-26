import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { BiometricOffer } from '../features/auth/BiometricOffer'
import { CashScreen } from '../features/caja/CashScreen'
import { CheckoutScreen } from '../features/cobro/CheckoutScreen'
import { LoginScreen } from '../features/auth/LoginScreen'
import { ConfigScreen } from '../features/panel/ConfigScreen'
import { DashboardScreen } from '../features/panel/DashboardScreen'
import { PanelScreen } from '../features/panel/PanelScreen'
import { RegisterScreen } from '../features/auth/RegisterScreen'
import { ProductsScreen } from '../features/venta/ProductsScreen'
import { SaleScreen } from '../features/venta/SaleScreen'
import { startOutboxSync } from '../outbox'
import { loadCatalogFromCache, refreshCatalog } from '../state/catalog'
import { loadCashSession } from '../state/cashSession'
import { bootSession, useSession } from '../state/session'
import { setAccountNoticeHandler } from '../api/client'
import { AccountNotice, showAccountNotice } from '../ui/AccountNotice'
import { Toast } from '../ui/Toast'
import { AppShell } from './AppShell'
import { installSessionHooks } from './sessionHooks'

installSessionHooks()
setAccountNoticeHandler(showAccountNotice)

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
    return <div className="flex h-full items-center justify-center text-ink-3">Cargando…</div>
  }

  return (
    <HashRouter>
      <Toast />
      <AccountNotice />
      {status === 'signed-out' || status === 'locked' ? (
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
            <Route path="/panel" element={<PanelScreen />} />
            <Route path="/panel/configuracion" element={<ConfigScreen />} />
            <Route path="/panel/dashboard" element={<DashboardScreen />} />
            <Route path="/menu" element={<Navigate to="/panel" replace />} />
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
