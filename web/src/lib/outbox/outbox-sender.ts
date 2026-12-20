import { reportEndedResponse } from '../device/session-ended'
import { getBackendUrl } from '../runtime'
import { getSyncer, type SyncerEvent } from '../catalog/syncer'
import { tenantFromAuthHeader, tokenExpiry } from '../catalog/tenant'
import { getTokenProvider, type Authorized } from '../device/token-provider'
import { CASH_CODE_MESSAGES } from '../cash/cashErrors'
import { acceptedEnd, cashSessionOf, cutSessionOf, foldSentRow, recordAcceptedEnd, summaryKey } from './cash-state'
import type { CashFund } from '../cash/types'
import { cachedFunds, upgradeCashClose } from './cash-funds'
import { getOutboxStore } from './outbox-registry'
import type { OutboxRow, OutboxType } from './types'
import type { OutboxStore } from './outbox-store'

/**
 * Sube el outbox al backend en segundo plano (solo desktop). Un sender por proceso, una cola por tenant:
 *  - Lotes de hasta `BATCH_SIZE` ítems PENDING, del más viejo al más nuevo → `POST /api/sync/batch`.
 *  - El resultado por ítem decide su estado (SENT / REVIEW / FAILED); un ítem malo no frena a los demás.
 *  - Fallos de transporte (red, timeout, 5xx, 404, respuesta inválida) → reintento a 30 s → 90 s → 270 s → 810 s y luego
 *    cada 810 s (los fallos consecutivos del tenant; un lote exitoso reinicia la cuenta).
 *  - Ítems que el backend no pudo resolver (`INTERNAL_ERROR`, no informados, o que dependen de uno así): se saltean y se
 *    sigue con el resto sin esperar; al terminar la pasada se reintentan con la misma escalera. Como el backend responde,
 *    un envío nuevo NO espera ese reintento. Si lo trabado es una operación de caja, en esa pasada solo siguen ventas,
 *    gastos y cobros (las demás operaciones de caja van después de ella, en orden).
 *  - 401/403 → se detiene y olvida el token (el POS debe iniciar sesión; lo pendiente NO se pierde).
 *  - El `Authorization` sale del `CatalogSyncer` (solo en memoria); jamás se guarda en disco.
 */

export const BATCH_SIZE = 50
export const BACKOFF_STEPS_MS = [30_000, 90_000, 270_000, 810_000] as const
export const SEND_TIMEOUT_MS = 30_000
const PURGE_EVERY_MS = 60 * 60 * 1000

export type BackendState = 'ok' | 'offline' | 'unsupported' | 'unauthorized'

export interface SenderState {
  backend: BackendState
  /** ISO del próximo reintento programado, o null. */
  nextAttemptAt: string | null
  /** Fallos consecutivos de transporte. */
  failures: number
}

export interface SenderDeps {
  fetchFn?: typeof fetch
  getStore?: (tenantId: string) => OutboxStore | null
  /** Fondos cacheados del negocio: convierten los retiros de cierres encolados por versiones anteriores. */
  getFunds?: (tenantId: string) => CashFund[] | null
  /** Test/compat: token síncrono del syncer. En producción se usa `authorize` (renueva con la sesión de la caja). */
  getAuthorization?: (tenantId: string) => string | null
  /** Devuelve un Authorization válido (renovando si hace falta) o por qué no. */
  authorize?: (tenantId: string) => Promise<Authorized>
  /** El backend rechazó el token: olvidar lo cacheado. */
  invalidateAuthorization?: (tenantId: string) => void
  forgetAuthorization?: (tenantId: string) => void
  /** Un 403 con el JWT pos: si es DEVICE_REVOKED/EXPIRED/LOGIN_REQUIRED, termina la sesión de la caja. */
  reportEnded?: (tenantId: string, res: Response) => Promise<unknown>
  backendUrl?: () => string
  now?: () => number
  log?: (message: string) => void
}

