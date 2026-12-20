import { randomUUID } from 'node:crypto'
import { proxyToBackend } from '../backend-proxy'
import { CASH_CODE_MESSAGES } from '../cash/cashErrors'
import { closingTotals, fromCents, remainingCash, toCents } from '../cash/cashMath'
import type { CashFund, CashSession, CurrentSessions, MovementInput, MpReserveInput } from '../cash/types'
import { parseEnvelopeData, PAYMENT_METHODS_SETTING } from '../catalog/snapshot'
import { getCatalogStore } from '../catalog/store-registry'
import { tenantFromAuthHeader, userIdFromAuthHeader } from '../catalog/tenant'
import {
  applyCashRow, asCurrentSessions, deriveCurrent, findCashSession, NO_SESSIONS, saveServerState, type CloseLocalMeta,
} from './cash-state'
import { cachedFunds, withdrawalFundId } from './cash-funds'
import { handleSummary } from './cash-summary'
import { InvalidRequest, MAX_BODY_BYTES } from './outbox-proxy'
import { getOutboxStore } from './outbox-registry'
import { rememberSession } from './outbox-runtime'
import { getSender } from './outbox-sender'
import type { OutboxStore } from './outbox-store'
import type { CashOutboxType, OutboxRow } from './types'

/**
 * Caja en el POS de escritorio (contrato §5 y §6):
 *
 *   - `POST /api/cash-sessions`, `.../{id}/closing/start` y `.../{id}/closing` van SIEMPRE al outbox (como las ventas) y
 *     responden al instante con el estado local. El payload se arma campo por campo (lista blanca).
 *   - `GET /api/cash-sessions/current` consulta al backend y le aplica encima lo pendiente; sin conexión responde con el
 *     estado local (`X-Omero-Cache: hit`). Otros estados (409 control apagado, 401, 403, 404) pasan sin tocar.
 *   - `GET /api/cash-sessions/{id}/summary` igual (`cash-summary`).
 *
 * Devuelve `null` (→ proxy directo) si no hay sesión u outbox, o si no se pudo escribir: la caja jamás rompe el POS.
 */

export type CashRoute =
  | { kind: 'current'; terminalKey: string }
  | { kind: 'summary'; sessionId: string }
  | { kind: 'open' }
  | { kind: 'closingStart'; sessionId: string }
  | { kind: 'close'; sessionId: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UNAVAILABLE = new Set([502, 503, 504])
const MAX_MOVEMENTS = 200
const MAX_NOTE = 500
const MAX_DESCRIPTION = 255
const MAX_AMOUNT = 1_000_000_000_000

export function matchCashRoute(method: string, pathname: string, search: string): CashRoute | null {
  const verb = method.toUpperCase()
  const path = pathname.replace(/\/+$/, '')
  if (verb === 'GET') {
    const summary = /^\/api\/cash-sessions\/([^/]+)\/summary$/.exec(path)
    if (summary) return UUID.test(summary[1]) ? { kind: 'summary', sessionId: summary[1].toLowerCase() } : null
    if (path !== '/api/cash-sessions/current') return null
    const terminalKey = new URLSearchParams(search).get('terminalKey') ?? ''
    return UUID.test(terminalKey) ? { kind: 'current', terminalKey: terminalKey.toLowerCase() } : null
  }
  if (verb !== 'POST') return null
  if (path === '/api/cash-sessions') return { kind: 'open' }
  const closing = /^\/api\/cash-sessions\/([^/]+)\/closing(\/start)?$/.exec(path)
  if (!closing || !UUID.test(closing[1])) return null
  return { kind: closing[2] ? 'closingStart' : 'close', sessionId: closing[1].toLowerCase() }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  })
}

const ok = (data: unknown, status = 200, headers?: Record<string, string>) => json(status, { success: true, data }, headers)
const fail = (status: number, code: string) => json(status, { success: false, error: CASH_CODE_MESSAGES[code], code })

/* ── Lectura y validación del cuerpo (lista blanca) ──────────────────────── */

type Body = Record<string, unknown>

