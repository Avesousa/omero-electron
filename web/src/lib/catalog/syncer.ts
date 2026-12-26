import { SUBSCRIPTION_INACTIVE_CODE } from '../entitlement/rule'
import { getBackendUrl, getSyncIntervalMs } from '../runtime'
import { checkBackend } from './connectivity'
import { parseProductsEtag, withStockVersion } from './etag'
import { applyCatalogPayload, etagKeyOf, parseStockDelta, storedValidatorOf } from './snapshot'
import { getCatalogStore } from './store-registry'
import { tokenExpiry } from './tenant'
import { SCALE_CONFIG_KEYS } from '../scale'
import { CASH_CONFIG_KEYS } from '../cash/config'
import { endedCodeOf, reportEndedResponse } from '../device/session-ended'
import type { CatalogRoute, CatalogStore } from './types'

/**
 * Refresca en segundo plano la caché de catálogo de los tenants con sesión activa (solo desktop):
 * - Cada `CATALOG_SYNC_INTERVAL_MS` (5 min) descarga `products` y `promotions` directo del backend.
 * - Si falla, entra en MODO RECUPERACIÓN: sondea `/api/health` cada 30 s y, al responder, sincroniza de inmediato
 *   ("al recuperar conexión").
 * - El `Authorization` vive SOLO en memoria (nunca en disco ni en logs). Si vence o el backend responde 401/403 se
 *   olvida hasta la próxima request autenticada (limitación aceptada: JWT de 1 h; la resuelve la fase 4).
 */

export const RECOVERY_INTERVAL_MS = 30_000
const SYNC_TIMEOUT_MS = 15_000

interface TokenEntry {
  authorization: string
  /** `exp` del JWT en segundos epoch (null si no trae). */
  exp: number | null
}

export interface SyncerDeps {
  fetchFn?: typeof fetch
  getStore?: (tenantId: string) => CatalogStore | null
  backendUrl?: () => string
  intervalMs?: () => number
  recoveryMs?: number
  now?: () => number
  log?: (message: string) => void
}

type TenantResult = 'ok' | 'unauthorized' | 'failed'

/** Eventos que el syncer publica para otros componentes (el sender del outbox). */
export type SyncerEvent =
  | { type: 'online' } // el backend volvió a responder (transición de no-conectado a conectado)
  | { type: 'authorization'; tenantId: string } // hay un token nuevo (o distinto) para el tenant

export class CatalogSyncer {
  private readonly tokens = new Map<string, TokenEntry>()
  private timer: ReturnType<typeof setInterval> | null = null
  private recoveryTimer: ReturnType<typeof setInterval> | null = null
  private running = false
  private lastOnline: boolean | null = null
  private readonly listeners = new Set<(event: SyncerEvent) => void>()
  private renewer: ((tenantId: string) => Promise<boolean>) | null = null
  private validator: ((tenantId: string) => Promise<void>) | null = null
  private readonly deps: Required<SyncerDeps>

  constructor(deps: SyncerDeps = {}) {
    this.deps = {
      fetchFn: deps.fetchFn ?? fetch,
      getStore: deps.getStore ?? ((tenantId) => getCatalogStore(tenantId)),
      backendUrl: deps.backendUrl ?? getBackendUrl,
      intervalMs: deps.intervalMs ?? getSyncIntervalMs,
      recoveryMs: deps.recoveryMs ?? RECOVERY_INTERVAL_MS,
      now: deps.now ?? Date.now,
      log: deps.log ?? ((m) => console.warn(`[catalog-sync] ${m}`)),
    }
  }

  /** Último estado conocido de la conexión con el backend (null si aún no se sabe). */
  get online(): boolean | null {
    return this.lastOnline
  }

  /** Registra pasivamente el estado (lo informa el endpoint de conectividad; no dispara sincronización). */
  setOnline(value: boolean): void {
    const recovered = value && this.lastOnline !== true
    this.lastOnline = value
    if (recovered) this.emit({ type: 'online' })
  }

  /**
   * Renovador de sesión (la caja renueva el JWT con su secreto de dispositivo). Si está, un token vencido o rechazado
   * se renueva en lugar de olvidarse. Devuelve si logró un token nuevo (que el renovador deja en `remember`).
   */
  setRenewer(renewer: ((tenantId: string) => Promise<boolean>) | null): void {
    this.renewer = renewer
  }

  /** Validador pasivo de la sesión de la caja: se invoca por tenant en cada ciclo (él decide si ya pasaron 24 h). */
  setValidator(validator: ((tenantId: string) => Promise<void>) | null): void {
    this.validator = validator
  }

  private async tryRenew(tenantId: string): Promise<boolean> {
    if (!this.renewer) return false
    try {
      return await this.renewer(tenantId)
    } catch {
      return false
    }
  }

  /** Suscribe a los eventos del syncer. Devuelve la función para desuscribirse. */
  subscribe(listener: (event: SyncerEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: SyncerEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch (err) {
        this.deps.log(`listener falló: ${(err as Error).message}`)
      }
    }
  }

