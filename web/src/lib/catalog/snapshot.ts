import type { CatalogRoute, CatalogStore, ProductLike, PromotionLike } from './types'

/**
 * Aplica a la caché el cuerpo de una respuesta 200 del backend (`{ success: true, data }`).
 * Es defensivo: si la forma no es la esperada NO toca la caché (mejor datos viejos que datos corruptos).
 */

/** `data` de un envelope `{ success: true, data }`, o undefined si el texto no lo es. */
export function parseEnvelopeData(text: string): unknown {
  try {
    const body: unknown = JSON.parse(text)
    if (body !== null && typeof body === 'object' && (body as { success?: unknown }).success === true) {
      return (body as { data?: unknown }).data
    }
  } catch {
    /* JSON inválido */
  }
  return undefined
}

/** Clave de `settings` donde se guarda la lista de medios de pago activos (la tabla ya existe: sin migración). */
export const PAYMENT_METHODS_SETTING = 'payment_methods'

/** Clave de `settings` de los apartados de caja (sin migración). */
export const CASH_RULES_SETTING = 'cash_set_aside_rules'

/** Claves de `settings` de la caché de clientes (crédito/fiado). Sin migración: la tabla ya existe. */
export const CUSTOMERS_SETTING = 'customers'
export const CUSTOMER_FIELDS_SETTING = 'customer_fields'
export const CUSTOMER_DETAIL_PREFIX = 'customer_detail_'
export const customerDetailKey = (id: string): string => `${CUSTOMER_DETAIL_PREFIX}${id.toLowerCase()}`

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isProduct = (v: unknown): v is ProductLike =>
  isObject(v) && v.id != null && typeof v.code === 'string'
const isPromotion = (v: unknown): v is PromotionLike => isObject(v) && v.id != null

/**
 * Clave de `etags` de un recurso condicional (`products` | `promotions` | `setting:<key>`), o null si la ruta no usa
 * validador (el resto de las lecturas se piden siempre completas).
 */
export function etagKeyOf(route: CatalogRoute): string | null {
  switch (route.kind) {
    case 'products':
      return 'products'
    case 'promotions':
      return 'promotions'
    case 'setting':
      return `setting:${route.key}`
    default:
      return null
  }
}

/**
 * ETag propio a mandar al backend (`If-None-Match`): solo si hay snapshot local del recurso. Un 304 sin datos locales
 * no se podría servir, así que sin snapshot (o sin ETag guardado) devuelve null.
 */
export function storedValidatorOf(store: CatalogStore, route: CatalogRoute): string | null {
  const key = etagKeyOf(route)
  if (!key) return null
  try {
    const hasSnapshot =
      route.kind === 'products' || route.kind === 'promotions'
        ? store.getMeta(route.kind) !== null
        : route.kind === 'setting'
          ? store.getSetting(route.key) !== null
          : false
    return hasSnapshot ? store.getEtag(key) : null
  } catch (err) {
    console.warn(`[catalog] no se pudo leer el ETag: ${(err as Error).message}`)
    return null
  }
}

/** Forma del delta del backend: `{ version, items: [{ code, stock }] }`; null si no es válida. */
export function parseStockDelta(text: string): { version: number; items: { code: string; stock: number }[] } | null {
  const data = parseEnvelopeData(text) as { version?: unknown; items?: unknown } | null | undefined
  if (!data || typeof data !== 'object' || !Number.isSafeInteger(data.version) || (data.version as number) < 0) return null
  if (!Array.isArray(data.items)) return null
  const items: { code: string; stock: number }[] = []
  for (const item of data.items as unknown[]) {
    const it = item as { code?: unknown; stock?: unknown } | null
    if (!it || typeof it.code !== 'string' || typeof it.stock !== 'number' || !Number.isFinite(it.stock)) return null
    items.push({ code: it.code, stock: it.stock })
  }
  return { version: data.version as number, items }
}

/**
 * true si se actualizó la caché. `etag` (el del 200 del backend) se guarda en la misma transacción que los datos de
 * products/promotions/setting; sin `etag` se borra el guardado (backend viejo: no hay validador).
 */
export function applyCatalogPayload(store: CatalogStore, route: CatalogRoute, text: string, etag?: string | null): boolean {
  const data = parseEnvelopeData(text)
  if (data === undefined) return false

  switch (route.kind) {
    case 'products':
      if (!Array.isArray(data) || !data.every(isProduct)) return false
      store.replaceProducts(data, new Date(), etag)
      return true
    case 'promotions':
      if (!Array.isArray(data) || !data.every(isPromotion)) return false
      store.replacePromotions(data, new Date(), etag)
      return true
    case 'product':
      if (!isProduct(data)) return false
      store.upsertProduct(data)
      return true
    case 'setting':
      if (!isObject(data)) return false
      store.upsertSetting(route.key, JSON.stringify(data), new Date(), etag)
      return true
    case 'stockDelta':
      return false // el delta no es un snapshot: lo fusiona `catalog-proxy`/`syncer` con `applyStockDelta`
    case 'paymentMethods':
      // Lista no vacía de medios con id y nombre; se guarda entera como una sola configuración.
      if (!Array.isArray(data) || data.length === 0 || !data.every(m => isObject(m) && typeof m.id === 'string' && typeof m.name === 'string')) return false
      store.upsertSetting(PAYMENT_METHODS_SETTING, JSON.stringify(data))
      return true
    case 'cashRules':
      // Puede estar vacía (negocio sin apartados).
      if (!Array.isArray(data) || !data.every(r => isObject(r) && typeof r.id === 'string')) return false
      store.upsertSetting(CASH_RULES_SETTING, JSON.stringify(data))
      return true
    case 'customers': {
      // Lista de clientes activos (puede estar vacía: un negocio sin clientes es un estado válido). Se guarda entera y,
      // como el snapshot es completo, se descartan los detalles de clientes que ya no están (borrados/inactivos).
      if (!Array.isArray(data) || !data.every(c => isObject(c) && typeof c.id === 'string')) return false
      store.upsertSetting(CUSTOMERS_SETTING, JSON.stringify(data))
      store.deleteSettingsByPrefix(CUSTOMER_DETAIL_PREFIX, data.map(c => customerDetailKey((c as { id: string }).id)))
      return true
    }
    case 'customerFields':
      if (!Array.isArray(data)) return false
      store.upsertSetting(CUSTOMER_FIELDS_SETTING, JSON.stringify(data))
      return true
    case 'customerDetail':
      // El detalle solo se guarda si es de ESE cliente y trae las líneas (la forma `{customer, lines, collections}`).
      if (!isObject(data) || !isObject(data.customer) || String(data.customer.id).toLowerCase() !== route.id || !Array.isArray(data.lines)) return false
      store.upsertSetting(customerDetailKey(route.id), JSON.stringify(data))
      return true
  }
}

/** Cuerpo `{ success: true, data: [...] }` armado con JSON crudo (sin parsear ni re-serializar cada ítem). */
export function listBody(jsonItems: string[]): string {
  return `{"success":true,"data":[${jsonItems.join(',')}]}`
}

export function itemBody(jsonItem: string): string {
  return `{"success":true,"data":${jsonItem}}`
}