const isObj = (v: unknown): v is Body => v !== null && typeof v === 'object' && !Array.isArray(v)

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new InvalidRequest(`${field} inválido`)
  return value.toLowerCase()
}

function instant(value: unknown, field: string): string {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (Number.isNaN(ms)) throw new InvalidRequest(`${field} inválida`)
  return new Date(ms).toISOString()
}

/** Importe >= 0 a centavos. */
function amount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT) {
    throw new InvalidRequest(`${field} inválido`)
  }
  return fromCents(toCents(value))
}

function text(value: unknown, max: number): string | undefined {
  const v = typeof value === 'string' ? value.trim() : ''
  return v ? v.slice(0, max) : undefined
}

export function parseOpen(body: Body) {
  const terminalKind = body.terminalKind
  if (terminalKind !== 'DESKTOP' && terminalKind !== 'WEB') throw new InvalidRequest('Tipo de terminal inválido')
  if (body.kind !== 'MANUAL' && body.kind !== 'AUTO') throw new InvalidRequest('Tipo de apertura inválido')
  const openingAmount = body.openingAmount === undefined || body.openingAmount === null
    ? undefined
    : amount(body.openingAmount, 'El fondo inicial')
  const id = uuid(body.id, 'El id de la caja')
  const cutSessionId = body.cutSessionId === undefined || body.cutSessionId === null
    ? undefined
    : uuid(body.cutSessionId, 'La caja cortada')
  return {
    id,
    terminalKey: uuid(body.terminalKey, 'La terminal'),
    terminalKind: terminalKind as 'DESKTOP' | 'WEB',
    terminalLabel: text(body.terminalLabel, 80) ?? 'Caja',
    openedAt: instant(body.openedAt, 'La hora de apertura'),
    ...(openingAmount !== undefined ? { openingAmount } : {}),
    kind: body.kind as 'MANUAL' | 'AUTO',
    ...(cutSessionId && cutSessionId !== id ? { cutSessionId } : {}),
  }
}

function parseMovement(raw: unknown, i: number, funds: readonly CashFund[] | null): MovementInput {
  const where = `Movimiento ${i + 1}`
  if (!isObj(raw)) throw new InvalidRequest(`${where} inválido`)
  const type = raw.type
  if (type !== 'EXPENSE' && type !== 'PURCHASE' && type !== 'WITHDRAWAL') throw new InvalidRequest(`${where}: tipo inválido`)
  const value = amount(raw.amount, `${where}: el importe`)
  if (value <= 0) throw new InvalidRequest(`${where}: el importe debe ser mayor a 0`)
  const description = text(raw.description, MAX_DESCRIPTION)
  const movement: MovementInput = { id: uuid(raw.id, `${where}: id`), type, amount: value, ...(description ? { description } : {}) }
  if (type === 'EXPENSE') {
    // Compras y retiros son siempre efectivo: solo un gasto puede llevar otro medio.
    if (raw.paymentMethodId !== undefined) {
      movement.paymentMethodId = raw.paymentMethodId === null ? null : uuid(raw.paymentMethodId, `${where}: medio de pago`)
    }
    const businessId = text(raw.businessId, 64)
    if (businessId) movement.businessId = businessId
  }
  if (type === 'PURCHASE') {
    const purchaseId = text(raw.purchaseId, 64)
    if (purchaseId) movement.purchaseId = purchaseId
  }
  if (type === 'WITHDRAWAL') {
    // Sin fondo (o con uno ilegible) el retiro va a General: el outbox nunca rechaza un cierre por esto.
    const fundId = withdrawalFundId(raw, funds)
    if (fundId) movement.fundId = fundId
    if (raw.suggestedAmount !== undefined && raw.suggestedAmount !== null) {
      movement.suggestedAmount = amount(raw.suggestedAmount, `${where}: el sugerido`)
    }
  }
  return movement
}