  /** Último Authorization vigente del tenant (solo en memoria), o null si no hay o venció. */
  getAuthorization(tenantId: string): string | null {
    const entry = this.tokens.get(tenantId)
    if (!entry) return null
    if (entry.exp !== null && entry.exp * 1000 <= this.deps.now()) return null
    return entry.authorization
  }

  get inRecovery(): boolean {
    return this.recoveryTimer !== null
  }

  hasTenant(tenantId: string): boolean {
    return this.tokens.has(tenantId)
  }

  /** Guarda el último Authorization del tenant y arranca el timer si hace falta. */
  remember(tenantId: string, authorization: string): void {
    const changed = this.tokens.get(tenantId)?.authorization !== authorization
    this.tokens.set(tenantId, { authorization, exp: tokenExpiry(authorization) })
    this.start()
    if (changed) this.emit({ type: 'authorization', tenantId })
  }

  forget(tenantId: string): void {
    this.tokens.delete(tenantId)
    if (this.tokens.size === 0) this.stop()
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.syncAll(), this.deps.intervalMs())
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stopRecovery()
  }

  private stopRecovery(): void {
    if (this.recoveryTimer) clearInterval(this.recoveryTimer)
    this.recoveryTimer = null
  }

  private startRecovery(): void {
    if (this.recoveryTimer) return
    this.recoveryTimer = setInterval(() => void this.probeAndSync(), this.deps.recoveryMs)
    this.recoveryTimer.unref?.()
  }

  private async probeAndSync(): Promise<void> {
    const status = await checkBackend({
      fetchFn: this.deps.fetchFn,
      backendUrl: this.deps.backendUrl(),
    })
    const recovered = status.online && this.lastOnline !== true
    this.lastOnline = status.online
    if (recovered) this.emit({ type: 'online' })
    if (status.online) await this.syncAll()
  }

  /** Sincroniza todos los tenants con token vigente. Nunca lanza. */
  async syncAll(): Promise<void> {
    if (this.running) return
    this.running = true
    let anyFailed = false
    try {
      for (const [tenantId, initial] of [...this.tokens]) {
        let entry = initial
        void this.validator?.(tenantId)?.catch(() => {}) // validación pasiva de la caja (como mucho 1 vez cada 24 h)
        if (entry.exp !== null && entry.exp * 1000 <= this.deps.now()) {
          // vencido: la caja lo renueva sola; sin caja se espera una nueva request autenticada
          const renewed = (await this.tryRenew(tenantId)) ? this.tokens.get(tenantId) : undefined
          if (!renewed || (renewed.exp !== null && renewed.exp * 1000 <= this.deps.now())) {
            this.forget(tenantId)
            continue
          }
          entry = renewed
        }
        const result = await this.syncTenant(tenantId, entry.authorization)
        if (result === 'unauthorized') {
          if (!(await this.tryRenew(tenantId))) this.forget(tenantId) // rechazado: renovar una vez o olvidar
        } else if (result === 'failed') anyFailed = true
      }
    } catch (err) {
      anyFailed = true
      this.deps.log(`error inesperado: ${(err as Error).message}`)
    } finally {
      this.running = false
    }

    if (anyFailed) {
      this.lastOnline = false
      this.startRecovery()
    } else if (this.tokens.size > 0) {
      const recovered = this.lastOnline !== true
      this.lastOnline = true
      this.stopRecovery()
      if (recovered) this.emit({ type: 'online' })
    }
  }

  /**
   * Delta de stock antes de los condicionales: si hay versión de stock (del ETag de `products`) se pide
   * `/api/products/stock?since=` y se fusiona en SQLite; el ETag se recompone para que el siguiente ciclo dé 304.
   * Cualquier respuesta que no sea un 200 válido (410 versión vencida, 400, 404, …) borra el ETag de `products`: el
   * catálogo se baja completo. Una falla de red se ignora (la ruta de productos decide si el ciclo falló).
   */
  private async syncStockDelta(store: CatalogStore, tenantId: string, authorization: string): Promise<void> {
    try {
      const current = parseProductsEtag(store.getEtag('products'))
      if (!current) return
      const res = await this.deps.fetchFn(`${this.deps.backendUrl()}/api/products/stock?since=${current.stock}`, {
        headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      })
      const delta = res.status === 200 ? parseStockDelta(await res.text()) : null
      if (!delta) {
        await res.body?.cancel().catch(() => {})
        store.setEtag('products', null)
        this.deps.log(`delta de stock descartado (${res.status}) para ${tenantId}; se baja el catálogo completo`)
        return
      }
      store.applyStockDelta(delta.items)
      const next = delta.version >= current.stock ? withStockVersion(store.getEtag('products'), delta.version) : null
      if (next) store.setEtag('products', next)
      else store.setEtag('products', null) // la versión retrocedió (backend reiniciado): catálogo completo
    } catch {
      /* red caída / timeout / SQLite: la ruta de productos decide el resultado del ciclo */
    }
  }

  private async syncTenant(tenantId: string, authorization: string): Promise<TenantResult> {
    const store = this.deps.getStore(tenantId)
    if (!store) return 'ok' // sin caché no hay nada que refrescar

    const routes: { path: string; route: CatalogRoute; optional?: boolean; permissioned?: boolean }[] = [
      { path: '/api/products', route: { kind: 'products' } },
      { path: '/api/promotions', route: { kind: 'promotions' } },
      // Configuración que el POS necesita sin conexión. No crítica: un 404 (backend viejo) o un error no dispara la
      // recuperación; si la red cayó ya lo detectan products/promotions.
      { path: '/api/business/config/mp_offline', route: { kind: 'setting', key: 'mp_offline' }, optional: true },
      // Medios de pago del cobro (teclas, colores, nombres) para poder cobrar sin conexión. No crítica: un backend
      // anterior responde 404 y el POS usa Efectivo/MercadoPago de respaldo.
      { path: '/api/payment-methods/active', route: { kind: 'paymentMethods' }, optional: true },
      // Clientes activos con su deuda (crédito/fiado) y sus campos extra. Requieren permiso (CLIENTES_VER o POS_CREDITO_USAR):
      // un 403 de permiso NO es "no autorizado" (no se olvida el token); un 404 (backend viejo) tampoco es un fallo.
      { path: '/api/customers?onlyActive=true', route: { kind: 'customers' }, optional: true, permissioned: true },
      { path: '/api/customers/fields', route: { kind: 'customerFields' }, optional: true, permissioned: true },
      // Apartados de caja (sugeridos del cierre sin conexión). Mismo criterio: 403 de permiso o 404 no son un fallo.
      { path: '/api/cash-set-aside-rules', route: { kind: 'cashRules' }, optional: true, permissioned: true },
      // Balanza: sin estas claves el POS no sabría interpretar una etiqueta estando sin conexión.
      // Caja: sin las `cash_*` no sabría sin conexión si trabaja por cajas ni cómo cerrarlas.
      ...[...SCALE_CONFIG_KEYS, ...CASH_CONFIG_KEYS].map(key => ({
        path: `/api/business/config/${key}`,
        route: { kind: 'setting', key } as CatalogRoute,
        optional: true,
      })),
    ]

    await this.syncStockDelta(store, tenantId, authorization)

    let failed = false
    for (const { path, route, optional, permissioned } of routes) {
      try {
        // Condicional: solo con snapshot local y ETag guardado por nosotros (products, promotions y configuración).
        const validator = storedValidatorOf(store, route)
        const res = await this.deps.fetchFn(`${this.deps.backendUrl()}${path}`, {
          headers: {
            Authorization: authorization,
            Accept: 'application/json',
            ...(validator ? { 'If-None-Match': validator } : {}),
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        })
        const etagKey = etagKeyOf(route)
        if (res.status === 304 && validator && etagKey) {
          // El backend confirma que el snapshot está al día: solo se renueva la fecha (no es un fallo ni activa la recuperación).
          await res.body?.cancel().catch(() => {})
          store.touch(etagKey)
          continue
        }
        if (res.status === 403 && (await isSubscriptionInactive(res))) return 'ok' // token válido: no se olvida (el outbox lo necesita)
        if (res.status === 403 && permissioned && !(await endedCodeOf(res))) continue // sin permiso para esta lectura: la sesión sigue válida
        if (res.status === 403) await reportEndedResponse(tenantId, res) // caja revocada/vencida: la sesión termina ya
        if (res.status === 401 || res.status === 403) return 'unauthorized'
        if (!res.ok) {
          if (!optional) failed = true
          continue
        }
        // Sin header ETag en el 200 (backend viejo) se borra el guardado: comportamiento de antes.
        if (!applyCatalogPayload(store, route, await res.text(), etagKey ? res.headers.get('etag') : undefined) && !optional) failed = true
      } catch {
        if (!optional) failed = true // red caída / timeout
      }
    }
    return failed ? 'failed' : 'ok'
  }
}

/**
 * 403 `SUBSCRIPTION_INACTIVE`: el negocio no tiene suscripción activa, pero el token es válido. No es "no autorizado":
 * olvidarlo dejaría sin credencial al outbox, que sigue subiendo lo pendiente (`/api/sync/batch` siempre se permite).
 */
async function isSubscriptionInactive(res: Response): Promise<boolean> {
  try {
    return ((await res.clone().json()) as { code?: unknown } | null)?.code === SUBSCRIPTION_INACTIVE_CODE
  } catch {
    return false
  }
}

const globalRef = globalThis as typeof globalThis & { __omeroCatalogSyncer?: CatalogSyncer }

/** Singleton del proceso (sobrevive a recargas de módulos en dev). */
export function getSyncer(): CatalogSyncer {
  return (globalRef.__omeroCatalogSyncer ??= new CatalogSyncer())
}
