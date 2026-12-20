import { proxyToBackend } from '../backend-proxy'
import { applyMovements, emptySummary, expectedFromSummary, type LocalMovement, type SummaryCatalog, type SummaryMethod, type SummaryProduct } from '../cash/summary'
import type { CashFund, CashSession, CashSummary } from '../cash/types'
import { CASH_FUNDS_SETTING, parseEnvelopeData, PAYMENT_METHODS_SETTING } from '../catalog/snapshot'
import { getCatalogStore } from '../catalog/store-registry'
import { permissionsFromAuthHeader } from '../catalog/tenant'
import type { CashContext } from './cash-proxy'
import { findCashSession, summaryKey } from './cash-state'
import { rememberSession } from './outbox-runtime'
import type { OutboxRow } from './types'

/**
 * `GET /api/cash-sessions/{id}/summary` en el POS de escritorio: lo que informa el backend más lo guardado en la caja que
 * todavía no refleja. Sin conexión (o si el backend aún no conoce una caja abierta acá) se calcula con el último resumen
 * conocido —o desde cero— y el outbox (`X-Omero-Cache: hit`). La respuesta suma `local` (de dónde salen las cifras).
 */

const UNAVAILABLE = new Set([502, 503, 504])

interface Snapshot {
  userId: string
  /** Momento en que se pidió: lo enviado desde entonces se suma encima. */
  requestedAt: string
  summary: CashSummary
}

function respond(summary: CashSummary, offline: boolean): Response {
  return new Response(JSON.stringify({ success: true, data: summary }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(offline ? { 'X-Omero-Cache': 'hit' } : {}) },
  })
}

function parseJson(text: string | null | undefined): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const isSummary = (v: unknown): v is CashSummary => {
  const s = v as Partial<CashSummary> | null
  return !!s && typeof s === 'object' && !!s.session && !!s.salesByGroup && !!s.creditCollections && !!s.expenses
    && Array.isArray(s.salesByMethod) && typeof s.fundsEnabled === 'boolean' && Array.isArray(s.funds)
}

/** Medios de pago, productos y fondos de la caché del catálogo. */
export function summaryCatalog(tenantId: string): SummaryCatalog {
  const store = getCatalogStore(tenantId)
  const setting = (key: string) => parseJson(store?.getSetting(key)?.json)
  const methods = setting(PAYMENT_METHODS_SETTING)
  const funds = setting(CASH_FUNDS_SETTING)
  const products = new Map<string, SummaryProduct | null>()
  return {
    methods: Array.isArray(methods) ? (methods as SummaryMethod[]).filter((m) => typeof m?.id === 'string') : [],
    funds: Array.isArray(funds) ? (funds as CashFund[]).filter((f) => typeof f?.id === 'string') : null,
    product: (code) => {
      if (!products.has(code)) {
        const p = parseJson(store?.findProduct(code)) as {
          categoryId?: unknown; costPrice?: unknown; category?: { businessId?: unknown } | null
        } | null
        products.set(code, p ? {
          categoryId: typeof p.categoryId === 'string' ? p.categoryId : null,
          businessId: typeof p.category?.businessId === 'string' ? p.category.businessId : null,
          costPrice: typeof p.costPrice === 'number' ? p.costPrice : 0,
        } : null)
      }
      return products.get(code)!
    },
  }
}

/** `cash_show_expected` cacheado; sin dato se muestra (default del contrato). */
function cachedShowExpected(tenantId: string): boolean {
  const entry = parseJson(getCatalogStore(tenantId)?.getSetting('cash_show_expected')?.json) as { value?: unknown } | null
  return !(typeof entry?.value === 'string' && entry.value.trim().toLowerCase() === 'false')
}

/** `cash_funds_enabled` cacheado; sin dato, apagado (default del contrato): el cierre usa solo el retiro General. */
function cachedFundsEnabled(tenantId: string): boolean {
  const entry = parseJson(getCatalogStore(tenantId)?.getSetting('cash_funds_enabled')?.json) as { value?: unknown } | null
  return typeof entry?.value === 'string' && entry.value.trim().toLowerCase() === 'true'
}

function movementsOf(rows: OutboxRow[]): LocalMovement[] {
  return rows.flatMap((row) => {
    const payload = parseJson(row.payload) as Record<string, unknown> | null
    return payload ? [{ type: row.type as LocalMovement['type'], clientId: row.clientId, createdAt: row.createdAt, payload }] : []
  })
}

function snapshotOf(ctx: CashContext, sessionId: string): Snapshot | null {
  const s = parseJson(ctx.store.getMeta(summaryKey(sessionId))) as Snapshot | null
  return s && s.userId === ctx.userId && isSummary(s.summary) ? s : null
}

interface Merge {
  base: CashSummary
  rows: OutboxRow[]
  /** Caja según el estado local (lo encolado manda); null si ya no está abierta ni en cierre. */
  session: CashSession | null
  /** false = cifras del backend: se respeta su decisión de mostrar el esperado. */
  offline: boolean
  snapshotAt: string | null
  incomplete: boolean
}