interface TenantQueue {
  running: boolean
  /** Alguien pidió enviar mientras corría un lote: hay que revisar de nuevo al terminar. */
  again: boolean
  timer: ReturnType<typeof setTimeout> | null
  failures: number
  backend: BackendState
  nextAttemptAt: number | null
  batchSize: number
  lastPurge: number
  /** Se pidió un envío FORZADO (conexión recuperada / token nuevo) mientras corría uno: si ese falla, se reintenta ya. */
  forceAgain: boolean
  /** Ya se reintentó UNA vez tras un 401/403 renovando la sesión (se limpia con el primer éxito). */
  authRetried: boolean
  /** Pasada en curso: ids que quedaron esperando y cajas de las que depende algo trabado. */
  deferred: Set<string>
  blockedSessions: Set<string>
  /** Quedó trabada una operación de caja: los lotes siguientes de la pasada llevan solo movimientos. */
  cashBlocked: boolean
  /** Ítems resueltos en la pasada, y si quedó esperando algo que no es de caja (indicio de problema del servidor). */
  passProcessed: number
  passTrouble: boolean
  /** El reintento programado es solo por ítems trabados (el backend responde): un envío nuevo no lo espera. */
  blockedOnly: boolean
}

/** Espera antes del reintento número `failures` (1 = primer fallo). */
export function backoffDelayMs(failures: number): number {
  const i = Math.min(Math.max(failures, 1), BACKOFF_STEPS_MS.length) - 1
  return BACKOFF_STEPS_MS[i]
}

interface ItemResult {
  clientId: string
  status: 'CREATED' | 'DUPLICATE' | 'REJECTED'
  entityId?: string | null
  review?: unknown
  error?: { code?: string; message?: string } | null
}

/** `blocked` = solo quedan ítems que en esta pasada no se pudieron resolver. */
type SendOutcome = 'progress' | 'idle' | 'blocked' | 'failed' | 'stopped'

