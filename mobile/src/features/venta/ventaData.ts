import { loadPromotionsFromCache, refreshPromotions } from './promotions'
import { loadScaleConfigFromCache, refreshScaleConfig } from './scaleConfig'

/** Cada cuánto se vuelven a pedir promos y balanza al entrar a la venta. */
const REFRESH_MS = 5 * 60_000

let cacheLoaded: Promise<void> | null = null
let lastRefresh = 0

/**
 * Datos que la venta necesita además del catálogo: promociones (con la zona del negocio) y balanza.
 * Primero lo guardado en el celular (al instante), después el servidor (como mucho cada 5 minutos).
 */
export function ensureVentaData(force = false): Promise<void> {
  cacheLoaded ??= Promise.all([loadPromotionsFromCache(), loadScaleConfigFromCache()]).then(() => undefined)
  return cacheLoaded.then(async () => {
    if (!force && Date.now() - lastRefresh < REFRESH_MS) return
    lastRefresh = Date.now()
    await Promise.all([refreshPromotions(), refreshScaleConfig()])
  })
}
