import { usePromotions } from '../features/venta/promotions'
import { useScaleConfig } from '../features/venta/scaleConfig'
import { prefKeys, prefRemove } from '../native/prefs'
import { useCart } from '../state/cart'
import { useCashSession } from '../state/cashSession'
import { useCatalog } from '../state/catalog'
import { setSessionHooks } from '../state/session'

/**
 * Datos guardados en el celular que son de un negocio. La cola de ventas no está acá: cada venta guarda su negocio
 * y espera a que vuelva a entrar ese mismo negocio para subirse.
 */
const BUSINESS_KEYS = [
  'catalog.products',
  'caja.config',
  'caja.paymentMethods',
  'caja.setAsideRules',
  'cobro.businessName',
  'cobro.paymentMethods',
  'venta.promotions',
  'venta.scaleConfig',
  'biometric.enabled',
]
const BUSINESS_PREFIXES = ['caja.draft.']

export async function wipeBusinessData(): Promise<void> {
  const keys = await prefKeys()
  const doomed = keys.filter(k => BUSINESS_KEYS.includes(k) || BUSINESS_PREFIXES.some(p => k.startsWith(p)))
  await Promise.all(doomed.map(prefRemove))
  const reset = <T,>(store: { setState(s: T, replace: true): void; getInitialState(): T }) =>
    store.setState(store.getInitialState(), true)
  reset(useCatalog)
  reset(usePromotions)
  reset(useScaleConfig)
  reset(useCashSession)
  reset(useCart)
}

export function installSessionHooks(): void {
  setSessionHooks({
    businessChange: wipeBusinessData,
    // Al cerrar sesión no queda un carrito a medio armar para el próximo cajero.
    signOut: () => useCart.getState().clear(),
  })
}