/** Reservas en Mercado Pago del cierre: no mueven el cajón. Sin fondo legible no se pueden asignar a ninguno. */
function parseMpReserves(raw: unknown): MpReserveInput[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new InvalidRequest('Las reservas en Mercado Pago son inválidas')
  if (raw.length > MAX_MOVEMENTS) throw new InvalidRequest('Demasiadas reservas en un cierre')
  return raw.map((r, i): MpReserveInput => {
    const where = `Reserva ${i + 1}`
    if (!isObj(r)) throw new InvalidRequest(`${where} inválida`)
    const value = amount(r.amount, `${where}: el importe`)
    if (value <= 0) throw new InvalidRequest(`${where}: el importe debe ser mayor a 0`)
    const reserve: MpReserveInput = { id: uuid(r.id, `${where}: id`), fundId: uuid(r.fundId, `${where}: fondo`), amount: value }
    if (r.suggestedAmount !== undefined && r.suggestedAmount !== null) {
      reserve.suggestedAmount = amount(r.suggestedAmount, `${where}: el sugerido`)
    }
    return reserve
  })
}

export function parseClose(body: Body, funds: readonly CashFund[] | null = null) {
  if (!Array.isArray(body.movements)) throw new InvalidRequest('Faltan los movimientos del cierre')
  if (body.movements.length > MAX_MOVEMENTS) throw new InvalidRequest('Demasiados movimientos en un cierre')
  const expected = body.posExpectedCash
  if (expected !== null && expected !== undefined && (typeof expected !== 'number' || !Number.isFinite(expected))) {
    throw new InvalidRequest('El efectivo esperado es inválido')
  }
  const note = text(body.cashierNote, MAX_NOTE + 1)
  if (note && note.length > MAX_NOTE) throw new InvalidRequest(`El comentario admite hasta ${MAX_NOTE} caracteres`)
  const mpReserves = parseMpReserves(body.mpReserves)
  return {
    clientId: uuid(body.clientId, 'El id del cierre'),
    countedCash: amount(body.countedCash, 'El efectivo contado'),
    // Puede ser negativo (salieron más billetes de los que entraron).
    posExpectedCash: typeof expected === 'number' ? fromCents(toCents(expected)) : null,
    closedAt: instant(body.closedAt, 'La hora del cierre'),
    movements: body.movements.map((m, i) => parseMovement(m, i, funds)),
    ...(mpReserves.length ? { mpReserves } : {}),
    ...(note ? { cashierNote: note } : {}),
  }
}

/* ── Manejo ──────────────────────────────────────────────────────────────── */

export interface CashContext {
  tenantId: string
  userId: string
  authorization: string
  store: OutboxStore
}

function context(request: Request): CashContext | null {
  const authorization = request.headers.get('authorization')
  const tenantId = tenantFromAuthHeader(authorization)
  const userId = userIdFromAuthHeader(authorization)
  if (!tenantId || !userId || !authorization) return null
  const store = getOutboxStore(tenantId)
  return store ? { tenantId, userId, authorization, store } : null
}