function merge(ctx: CashContext, m: Merge): CashSummary {
  // Sin conexión también sin movimientos: los fondos del catálogo tienen que figurar para cargar el retiro.
  const summary = m.rows.length || m.offline
    ? applyMovements(m.base, movementsOf(m.rows), summaryCatalog(ctx.tenantId), m.offline)
    : { ...m.base }
  let recompute = m.rows.length > 0 || m.offline
  if (m.session) {
    summary.session = { ...summary.session, status: m.session.status, cutAt: m.session.cutAt ?? summary.session.cutAt }
    // El fondo "a definir" se completa acá cuando se confirma sin conexión el cierre anterior.
    if (m.session.openingAmount !== null && summary.openingAmount === null) {
      summary.openingAmount = m.session.openingAmount
      summary.session.openingAmount = m.session.openingAmount
      recompute = true
    }
  }
  if (recompute) {
    // Cierre a ciegas: el esperado solo se muestra si el backend lo mandó, o con CAJAS_VER.
    const visible = summary.showExpected
      || (m.base.expectedCash !== null && m.base.expectedCash !== undefined)
      || !!permissionsFromAuthHeader(ctx.authorization)?.includes('CAJAS_VER')
    summary.expectedCash = visible ? expectedFromSummary(summary) : null
  }
  summary.local = {
    offline: m.offline,
    pendingCount: m.rows.filter((r) => r.status === 'PENDING').length,
    snapshotAt: m.snapshotAt,
    incomplete: m.incomplete,
  }
  return summary
}

/** La misma request para la caja vigente (el backend puede haber asignado otro id al sincronizar la apertura). */
function forSession(request: Request, sessionId: string): Request {
  const url = new URL(request.url)
  url.pathname = `/api/cash-sessions/${sessionId}/summary`
  return new Request(url, { headers: request.headers })
}

function offlineSummary(ctx: CashContext, sessionId: string): CashSummary | null {
  const snapshot = snapshotOf(ctx, sessionId)
  const session = findCashSession(ctx.store, ctx.userId, sessionId)?.session ?? null
  if (!snapshot && !session) return null
  const base = snapshot?.summary ?? { ...emptySummary(session!, cachedShowExpected(ctx.tenantId), cachedFundsEnabled(ctx.tenantId)), controlEnabled: true }
  // Sin resumen del backend, el cálculo está completo solo si la caja todavía ni se subió: nadie más pudo cargarle algo.
  const open = ctx.store.getByClientId(sessionId)
  const onlyHere = open?.type === 'CASH_SESSION_OPEN' && open.status === 'PENDING'
  return merge(ctx, {
    base,
    rows: ctx.store.cashMovementRows(sessionId, snapshot?.requestedAt ?? null),
    session,
    offline: true,
    snapshotAt: snapshot?.requestedAt ?? null,
    incomplete: !snapshot && !onlyHere,
  })
}

export async function handleSummary(request: Request, ctx: CashContext, requested: string): Promise<Response> {
  const sessionId = ctx.store.resolveCashSessionId(requested)
  const ask = async () => {
    const since = new Date().toISOString()
    return { since, upstream: await proxyToBackend(forSession(request, sessionId)) }
  }
  let attempt = await ask()
  // Algo se subió mientras se consultaba: no se sabe si la respuesta lo incluye. Se pide una vez más.
  if (attempt.upstream.status === 200
    && ctx.store.cashMovementRows(sessionId, attempt.since).some((r) => r.status !== 'PENDING')) {
    await attempt.upstream.body?.cancel().catch(() => {})
    attempt = await ask()
  }
  const { since, upstream } = attempt

  // El backend todavía no conoce una caja que se abrió acá y no se subió.
  const unsynced = upstream.status === 404 && ctx.store.getByClientId(sessionId)?.status === 'PENDING'
  if (UNAVAILABLE.has(upstream.status) || unsynced) {
    try {
      const local = offlineSummary(ctx, sessionId)
      if (!local) return upstream
      await upstream.body?.cancel().catch(() => {})
      return respond(local, true)
    } catch (err) {
      console.warn(`[caja] no se pudo calcular el resumen local: ${(err as Error).message}`)
      return upstream
    }
  }
  if (upstream.status !== 200) return upstream

  let text: string
  try {
    text = await upstream.text()
  } catch {
    return new Response(JSON.stringify({ success: false, error: 'No se pudo conectar con el servidor.' }), {
      status: 502, headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    const server = parseEnvelopeData(text)
    if (isSummary(server)) {
      rememberSession(ctx.tenantId, ctx.authorization)
      const rows = ctx.store.cashMovementRows(sessionId, since)
      // Solo se guarda como base una respuesta sin ambigüedad (nada se subió mientras tanto).
      if (rows.every((r) => r.status === 'PENDING')) {
        const snapshot: Snapshot = { userId: ctx.userId, requestedAt: since, summary: server }
        ctx.store.setMeta(summaryKey(sessionId), JSON.stringify(snapshot))
      }
      const session = findCashSession(ctx.store, ctx.userId, sessionId)?.session ?? null
      // Lo subido durante la consulta se da por incluido: solo se suma lo que sigue pendiente.
      return respond(merge(ctx, {
        base: server, rows: rows.filter((r) => r.status === 'PENDING'), session, offline: false, snapshotAt: since, incomplete: false,
      }), false)
    }
  } catch (err) {
    console.warn(`[caja] no se pudo completar el resumen con lo local: ${(err as Error).message}`)
  }
  return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}