/** Campo del ítem de `/api/sync/batch` donde viaja el payload de cada tipo. */
const PAYLOAD_KEY: Record<OutboxType, string> = {
  SALE: 'sale',
  EXPENSE: 'expense',
  CREDIT_COLLECTION: 'creditCollection',
  CASH_SESSION_OPEN: 'cashSessionOpen',
  CASH_SESSION_CLOSING_START: 'cashClosingStart',
  CASH_SESSION_CLOSE: 'cashClose',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class OutboxSender {
  private readonly queues = new Map<string, TenantQueue>()
  private readonly deps: Required<SenderDeps>

  constructor(deps: SenderDeps = {}) {
    this.deps = {
      fetchFn: deps.fetchFn ?? fetch,
      getStore: deps.getStore ?? ((tenantId) => getOutboxStore(tenantId)),
      getFunds: deps.getFunds ?? ((tenantId) => cachedFunds(tenantId)),
      getAuthorization: deps.getAuthorization ?? ((tenantId) => getSyncer().getAuthorization(tenantId)),
      authorize:
        deps.authorize ??
        (deps.getAuthorization
          ? async (tenantId) => {
              const a = deps.getAuthorization!(tenantId)
              return a ? { ok: true, authorization: a, kind: 'pos' } : { ok: false, reason: 'unauthorized' }
            }
          : (tenantId) => getTokenProvider().authorize(tenantId)),
      invalidateAuthorization: deps.invalidateAuthorization ?? ((tenantId) => getTokenProvider().invalidate(tenantId)),
      forgetAuthorization: deps.forgetAuthorization ?? ((tenantId) => getSyncer().forget(tenantId)),
      reportEnded: deps.reportEnded ?? ((tenantId, res) => reportEndedResponse(tenantId, res)),
      backendUrl: deps.backendUrl ?? getBackendUrl,
      now: deps.now ?? Date.now,
      log: deps.log ?? ((m) => console.warn(`[outbox-sender] ${m}`)),
    }
  }

  private queue(tenantId: string): TenantQueue {
    let q = this.queues.get(tenantId)
    if (!q) {
      q = {
        running: false,
        again: false,
        timer: null,
        failures: 0,
        backend: 'ok',
        nextAttemptAt: null,
        batchSize: BATCH_SIZE,
        lastPurge: 0,
        authRetried: false,
        forceAgain: false,
        deferred: new Set(),
        blockedSessions: new Set(),
        cashBlocked: false,
        passProcessed: 0,
        passTrouble: false,
        blockedOnly: false,
      }
      this.queues.set(tenantId, q)
    }
    return q
  }

  state(tenantId: string): SenderState {
    const q = this.queues.get(tenantId)
    return {
      backend: q?.backend ?? 'ok',
      nextAttemptAt: q?.nextAttemptAt ? new Date(q.nextAttemptAt).toISOString() : null,
      failures: q?.failures ?? 0,
    }
  }

  /**
   * Pide enviar lo pendiente del tenant. Sin `force` respeta un reintento programado por un fallo de transporte (una venta
   * nueva no salta ese backoff); si el reintento es solo por ítems trabados, envía ya. Con `force` (conexión recuperada /
   * nuevo login) cancela el reintento y reinicia la cuenta de fallos.
   */
  kick(tenantId: string, options: { force?: boolean } = {}): void {
    const q = this.queue(tenantId)
    if (options.force) {
      this.clearTimer(q)
      q.failures = 0
      if (q.backend === 'offline' || q.backend === 'unsupported') q.backend = 'ok'
    }
    if (q.timer) {
      if (!q.blockedOnly) return // hay un reintento programado
      this.clearTimer(q) // lo trabado no frena lo nuevo
    }
    if (q.backend === 'unauthorized' && !options.force) return
    if (q.running) {
      q.again = true
      if (options.force) q.forceAgain = true // el envío en curso puede fallar justo antes de que volviera la conexión
      return
    }
    void this.run(tenantId)
  }

  /** Eventos del syncer: conexión recuperada → todos los tenants; token nuevo → ese tenant. */
  handleSyncerEvent(event: SyncerEvent): void {
    if (event.type === 'online') {
      for (const tenantId of this.queues.keys()) this.kick(tenantId, { force: true })
    } else {
      const q = this.queue(event.tenantId) // tras un reinicio el tenant aún no tiene cola: se crea al ver su token
      if (q.backend === 'unauthorized') {
        q.backend = 'ok'
        this.kick(event.tenantId, { force: true })
      } else {
        this.kick(event.tenantId)
      }
    }
  }

  /** Cancela los timers (tests / cierre). */
  stop(): void {
    for (const q of this.queues.values()) this.clearTimer(q)
  }

  private clearTimer(q: TenantQueue): void {
    if (q.timer) clearTimeout(q.timer)
    q.timer = null
    q.nextAttemptAt = null
  }

  private async run(tenantId: string): Promise<void> {
    const q = this.queue(tenantId)
    if (q.running) return
    q.running = true
    q.timer = null
    q.nextAttemptAt = null
    q.blockedOnly = false
    q.forceAgain = false
    try {
      let outcome: SendOutcome
      do {
        q.deferred = new Set()
        q.blockedSessions = new Set()
        q.cashBlocked = false
        q.passProcessed = 0
        q.passTrouble = false
        do {
          q.again = false
          outcome = await this.sendOne(tenantId, q)
        } while (outcome === 'progress' || ((outcome === 'idle' || outcome === 'blocked') && q.again))
        if ((outcome === 'failed' || outcome === 'blocked') && q.forceAgain) {
          // Llegó un "volvió la conexión" mientras este envío fallaba: reintentar ya, sin esperar el backoff.
          q.forceAgain = false
          q.failures = 0
          if (q.backend === 'offline' || q.backend === 'unsupported') q.backend = 'ok'
          outcome = 'progress'
        }
      } while (outcome === 'progress')
      if (outcome === 'blocked') {
        q.failures += 1
        q.backend = q.passProcessed === 0 && q.passTrouble ? 'offline' : 'ok'
        q.blockedOnly = true
      }
      if (outcome === 'failed' || outcome === 'blocked') this.scheduleRetry(tenantId, q)
    } catch (err) {
      this.deps.log(`error inesperado: ${(err as Error).message}`)
      q.failures += 1
      this.scheduleRetry(tenantId, q)
    } finally {
      q.running = false
    }
  }

  private scheduleRetry(tenantId: string, q: TenantQueue): void {
    const delay = backoffDelayMs(q.failures)
    q.nextAttemptAt = this.deps.now() + delay
    q.timer = setTimeout(() => void this.run(tenantId), delay)
    q.timer.unref?.()
  }

  /** Envía un lote. `progress` = quedan pendientes y conviene seguir; `idle` = nada que hacer. */
  private async sendOne(tenantId: string, q: TenantQueue): Promise<SendOutcome> {
    const store = this.deps.getStore(tenantId)
    if (!store) return 'idle'

    const batch = store.nextBatch(q.batchSize, q.deferred, q.cashBlocked)
    if (batch.length === 0) {
      this.maintenance(store, q)
      return q.deferred.size > 0 ? 'blocked' : 'idle'
    }

    const auth = await this.deps.authorize(tenantId)
    if (!auth.ok && auth.reason === 'unavailable') return this.transportFailure(q, 'offline') // sin red para renovar: backoff
    const authorization = auth.ok ? auth.authorization : null
    if (!authorization || tenantFromAuthHeader(authorization) !== tenantId || this.expired(authorization)) {
      this.deps.forgetAuthorization(tenantId)
      q.backend = 'unauthorized'
      return 'stopped'
    }

    const { items, unreadable } = this.buildItems(batch, tenantId)
    for (const row of unreadable) store.markFailed(row.clientId, 'Datos ilegibles en el outbox local')
    if (items.length === 0) return 'progress'

    store.markAttempt(items.map((i) => i.clientId))

    let res: Response
    try {
      res = await this.deps.fetchFn(`${this.deps.backendUrl()}/api/sync/batch`, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items }),
        redirect: 'manual',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
    } catch {
      return this.transportFailure(q, 'offline')
    }

    if (res.status === 401 || res.status === 403) {
      // 403 DEVICE_REVOKED/EXPIRED/LOGIN_REQUIRED con el JWT pos: la sesión de la caja terminó. El reintento de abajo ya no
      // renueva (el token-provider ve la sesión terminada) y pasa al camino sync-token; el scope sync no pasa por esa verificación.
      if (res.status === 403 && auth.ok && auth.kind === 'pos') await this.deps.reportEnded(tenantId, res)
      if (!q.authRetried) {
        // Puede ser un JWT vencido/rechazado: se renueva con la sesión de la caja y se reintenta UNA vez.
        q.authRetried = true
        this.deps.invalidateAuthorization(tenantId)
        return 'progress'
      }
      q.authRetried = false
      this.deps.forgetAuthorization(tenantId)
      q.backend = 'unauthorized'
      return 'stopped'
    }
    if (res.status === 404) return this.transportFailure(q, 'unsupported')
    if (res.status === 413 && q.batchSize > 1) {
      q.batchSize = Math.max(1, Math.floor(q.batchSize / 2)) // lote demasiado grande: partirlo, sin castigar
      return 'progress'
    }
    if (!res.ok) return this.transportFailure(q, 'offline')

    const results = await this.readResults(res)
    if (!results) return this.transportFailure(q, 'offline')

    return this.applyResults(store, q, batch, items, results)
  }

  private applyResults(
    store: OutboxStore,
    q: TenantQueue,
    batch: OutboxRow[],
    items: { clientId: string }[],
    results: ItemResult[],
  ): SendOutcome {
    const sentAt = new Date(this.deps.now()).toISOString()
    const byId = new Map(results.map((r) => [r.clientId, r]))
    const rows = new Map(batch.map((row) => [row.clientId, row]))
    /** Cajas con una operación anterior sin resolver (o que cambió de id): lo que depende de ella no se descarta. */
    const unresolved = new Set<string>(q.blockedSessions)
    /** Cajas que cambiaron de id en este lote: lo suyo se reenvía enseguida, ya reescrito. */
    const remapped = new Set<string>()
    /** El ítem sigue PENDING y se saltea el resto de la pasada. */
    const defer = (row: OutboxRow) => {
      q.deferred.add(row.clientId)
      const own = cashSessionOf(row)
      if (!own) {
        q.passTrouble = true
        return
      }
      q.cashBlocked = true
      unresolved.add(own)
      q.blockedSessions.add(own)
      const cut = cutSessionOf(row)
      if (cut) q.blockedSessions.add(cut)
    }
    // Una apertura que falló en el servidor deja pendientes a su caja Y a la que venía a cortar, también para las
    // operaciones que van ANTES en el lote (el corte de esa caja).
    const waitingOpen = new Set<string>()
    for (const { clientId } of items) {
      const row = rows.get(clientId)!
      const r = byId.get(clientId)
      if (row.type !== 'CASH_SESSION_OPEN' || (r && !(r.status === 'REJECTED' && r.error?.code === 'INTERNAL_ERROR'))) continue
      for (const id of [cashSessionOf(row), cutSessionOf(row)]) {
        if (id) waitingOpen.add(id)
      }
    }
    let processed = 0

    for (const { clientId } of items) {
      const row = rows.get(clientId)!
      const cashSession = cashSessionOf(row)
      const r = byId.get(clientId)
      if (!r) {
        defer(row) // el backend no lo informó
        continue
      }
      if (r.status === 'CREATED' || r.status === 'DUPLICATE') {
        const done = { serverId: String(r.entityId ?? ''), sentAt }
        const otherSession = row.type === 'CASH_SESSION_OPEN' && UUID.test(done.serverId) && done.serverId.toLowerCase() !== cashSession
        if (otherSession && unresolved.size > 0) {
          // El backend devolvió la caja anterior porque su corte todavía no entró: la apertura se reenvía después.
          defer(row)
          continue
        }
        store.runInTransaction(() => {
          if (r.review) store.markReview(clientId, done, JSON.stringify(r.review))
          else store.markSent(clientId, done)
          if (cashSession) this.settleCash(store, clientId, cashSession, done.serverId, unresolved, remapped)
        })
        processed++
      } else if (r.status === 'REJECTED') {
        if (r.error?.code === 'INTERNAL_ERROR') {
          defer(row) // fallo del servidor: se reintenta
        } else if (cashSession && row.type !== 'CASH_SESSION_OPEN'
          && (unresolved.has(cashSession) || waitingOpen.has(cashSession)
            || (r.error?.code === 'CASH_CLOSING_PENDING' && unresolved.size > 0))) {
          // Corte o cierre rechazado porque algo anterior (su apertura, su corte, el cierre previo) todavía no entró.
          if (!remapped.has(cashSession)) defer(row)
        } else if (row.type === 'CASH_SESSION_CLOSING_START' && cashSession && acceptedEnd(store, cashSession)) {
          // El corte ya había ocurrido (otro corte, la apertura siguiente, o la caja ya está cerrada): no es un error.
          store.markSent(clientId, { serverId: cashSession, sentAt })
          processed++
        } else {
          const code = r.error?.code ?? ''
          store.markFailed(clientId, CASH_CODE_MESSAGES[code] ?? r.error?.message ?? 'Rechazado por el backend')
          processed++
        }
      }
    }

    // Todo lo del lote quedó resuelto o salteado: se sigue de inmediato con lo que falte (sin backoff).
    if (processed > 0) {
      q.passProcessed += processed
      q.authRetried = false
      q.failures = 0
      q.backend = 'ok'
      q.batchSize = BATCH_SIZE
    }
    return store.counts().pending > 0 ? 'progress' : 'idle'
  }

  /**
   * Una operación de caja fue aceptada: si el backend usó otra caja para la apertura (ya había una abierta) se remapea lo
   * pendiente; se anota el corte o cierre aceptado y se actualiza el estado local; y confirmado el cierre se borra su
   * borrador. Nunca frena el envío.
   */
  private settleCash(
    store: OutboxStore,
    clientId: string,
    sessionId: string,
    serverId: string,
    unresolved: Set<string>,
    remapped: Set<string>,
  ): void {
    try {
      const row = store.getByClientId(clientId)
      if (!row) return
      if (row.type === 'CASH_SESSION_OPEN' && UUID.test(serverId) && serverId.toLowerCase() !== sessionId) {
        store.remapCashSession(sessionId, serverId.toLowerCase())
        unresolved.add(sessionId)
        remapped.add(sessionId)
      }
      recordAcceptedEnd(store, row)
      foldSentRow(store, row)
      if (row.type === 'CASH_SESSION_CLOSE') {
        store.deleteCashDraft(sessionId)
        store.deleteMeta(summaryKey(sessionId))
      }
    } catch (err) {
      this.deps.log(`no se pudo actualizar el estado de la caja: ${(err as Error).message}`)
    }
  }

  private transportFailure(q: TenantQueue, backend: 'offline' | 'unsupported'): SendOutcome {
    q.failures += 1
    q.backend = backend
    return 'failed'
  }

  private async readResults(res: Response): Promise<ItemResult[] | null> {
    try {
      const body = (await res.json()) as { success?: boolean; data?: { results?: ItemResult[] } }
      const results = body?.data?.results
      return body?.success && Array.isArray(results) ? results : null
    } catch {
      return null
    }
  }

  private buildItems(rows: OutboxRow[], tenantId: string) {
    const items: Record<string, unknown>[] = []
    const unreadable: OutboxRow[] = []
    for (const row of rows) {
      try {
        let payload = JSON.parse(row.payload) as Record<string, unknown>
        if (row.type === 'CASH_SESSION_CLOSE') payload = upgradeCashClose(payload, this.deps.getFunds(tenantId))
        items.push({
          type: row.type,
          clientId: row.clientId,
          createdAt: row.createdAt,
          sourceUserId: row.sourceUserId,
          [PAYLOAD_KEY[row.type]]: payload,
        })
      } catch {
        unreadable.push(row)
      }
    }
    return { items: items as ({ clientId: string } & Record<string, unknown>)[], unreadable }
  }

  private expired(authorization: string): boolean {
    const exp = tokenExpiry(authorization)
    return exp !== null && exp * 1000 <= this.deps.now()
  }

  private maintenance(store: OutboxStore, q: TenantQueue): void {
    const now = this.deps.now()
    if (now - q.lastPurge < PURGE_EVERY_MS) return
    q.lastPurge = now
    try {
      store.purge(new Date(now))
    } catch (err) {
      this.deps.log(`purga falló: ${(err as Error).message}`)
    }
  }
}

const globalRef = globalThis as typeof globalThis & { __omeroOutboxSender?: { sender: OutboxSender; unsubscribe: () => void } }

/** Singleton del proceso; se engancha a los eventos del syncer la primera vez. */
export function getSender(): OutboxSender {
  if (!globalRef.__omeroOutboxSender) {
    const sender = new OutboxSender()
    const unsubscribe = getSyncer().subscribe((event) => sender.handleSyncerEvent(event))
    globalRef.__omeroOutboxSender = { sender, unsubscribe }
  }
  return globalRef.__omeroOutboxSender.sender
}

/** Detiene el sender del proceso y lo desengancha del syncer (tests; un reinicio simulado). */
export function resetSender(): void {
  const current = globalRef.__omeroOutboxSender
  if (!current) return
  current.sender.stop()
  current.unsubscribe()
  delete globalRef.__omeroOutboxSender
}