async function handleCurrent(request: Request, ctx: CashContext, terminalKey: string): Promise<Response> {
  const since = new Date().toISOString()
  const upstream = await proxyToBackend(request)
  const offline = UNAVAILABLE.has(upstream.status)
  if (upstream.status !== 200 && !offline) return upstream

  if (offline) {
    try {
      const local = deriveCurrent(ctx.store, ctx.userId, terminalKey)
      await upstream.body?.cancel().catch(() => {})
      return ok(local, 200, { 'X-Omero-Cache': 'hit' })
    } catch (err) {
      console.warn(`[caja] no se pudo usar el estado local: ${(err as Error).message}`)
      return upstream
    }
  }

  let text: string
  try {
    text = await upstream.text()
  } catch {
    return json(502, { success: false, error: 'No se pudo conectar con el servidor.' }) // se cortó a mitad de la respuesta
  }
  try {
    const server = asCurrentSessions(parseEnvelopeData(text))
    if (server) {
      rememberSession(ctx.tenantId, ctx.authorization)
      saveServerState(ctx.store, ctx.userId, terminalKey, server, since)
      return ok(deriveCurrent(ctx.store, ctx.userId, terminalKey))
    }
  } catch (err) {
    console.warn(`[caja] no se pudo usar el estado local: ${(err as Error).message}`)
  }
  return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

/**
 * Hora de orden de una operación de caja: la informada, pero siempre posterior a las operaciones de caja del usuario que
 * siguen pendientes (un reloj que se atrasa no puede poner un cierre antes de su corte, ni una apertura antes del corte
 * de la caja anterior).
 */
function orderedAt(ctx: CashContext, requested: string): string {
  let ms = Date.parse(requested)
  for (const row of ctx.store.pendingCashRows()) {
    if (row.sourceUserId === ctx.userId) ms = Math.max(ms, Date.parse(row.createdAt) + 1)
  }
  return new Date(ms).toISOString()
}

function save(
  ctx: CashContext,
  type: CashOutboxType,
  clientId: string,
  payload: Body,
  at: string,
  localMeta: string | null = null,
): void {
  const input = { payload: JSON.stringify(payload), createdAt: orderedAt(ctx, at), localMeta }
  const { row, inserted } = ctx.store.enqueue({ type, clientId, sourceUserId: ctx.userId, ...input })
  if (!inserted && row.status === 'FAILED') ctx.store.requeueFailed(clientId, input)
  // Deja el token en memoria para el sender y dispara el envío (no bloquea la respuesta).
  rememberSession(ctx.tenantId, ctx.authorization)
  try {
    getSender().kick(ctx.tenantId)
  } catch (err) {
    console.warn(`[outbox] no se pudo iniciar el envío: ${(err as Error).message}`)
  }
}

/** La caja de una apertura ya encolada, para responder un reintento. */
function sessionOfOpenRow(ctx: CashContext, row: OutboxRow, terminalKey: string): CashSession | null {
  const state: CurrentSessions = deriveCurrent(ctx.store, ctx.userId, terminalKey)
  const id = row.serverId || row.clientId
  const current = [state.open, state.pendingClosing].find((s) => s?.id === id)
  if (current) return current
  const rebuilt = applyCashRow(NO_SESSIONS, row, terminalKey).open
  return rebuilt ? { ...rebuilt, status: 'CLOSED' } : null
}

function handleOpen(ctx: CashContext, body: Body): Response {
  const payload = parseOpen(body)
  const existing = ctx.store.getByClientId(payload.id)
  if (existing && existing.status !== 'FAILED') {
    const same = existing.type === 'CASH_SESSION_OPEN' && existing.sourceUserId === ctx.userId
    const session = same ? sessionOfOpenRow(ctx, existing, payload.terminalKey) : null
    return session ? ok({ ...session, queued: existing.status === 'PENDING' }) : fail(409, 'CASH_SESSION_CONFLICT')
  }
  const before = deriveCurrent(ctx.store, ctx.userId, payload.terminalKey)
  if (before.pendingClosing?.id === payload.id) return ok(before.pendingClosing)
  // La apertura que sigue a un corte siempre dice qué caja se cortó (también si el POS no lo mandó).
  const cut = payload.cutSessionId ? ctx.store.resolveCashSessionId(payload.cutSessionId) : before.pendingClosing?.id
  if (cut) payload.cutSessionId = cut
  if (before.open) {
    // Ya hay una abierta en este equipo: se devuelve esa… salvo que sea la que se acaba de cortar.
    if (before.open.id !== cut) return ok(before.open)
    if (before.pendingClosing) return fail(409, 'CASH_CLOSING_PENDING')
  }

  save(ctx, 'CASH_SESSION_OPEN', payload.id, payload, payload.openedAt)
  return ok({ ...deriveCurrent(ctx.store, ctx.userId, payload.terminalKey).open, queued: true }, 201)
}

function handleClosingStart(ctx: CashContext, sessionId: string, body: Body): Response {
  const cutAt = instant(body.cutAt, 'La hora del corte')
  const found = findCashSession(ctx.store, ctx.userId, sessionId)
  if (!found) return fail(404, 'CASH_SESSION_NOT_FOUND')
  if (found.session.status === 'CLOSING') return ok(found.session) // idempotente
  if (found.state.pendingClosing) return fail(409, 'CASH_CLOSING_PENDING')

  save(ctx, 'CASH_SESSION_CLOSING_START', randomUUID(), { sessionId, cutAt }, cutAt)
  return ok({ ...found.session, status: 'CLOSING', cutAt, queued: true })
}

/** ¿El medio es efectivo? Según los medios de pago cacheados; si no se conocen, no se asume que sale del cajón. */
function cashMethodChecker(tenantId: string): (paymentMethodId: string) => boolean {
  const cashIds = new Set<string>()
  try {
    const setting = getCatalogStore(tenantId)?.getSetting(PAYMENT_METHODS_SETTING)
    const methods: unknown = setting ? JSON.parse(setting.json) : []
    if (Array.isArray(methods)) {
      for (const m of methods as { id?: unknown; kind?: unknown }[]) {
        if (m?.kind === 'CASH' && typeof m.id === 'string') cashIds.add(m.id.toLowerCase())
      }
    }
  } catch (err) {
    console.warn(`[caja] no se pudieron leer los medios de pago: ${(err as Error).message}`)
  }
  return (id) => cashIds.has(id.toLowerCase())
}

function handleClose(ctx: CashContext, sessionId: string, body: Body): Response {
  const payload = parseClose(body, cachedFunds(ctx.tenantId))
  const existing = ctx.store.getByClientId(payload.clientId)
  if (existing && existing.status !== 'FAILED') {
    if (existing.type !== 'CASH_SESSION_CLOSE' || existing.sourceUserId !== ctx.userId || !existing.localMeta) {
      return fail(409, 'CASH_SESSION_CONFLICT')
    }
    const meta = JSON.parse(existing.localMeta) as CloseLocalMeta
    return ok({ session: meta.session, closing: null, duplicate: true, queued: existing.status === 'PENDING' })
  }

  const found = findCashSession(ctx.store, ctx.userId, sessionId)
  if (!found) return fail(404, 'CASH_SESSION_NOT_FOUND')
  if (found.session.status !== 'CLOSING') return fail(409, 'CASH_SESSION_NOT_CLOSING')

  const remaining = remainingCash({
    countedCash: payload.countedCash,
    ...closingTotals(payload.movements, cashMethodChecker(ctx.tenantId)),
  })
  if (remaining < 0) return fail(400, 'CASH_REMAINING_NEGATIVE')

  const session: CashSession = { ...found.session, status: 'CLOSED', closedAt: payload.closedAt }
  const meta: CloseLocalMeta = { remaining, session }
  save(ctx, 'CASH_SESSION_CLOSE', payload.clientId, { sessionId, ...payload }, payload.closedAt, JSON.stringify(meta))
  return ok({ session, closing: null, duplicate: false, queued: true })
}

export async function handleCashRequest(request: Request, route: CashRoute): Promise<Response | null> {
  const ctx = context(request)
  if (!ctx) return null
  if (route.kind === 'current') return handleCurrent(request, ctx, route.terminalKey)
  if (route.kind === 'summary') return handleSummary(request, ctx, route.sessionId)

  let raw: string
  try {
    raw = await request.clone().text()
  } catch {
    return null
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json(413, { success: false, error: 'El cuerpo supera 1 MB' })

  try {
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      throw new InvalidRequest('JSON inválido')
    }
    if (!isObj(body)) throw new InvalidRequest('El cuerpo debe ser un objeto JSON')
    if (route.kind === 'open') return handleOpen(ctx, body)
    const sessionId = ctx.store.resolveCashSessionId(route.sessionId)
    return route.kind === 'closingStart' ? handleClosingStart(ctx, sessionId, body) : handleClose(ctx, sessionId, body)
  } catch (err) {
    if (err instanceof InvalidRequest) return json(400, { success: false, error: err.message })
    console.warn(`[caja] no se pudo guardar en el outbox (${(err as Error).message}): proxy directo`)
    return null // el disco falló: mejor intentar directo que perder la operación
  }
}
