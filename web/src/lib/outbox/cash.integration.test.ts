// @vitest-environment node
/**
 * Caja en el POS de escritorio contra un backend HTTP REAL (falso, con el contrato de caja) y SQLite REAL: apertura →
 * ventas → cierre sin conexión, estado actual derivado, orden y partición de lotes, idempotencia, remapeo cuando el
 * backend ya tenía otra caja abierta, borrador de cierre, reinicio, web y degradación.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE as deleteCache } from '../../app/api/%5Flocal/cache/route'
import { DELETE as deleteDraftRoute, GET as getDraftRoute, PUT as putDraftRoute } from '../../app/api/%5Flocal/cash-drafts/[sessionId]/route'
import { GET as getOutbox } from '../../app/api/%5Flocal/outbox/route'
import { handleApiRequest } from '../data-layer'
import { closeAllCatalogStores, getCatalogStore } from '../catalog/store-registry'
import { getSyncer } from '../catalog/syncer'
import { closeAllOutboxStores, getOutboxStore } from './outbox-registry'
import { getSender, resetSender } from './outbox-sender'
import { saveServerState } from './cash-state'
import type { CurrentSessions } from '../cash/types'

const TENANT = '724c4579-ea83-4cef-9f37-bcfbfcc12268'
const USER = '99999999-aaaa-bbbb-cccc-000000000001'
const OTHER_USER = '99999999-aaaa-bbbb-cccc-000000000002'
const TERMINAL = '5b0e2c1a-1111-4222-8333-444455556666'
const CASH_METHOD = '00000000-0000-4000-8000-000000000901'
const FUND_B = '00000000-0000-4000-8000-0000000000b2'
const HOME_FUND = '00000000-0000-4000-8000-0000000000a1'
const RESERVE = '00000000-0000-4000-8000-0000000000c3'
const MP_METHOD = '00000000-0000-4000-8000-000000000902'

function token(userId = USER, tenantId = TENANT, exp = Math.floor(Date.now() / 1000) + 3600): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `Bearer ${b64({ alg: 'HS256' })}.${b64({ tenantId, userId, exp })}.sig`
}
const auth = token()

// ── backend falso (modelo mínimo del contrato) ───────────────────────────────
type Item = {
  type: string; clientId: string; createdAt: string; sourceUserId: string
  sale?: Record<string, unknown>; expense?: Record<string, unknown>; creditCollection?: Record<string, unknown>
  cashSessionOpen?: { id: string; terminalKey: string; openingAmount?: number; cutSessionId?: string }
  cashClosingStart?: { sessionId: string; cutAt: string }
  cashClose?: Record<string, unknown> & { sessionId: string; clientId: string }
}
interface Session { id: string; terminalKey: string; status: 'OPEN' | 'CLOSING' | 'CLOSED' }

const backend = {
  mode: 'ok' as 'ok' | 'down' | 'lose-response',
  batches: [] as Item[][],
  sessions: new Map<string, Session>(),
  accepted: new Map<string, string>(),
  /** Tipos que fallan con INTERNAL_ERROR la próxima vez. */
  failOnce: new Set<string>(),
  /** En qué caja quedó cada venta (clientId → id de caja, o 'AUTO_DAILY'). */
  sales: new Map<string, string>(),
  /** Tipos que se rechazan siempre. */
  reject: new Map<string, string>(),
  current: null as null | { status: number; body: unknown },
  direct: [] as string[],
}

function process_(item: Item): Record<string, unknown> {
  const rejected = (code: string, message = code) => ({ clientId: item.clientId, status: 'REJECTED', error: { code, message } })
  const done = (entityId: string, status = 'CREATED') => ({ clientId: item.clientId, status, entityId })
  if (backend.failOnce.delete(item.type)) return rejected('INTERNAL_ERROR')
  const forced = backend.reject.get(item.type)
  if (forced) return rejected(forced, 'texto crudo del servidor')
  const previous = backend.accepted.get(item.clientId)
  if (previous) return done(previous, 'DUPLICATE')
  const open = () => [...backend.sessions.values()].find((s) => s.status === 'OPEN')
  const otherClosing = (id: string) => [...backend.sessions.values()].some((x) => x.status === 'CLOSING' && x.id !== id)
  let entity = String(backend.accepted.size + 1)
  if (item.type === 'SALE') {
    // §6: caja inexistente → se crea sola si se puede; si no (hay otra abierta), caja automática del día (D7).
    const id = item.sale?.cashSessionId as string | undefined
    if (id && !backend.sessions.has(id) && !open()) backend.sessions.set(id, { id, terminalKey: TERMINAL, status: 'OPEN' })
    backend.sales.set(item.clientId, id && backend.sessions.has(id) ? id : 'AUTO_DAILY')
  }
  if (item.type === 'CASH_SESSION_OPEN') {
    const p = item.cashSessionOpen!
    // §6 cutSessionId: si sigue abierta, primero se corta; si no se puede (otro cierre pendiente), INTERNAL_ERROR.
    const cut = p.cutSessionId ? backend.sessions.get(p.cutSessionId) : undefined
    if (cut?.status === 'OPEN') {
      if (otherClosing(cut.id)) return rejected('INTERNAL_ERROR')
      cut.status = 'CLOSING'
    }
    // §6: una caja que ya existe (la creó una venta) se completa sin cambiar de estado.
    if (backend.sessions.has(p.id)) {
      backend.accepted.set(item.clientId, p.id)
      return done(p.id, 'DUPLICATE')
    }
    const existing = open()
    // Otra abierta: DUPLICATE con la existente, sin recordar el clientId (un reenvío se evalúa de nuevo).
    if (existing && existing.id !== p.id) return done(existing.id, 'DUPLICATE')
    backend.sessions.set(p.id, { id: p.id, terminalKey: p.terminalKey, status: 'OPEN' })
    entity = p.id
  } else if (item.type === 'CASH_SESSION_CLOSING_START') {
    const s = backend.sessions.get(item.cashClosingStart!.sessionId)
    if (!s) return rejected('CASH_SESSION_NOT_FOUND')
    // El contrato lo hace idempotente (§6 quater); se simula un backend que lo rechaza para cubrir la red del POS.
    if (s.status === 'CLOSED') return rejected('CASH_SESSION_NOT_CLOSING')
    if (s.status === 'CLOSING') {
      backend.accepted.set(item.clientId, s.id)
      return done(s.id, 'DUPLICATE')
    }
    if (otherClosing(s.id)) return rejected('CASH_CLOSING_PENDING')
    s.status = 'CLOSING'
    entity = s.id
  } else if (item.type === 'CASH_SESSION_CLOSE') {
    const s = backend.sessions.get(item.cashClose!.sessionId)
    if (!s || s.status !== 'CLOSING') return rejected('CASH_SESSION_NOT_CLOSING')
    s.status = 'CLOSED'
    entity = s.id
  }
  backend.accepted.set(item.clientId, entity)
  return done(entity)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url!, 'http://backend')
  const chunks: Buffer[] = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/api/health') return json(200, { status: 'UP' })
    if (backend.mode === 'down') return json(503, { success: false, error: 'caído' })
    if (url.pathname === '/api/cash-sessions/current') {
      return backend.current ? json(backend.current.status, backend.current.body) : json(404, { success: false })
    }
    if (url.pathname === '/api/sync/batch') {
      const items = JSON.parse(Buffer.concat(chunks).toString('utf8')).items as Item[]
      backend.batches.push(items)
      const results = items.map(process_)
      if (backend.mode === 'lose-response') {
        backend.mode = 'ok'
        return req.socket.destroy()
      }
      return json(200, { success: true, data: { results } })
    }
    backend.direct.push(`${req.method} ${url.pathname}`)
    return json(200, { success: true, data: { direct: true } })
  })
})

let dataDir: string
let backendUrl: string

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  backendUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omero-cash-int-'))
  Object.assign(backend, { mode: 'ok', batches: [], sales: new Map(), sessions: new Map(), accepted: new Map(), failOnce: new Set(), reject: new Map(), current: null, direct: [] })
  vi.stubEnv('OMERO_RUNTIME', 'desktop')
  vi.stubEnv('BACKEND_URL', backendUrl)
  vi.stubEnv('OMERO_DATA_DIR', dataDir)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  // Un envío en vuelo no puede llegarle al backend del test siguiente.
  backend.mode = 'down'
  await new Promise((r) => setTimeout(r, 40))
  resetSender()
  getSyncer().stop()
  getSyncer().forget(TENANT)
  closeAllOutboxStores()
  closeAllCatalogStores()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

// ── ayudas ───────────────────────────────────────────────────────────────────
const request = (method: string, p: string, body?: unknown, as: string | null = auth) =>
  new Request(`http://localhost:3000${p}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(as ? { authorization: as } : {}) },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })

async function call(method: string, p: string, body?: unknown, as: string | null = auth) {
  const res = await handleApiRequest(request(method, p, body, as))
  const parsed = (await res.json()) as { success: boolean; data?: any; error?: string; code?: string }
  return { status: res.status, cache: res.headers.get('x-omero-cache'), ...parsed }
}

const openBody = (id: string = randomUUID(), extra: Record<string, unknown> = {}) => ({
  id, terminalKey: TERMINAL, terminalKind: 'DESKTOP', terminalLabel: 'Caja 1', openedAt: new Date().toISOString(), kind: 'AUTO', ...extra,
})
const open = (id?: string, extra?: Record<string, unknown>) => call('POST', '/api/cash-sessions', openBody(id, extra))
const startClosing = (id: string, cutAt = new Date().toISOString()) => call('POST', `/api/cash-sessions/${id}/closing/start`, { cutAt })
const closeBody = (extra: Record<string, unknown> = {}) => ({
  clientId: randomUUID(), countedCash: 1000, posExpectedCash: 1000, closedAt: new Date().toISOString(), movements: [], ...extra,
})
const close = (id: string, body: unknown = closeBody()) => call('POST', `/api/cash-sessions/${id}/closing`, body)
const current = () => call('GET', `/api/cash-sessions/current?terminalKey=${TERMINAL}`)
const sell = (cashSessionId?: string) =>
  call('POST', '/api/sales', {
    items: [{ productId: '001', productName: 'Coca', quantity: 1, unitPrice: 100, total: 100 }],
    cashAmount: 100, mpAmount: 0, change: 0,
    ...(cashSessionId ? { cashSessionId, cashTerminalKey: TERMINAL } : {}),
  })

const store = () => getOutboxStore(TENANT)!
const rows = () => store().list({ limit: 200, includeDismissed: true }).slice().reverse()
const until = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout; filas: ${JSON.stringify(rows().map((r) => [r.type, r.status, r.error]))}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
const allSettled = () => until(() => store().counts().pending === 0)
/** El backend vuelve: se fuerza el envío (lo que hace el syncer al recuperar conexión). */
const reconnect = async () => {
  backend.mode = 'ok'
  getSender().kick(TENANT, { force: true })
  await allSettled()
}
const goOffline = () => { backend.mode = 'down' }
const sentItems = () => backend.batches.flat()

describe('apertura → ventas → cierre sin conexión', () => {
  it('todo se confirma al instante, el estado se deriva en la caja y al volver la red sube en orden y sin duplicados', async () => {
    goOffline()
    expect((await current()).data).toEqual({ open: null, pendingClosing: null, suggestedOpeningAmount: null })

    const a = randomUUID()
    const opened = await open(a, { openingAmount: 500, kind: 'MANUAL' })
    expect(opened.status).toBe(201)
    expect(opened.data).toMatchObject({ id: a, status: 'OPEN', openingAmount: 500, openingSource: 'MANUAL', userId: USER, queued: true })
    const sale = await sell(a)
    expect(sale.data).toMatchObject({ queued: true, cashSessionId: a })

    const cut = await startClosing(a)
    expect(cut.data).toMatchObject({ id: a, status: 'CLOSING' })
    const b = randomUUID()
    const next = await open(b)
    expect(next.data).toMatchObject({ id: b, status: 'OPEN', openingAmount: null, openingSource: 'PREVIOUS', previousSessionId: a })
    await sell(b)

    const offline = await current()
    expect(offline.cache).toBe('hit')
    expect(offline.data.open.id).toBe(b)
    expect(offline.data.pendingClosing.id).toBe(a)
    expect(offline.data.suggestedOpeningAmount).toBeNull()

    const closing = closeBody({ countedCash: 900, movements: [{ id: randomUUID(), type: 'WITHDRAWAL', amount: 600, withdrawalKind: 'HOME' }] })
    const closed = await close(a, closing)
    expect(closed.data).toMatchObject({ duplicate: false, queued: true, closing: null, session: { id: a, status: 'CLOSED' } })

    // El restante (900 − 600) completa el fondo de la caja nueva
    const after = (await current()).data
    expect(after).toMatchObject({ pendingClosing: null, suggestedOpeningAmount: 300, open: { id: b, openingAmount: 300, previousSessionId: a } })

    await reconnect()
    // La cola completa, en el orden en que pasó
    const delivered = rows().map((r) => r.type)
    expect(delivered).toEqual(['CASH_SESSION_OPEN', 'SALE', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_OPEN', 'SALE', 'CASH_SESSION_CLOSE'])
    const items = backend.batches.at(-1)!
    expect(items.map((i) => i.type)).toEqual(delivered)
    expect(items[0].cashSessionOpen).toMatchObject({ id: a, openingAmount: 500, kind: 'MANUAL', terminalKey: TERMINAL })
    expect(items[0].clientId).toBe(a)
    expect(items[1].sale).toMatchObject({ cashSessionId: a, cashTerminalKey: TERMINAL })
    expect(items[2].cashClosingStart).toMatchObject({ sessionId: a })
    expect(items[3].cashSessionOpen).not.toHaveProperty('openingAmount')
    expect(items[5].clientId).toBe(closing.clientId)
    expect(items[5].cashClose).toMatchObject({ sessionId: a, clientId: closing.clientId, countedCash: 900 })
    expect(rows().every((r) => r.status === 'SENT')).toBe(true)
    expect([...backend.sessions.values()].map((s) => s.status)).toEqual(['CLOSED', 'OPEN'])

    // Lo enviado queda incorporado al estado local aunque el backend vuelva a caer
    goOffline()
    expect((await current()).data).toMatchObject({ pendingClosing: null, open: { id: b }, suggestedOpeningAmount: 300 })
  })

  it('el estado sobrevive a la purga de lo enviado', async () => {
    const a = randomUUID()
    await open(a)
    await allSettled()
    store().purge(new Date(Date.now() + 30 * 24 * 3600 * 1000))
    expect(rows()).toEqual([])
    goOffline()
    expect((await current()).data.open.id).toBe(a)
  })

  it('reinicio con cierre pendiente: la cola, el estado y el borrador siguen ahí; el logout no borra el borrador', async () => {
    goOffline()
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    const draft = { sessionId: a, clientId: randomUUID(), step: 3, countedCash: 120, movements: [], updatedAt: new Date().toISOString() }
    const ctx = { params: Promise.resolve({ sessionId: a }) }
    await putDraftRoute(request('PUT', `/api/_local/cash-drafts/${a}`, draft), ctx)

    resetSender()
    getSyncer().forget(TENANT)
    closeAllOutboxStores()
    closeAllCatalogStores()
    expect((await deleteCache(request('DELETE', '/api/_local/cache'))).status).toBe(204)

    expect((await current()).data.pendingClosing.id).toBe(a)
    const again = await (await getDraftRoute(request('GET', `/api/_local/cash-drafts/${a}`), ctx)).json()
    expect(again.data).toEqual({ available: true, draft })

    // Al confirmar el backend, el borrador se borra solo
    await close(a)
    expect(store().getCashDraft(a)).not.toBeNull()
    await reconnect()
    expect(store().getCashDraft(a)).toBeNull()
  })
})

describe('idempotencia', () => {
  it('repetir apertura, corte y cierre no encola de nuevo', async () => {
    goOffline()
    const a = randomUUID()
    const body = openBody(a)
    expect((await call('POST', '/api/cash-sessions', body)).status).toBe(201)
    expect((await call('POST', '/api/cash-sessions', body)).status).toBe(200)
    // Otra apertura con una ya abierta: devuelve esa
    const other = await open()
    expect(other).toMatchObject({ status: 200, data: { id: a } })

    await startClosing(a)
    expect(await startClosing(a)).toMatchObject({ status: 200, data: { id: a, status: 'CLOSING' } })
    // Reintento de la apertura ya en cierre
    expect(await call('POST', '/api/cash-sessions', body)).toMatchObject({ status: 200, data: { id: a, status: 'CLOSING' } })

    const closing = closeBody()
    await close(a, closing)
    expect(await close(a, closing)).toMatchObject({ status: 200, data: { duplicate: true, queued: true, session: { id: a, status: 'CLOSED' } } })
    expect(await call('POST', '/api/cash-sessions', body)).toMatchObject({ status: 200, data: { id: a, status: 'CLOSED' } })
    expect(rows().map((r) => r.type)).toEqual(['CASH_SESSION_OPEN', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_CLOSE'])
  })

  it('respuesta perdida después de guardar: el reintento devuelve DUPLICATE', async () => {
    goOffline()
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    await close(a)
    backend.mode = 'lose-response'
    getSender().kick(TENANT, { force: true })
    await until(() => backend.batches.length >= 1)
    await reconnect()
    expect(rows().every((r) => r.status === 'SENT')).toBe(true)
    expect(backend.sessions.size).toBe(1)
  })

  it('un id de caja usado por otro usuario → conflicto', async () => {
    goOffline()
    const a = randomUUID()
    await open(a)
    expect(await call('POST', '/api/cash-sessions', openBody(a), token(OTHER_USER))).toMatchObject({ status: 409, code: 'CASH_SESSION_CONFLICT' })
  })

  it('un cierre rechazado por el backend se puede reintentar con el mismo id', async () => {
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    await allSettled()
    backend.reject.set('CASH_SESSION_CLOSE', 'CASH_REMAINING_NEGATIVE')
    const closing = closeBody()
    await close(a, closing)
    await until(() => store().counts().failed === 1)
    // El mensaje del rechazo es el propio en español, no el texto del servidor
    expect(store().getByClientId(closing.clientId)!.error).toContain('El restante no puede quedar negativo')
    expect((await current()).status).toBe(404) // (el backend falso no tiene current configurado)
    goOffline()
    expect((await current()).data.pendingClosing.id).toBe(a) // sigue pendiente

    backend.reject.clear()
    backend.mode = 'ok'
    expect(await close(a, closing)).toMatchObject({ status: 200, data: { duplicate: false } })
    await allSettled()
    expect(store().getByClientId(closing.clientId)!.status).toBe('SENT')
  })
})

describe('reglas de la caja sin conexión', () => {
  beforeEach(goOffline)

  it('un solo cierre pendiente por usuario y equipo (R3)', async () => {
    const a = randomUUID()
    const b = randomUUID()
    await open(a)
    await startClosing(a)
    await open(b)
    expect(await startClosing(b)).toMatchObject({ status: 409, code: 'CASH_CLOSING_PENDING', error: expect.stringContaining('Primero terminá') })
  })

  it('cerrar sin corte, o una caja desconocida', async () => {
    const a = randomUUID()
    await open(a)
    expect(await close(a)).toMatchObject({ status: 409, code: 'CASH_SESSION_NOT_CLOSING' })
    expect(await close(randomUUID())).toMatchObject({ status: 404, code: 'CASH_SESSION_NOT_FOUND' })
    expect(await startClosing(randomUUID())).toMatchObject({ status: 404, code: 'CASH_SESSION_NOT_FOUND' })
  })

  it('restante negativo: no se encola; solo los gastos en efectivo salen del cajón', async () => {
    getCatalogStore(TENANT)!.upsertSetting('payment_methods', JSON.stringify([
      { id: CASH_METHOD, name: 'Efectivo', kind: 'CASH' }, { id: MP_METHOD, name: 'MP', kind: 'MERCADOPAGO' },
    ]))
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    const expense = (amount: number, paymentMethodId?: string) => ({ id: randomUUID(), type: 'EXPENSE', amount, ...(paymentMethodId ? { paymentMethodId } : {}) })
    const negative = await close(a, closeBody({ countedCash: 100, movements: [expense(60, CASH_METHOD), { id: randomUUID(), type: 'PURCHASE', amount: 50 }] }))
    expect(negative).toMatchObject({ status: 400, code: 'CASH_REMAINING_NEGATIVE' })
    expect(rows()).toHaveLength(2)

    await close(a, closeBody({ countedCash: 100, movements: [expense(30, CASH_METHOD), expense(500, MP_METHOD), expense(20)] }))
    expect((await current()).data.suggestedOpeningAmount).toBe(50)
  })

  it('lista blanca: solo viajan los campos del contrato', async () => {
    const a = randomUUID()
    await open(a, { costo: 1, userId: OTHER_USER, openingAmount: null })
    await startClosing(a)
    const m = { id: randomUUID(), amount: 10.005, description: '  Retiro  ', paymentMethodId: CASH_METHOD, businessId: 'b1', purchaseId: 'p1', expenseId: 'x' }
    await close(a, closeBody({
      extra: 1, cashierNote: ' ok ', posExpectedCash: -20,
      mpReserves: [{ id: RESERVE, fundId: FUND_B, amount: 12.345, suggestedAmount: 7, nombre: 'x' }],
      movements: [
        { ...m, type: 'WITHDRAWAL', fundId: CASH_METHOD.toUpperCase(), withdrawalKind: 'SET_ASIDE', setAsideRuleId: 'otro', suggestedAmount: 5 },
        { ...m, id: randomUUID(), type: 'PURCHASE' },
        { ...m, id: randomUUID(), type: 'EXPENSE', paymentMethodId: null },
      ],
    }))
    const [opening, , closing] = rows().map((r) => JSON.parse(r.payload))
    expect(Object.keys(opening).sort()).toEqual(['id', 'kind', 'openedAt', 'terminalKey', 'terminalKind', 'terminalLabel'])
    expect(Object.keys(closing).sort()).toEqual(['cashierNote', 'clientId', 'closedAt', 'countedCash', 'movements', 'mpReserves', 'posExpectedCash', 'sessionId'])
    expect(closing.mpReserves).toEqual([{ id: RESERVE, fundId: FUND_B, amount: 12.35, suggestedAmount: 7 }])
    expect(closing).toMatchObject({ cashierNote: 'ok', posExpectedCash: -20 })
    expect(closing.movements[0]).toEqual({ id: m.id, type: 'WITHDRAWAL', amount: 10.01, description: 'Retiro', fundId: CASH_METHOD, suggestedAmount: 5 })
    expect(closing.movements[1]).toEqual({ id: expect.any(String), type: 'PURCHASE', amount: 10.01, description: 'Retiro', purchaseId: 'p1' })
    expect(closing.movements[2]).toEqual({ id: expect.any(String), type: 'EXPENSE', amount: 10.01, description: 'Retiro', paymentMethodId: null, businessId: 'b1' })
  })

  const bad: [string, () => Promise<{ status: number; error?: string }>][] = [
    ['JSON roto', () => call('POST', '/api/cash-sessions', '{')],
    ['no es un objeto', () => call('POST', '/api/cash-sessions', '[]')],
    ['id inválido', () => open('x')],
    ['terminal inválida', () => open(randomUUID(), { terminalKey: 'x' })],
    ['tipo de terminal', () => open(randomUUID(), { terminalKind: 'X' })],
    ['tipo de apertura', () => open(randomUUID(), { kind: 'AUTO_DAILY' })],
    ['fecha', () => open(randomUUID(), { openedAt: 'ayer' })],
    ['fondo negativo', () => open(randomUUID(), { openingAmount: -1 })],
    ['corte sin hora', () => call('POST', `/api/cash-sessions/${randomUUID()}/closing/start`, {})],
    ['sin movimientos', () => close(randomUUID(), closeBody({ movements: undefined }))],
    ['demasiados movimientos', () => close(randomUUID(), closeBody({ movements: Array(201).fill({}) }))],
    ['esperado inválido', () => close(randomUUID(), closeBody({ posExpectedCash: 'x' }))],
    ['nota larga', () => close(randomUUID(), closeBody({ cashierNote: 'a'.repeat(501) }))],
    ['contado negativo', () => close(randomUUID(), closeBody({ countedCash: -1 }))],
    ['movimiento no objeto', () => close(randomUUID(), closeBody({ movements: [1] }))],
    ['tipo de movimiento', () => close(randomUUID(), closeBody({ movements: [{ type: 'X' }] }))],
    ['importe cero', () => close(randomUUID(), closeBody({ movements: [{ id: randomUUID(), type: 'EXPENSE', amount: 0 }] }))],
    ['retiro con sugerido inválido', () => close(randomUUID(), closeBody({ movements: [{ id: randomUUID(), type: 'WITHDRAWAL', amount: 1, suggestedAmount: -1 }] }))],
    ['reservas que no son una lista', () => close(randomUUID(), closeBody({ mpReserves: 'x' }))],
    ['demasiadas reservas', () => close(randomUUID(), closeBody({ mpReserves: Array(201).fill({}) }))],
    ['reserva que no es un objeto', () => close(randomUUID(), closeBody({ mpReserves: [1] }))],
    ['reserva sin id', () => close(randomUUID(), closeBody({ mpReserves: [{ fundId: FUND_B, amount: 1 }] }))],
    ['reserva sin fondo', () => close(randomUUID(), closeBody({ mpReserves: [{ id: RESERVE, fundId: 'x', amount: 1 }] }))],
    ['reserva en cero', () => close(randomUUID(), closeBody({ mpReserves: [{ id: RESERVE, fundId: FUND_B, amount: 0 }] }))],
    ['reserva con sugerido inválido', () => close(randomUUID(), closeBody({ mpReserves: [{ id: RESERVE, fundId: FUND_B, amount: 1, suggestedAmount: -3 }] }))],
  ]
  it.each(bad)('400 en español: %s', async (_name, send) => {
    const r = await send()
    expect(r.status).toBe(400)
    expect(r.error).toBeTruthy()
    expect(rows()).toEqual([])
  })

  describe('fondos en el cierre', () => {
    const withdrawal = (extra: Record<string, unknown>) => ({ id: randomUUID(), type: 'WITHDRAWAL', amount: 10, ...extra })
    const closeWith = async (movements: Record<string, unknown>[], funds: unknown[] | null = [{ id: HOME_FUND, systemKey: 'HOME' }]) => {
      if (funds) getCatalogStore(TENANT)!.upsertSetting('cash_funds', JSON.stringify(funds))
      const a = randomUUID()
      await open(a)
      await startClosing(a)
      expect((await close(a, closeBody({ movements }))).status).toBe(200)
      return (JSON.parse(rows().at(-1)!.payload) as { movements: Record<string, unknown>[] }).movements
    }

    it('el retiro lleva fundId; sin fondo (General) no lleva nada; un fondo ilegible no rechaza el cierre', async () => {
      const m = await closeWith([withdrawal({ fundId: FUND_B }), withdrawal({}), withdrawal({ fundId: 'no-es-un-uuid' }), withdrawal({ fundId: 7 })])
      expect(m.map((x) => x.fundId)).toEqual([FUND_B, undefined, undefined, undefined])
    })

    it('un retiro de una versión anterior: HOME va al fondo Casa si se conoce, un apartado conserva su id y lo desconocido va a General', async () => {
      const rule = '00000000-0000-4000-8000-0000000000d4'
      const m = await closeWith([
        withdrawal({ withdrawalKind: 'HOME' }),
        withdrawal({ withdrawalKind: 'SET_ASIDE', setAsideRuleId: rule, suggestedAmount: 3 }),
        withdrawal({ withdrawalKind: 'SET_ASIDE', setAsideRuleId: 'x' }),
        withdrawal({ withdrawalKind: 'X' }),
      ])
      expect(m.map((x) => x.fundId)).toEqual([HOME_FUND, rule, undefined, undefined])
      expect(m[1].suggestedAmount).toBe(3)
      for (const x of m) expect(x).not.toHaveProperty('withdrawalKind')
      for (const x of m) expect(x).not.toHaveProperty('setAsideRuleId')
    })

    it('sin la lista de fondos, HOME va a General (el backend lo reasigna)', async () => {
      const m = await closeWith([withdrawal({ withdrawalKind: 'HOME' })], null)
      expect(m[0]).not.toHaveProperty('fundId')
    })

    it('las reservas en Mercado Pago no mueven el cajón: el estado local no las descuenta del restante', async () => {
      const a = randomUUID()
      await open(a)
      await startClosing(a)
      await close(a, closeBody({ countedCash: 900, movements: [withdrawal({ amount: 600 })], mpReserves: [{ id: RESERVE, fundId: FUND_B, amount: 250 }] }))
      expect((await current()).data.suggestedOpeningAmount).toBe(300)
    })

    it('un cierre ya encolado con la forma vieja sale con fundId y sin los campos viejos', async () => {
      goOffline()
      const a = randomUUID()
      await open(a)
      await startClosing(a)
      getCatalogStore(TENANT)!.upsertSetting('cash_funds', JSON.stringify([{ id: HOME_FUND, systemKey: 'HOME' }]))
      const clientId = randomUUID()
      const legacy = {
        sessionId: a, clientId, countedCash: 10, posExpectedCash: 10, closedAt: new Date().toISOString(),
        movements: [
          { id: randomUUID(), type: 'WITHDRAWAL', amount: 5, withdrawalKind: 'HOME' },
          { id: randomUUID(), type: 'WITHDRAWAL', amount: 2, withdrawalKind: 'SET_ASIDE', setAsideRuleId: FUND_B, suggestedAmount: 2 },
          { id: randomUUID(), type: 'EXPENSE', amount: 1 },
        ],
      }
      store().enqueue({ clientId, type: 'CASH_SESSION_CLOSE', payload: JSON.stringify(legacy), localMeta: JSON.stringify({ remaining: 3 }) })
      await reconnect()
      const sent = sentItems().find((i) => i.clientId === clientId)!.cashClose as { movements: Record<string, unknown>[] }
      expect(sent.movements).toEqual([
        { id: expect.any(String), type: 'WITHDRAWAL', amount: 5, fundId: HOME_FUND },
        { id: expect.any(String), type: 'WITHDRAWAL', amount: 2, fundId: FUND_B, suggestedAmount: 2 },
        { id: expect.any(String), type: 'EXPENSE', amount: 1 },
      ])
      // lo guardado en el outbox no se toca
      expect(JSON.parse(store().getByClientId(clientId)!.payload).movements[0].withdrawalKind).toBe('HOME')
    })
  })

  it('cuerpo de más de 1 MB → 413', async () => {
    expect((await call('POST', '/api/cash-sessions', { x: 'a'.repeat(1_100_000) })).status).toBe(413)
  })

  it('cada usuario ve solo sus cajas', async () => {
    await open()
    const r = await call('GET', `/api/cash-sessions/current?terminalKey=${TERMINAL}`, undefined, token(OTHER_USER))
    expect(r.data.open).toBeNull()
  })
})

describe('estado actual con conexión', () => {
  const session = (id: string, extra: Record<string, unknown> = {}) => ({
    id, terminalKey: TERMINAL, terminalKind: 'DESKTOP', terminalLabel: 'Caja 1', userId: USER, userName: 'Ana', kind: 'MANUAL', status: 'OPEN',
    openedAt: '2026-11-21T11:00:00.000Z', openingAmount: 100, openingSource: 'MANUAL', previousSessionId: null, cutAt: null, closedAt: null,
    accountingDate: null, ...extra,
  })
  const serves = (data: unknown) => { backend.current = { status: 200, body: { success: true, data } } }

  it('guarda lo del backend y lo usa sin conexión', async () => {
    const x = randomUUID()
    serves({ open: session(x), pendingClosing: null, suggestedOpeningAmount: 0 })
    const online = await current()
    expect(online.cache).toBeNull()
    expect(online.data.open.userName).toBe('Ana')
    goOffline()
    expect((await current()).data.open.id).toBe(x)
  })

  it('lo encolado manda sobre lo que diga el backend', async () => {
    const x = randomUUID()
    serves({ open: session(x), pendingClosing: null, suggestedOpeningAmount: 0 })
    await current()
    goOffline()
    await startClosing(x)
    await until(() => rows()[0].attempts >= 1 && getSender().state(TENANT).nextAttemptAt !== null)
    backend.mode = 'ok'
    // El backend todavía no lo sabe (el envío está en backoff)
    const merged = await current()
    expect(merged.data).toMatchObject({ open: null, pendingClosing: { id: x, status: 'CLOSING' } })
  })

  it('un 409 (control apagado) pasa tal cual y no toca lo guardado', async () => {
    backend.current = { status: 409, body: { success: false, error: 'off', code: 'CASH_CONTROL_DISABLED' } }
    expect(await current()).toMatchObject({ status: 409, code: 'CASH_CONTROL_DISABLED' })
  })

  it('si la base local falla, la respuesta del backend (o el error de red) pasa igual', async () => {
    const x = randomUUID()
    serves({ open: session(x), pendingClosing: null, suggestedOpeningAmount: 0 })
    vi.spyOn(store(), 'pendingCashRows').mockImplementation(() => { throw new Error('disco') })
    expect((await current()).data.open.id).toBe(x)
    goOffline()
    expect((await current()).status).toBe(503)
  })

  it('una respuesta 200 con otra forma pasa tal cual', async () => {
    serves([1])
    expect((await current()).data).toEqual([1])
  })

  it('sin terminalKey válida, o sin sesión, va directo al backend', async () => {
    await call('GET', '/api/cash-sessions/current')
    await call('POST', '/api/cash-sessions', openBody(), null)
    await call('GET', '/api/cash-sessions/abc/summary')
    expect(backend.direct).toEqual(['POST /api/cash-sessions', 'GET /api/cash-sessions/abc/summary'])
  })
})

describe('orden, dependencias y remapeo', () => {
  it('a igual hora: la apertura antes que los movimientos y el cierre después', () => {
    const at = '2026-11-21T11:00:00.000Z'
    const add = (type: any) => store().enqueue({ type, payload: '{}', createdAt: at })
    for (const type of ['CASH_SESSION_CLOSE', 'SALE', 'CASH_SESSION_CLOSING_START', 'EXPENSE', 'CASH_SESSION_OPEN']) add(type)
    expect(store().nextBatch(10).map((r) => r.type)).toEqual([
      'CASH_SESSION_OPEN', 'SALE', 'EXPENSE', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_CLOSE',
    ])
  })

  it('un reloj atrasado no desordena las operaciones de caja', async () => {
    goOffline()
    const a = randomUUID()
    const b = randomUUID()
    await open(a, { openedAt: '2026-11-21T12:00:00.000Z' })
    await startClosing(a, '2026-11-21T09:00:00.000Z')
    await open(b, { openedAt: '2026-11-21T09:00:00.000Z' })
    await close(a, closeBody({ closedAt: '2026-11-21T08:00:00.000Z' }))
    expect(store().nextBatch(10).map((r) => r.type)).toEqual([
      'CASH_SESSION_OPEN', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_OPEN', 'CASH_SESSION_CLOSE',
    ])
    await reconnect()
    expect(rows().every((r) => r.status === 'SENT')).toBe(true)
  })

  it('lote partido: con una cola grande el orden se mantiene entre lotes', async () => {
    goOffline()
    const a = randomUUID()
    await open(a)
    for (let i = 0; i < 55; i++) await sell(a)
    await startClosing(a)
    await close(a)
    await reconnect()
    const items = sentItems()
    expect(items).toHaveLength(58)
    expect(items.at(-1)!.type).toBe('CASH_SESSION_CLOSE')
    expect(rows().every((r) => r.status === 'SENT')).toBe(true)
  })

  it.each(['CASH_SESSION_OPEN', 'CASH_SESSION_CLOSING_START'])('si %s falla con error interno, lo que depende de él no se descarta', async (type) => {
    goOffline()
    const a = randomUUID()
    const b = randomUUID()
    await open(a)
    await startClosing(a)
    await open(b)
    await close(a)
    await startClosing(b)
    backend.failOnce.add(type) // falla solo la primera operación de ese tipo
    backend.mode = 'ok'
    getSender().kick(TENANT, { force: true })
    await until(() => backend.batches.length >= 1)
    await new Promise((r) => setTimeout(r, 100))
    expect(store().counts().failed).toBe(0)
    await reconnect()
    expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
    expect([...backend.sessions.values()].map((s) => [s.id, s.status])).toEqual([[a, 'CLOSED'], [b, 'CLOSING']])
  })

  describe('apertura que sigue a un corte (cutSessionId)', () => {
    /** Todo sin conexión: A abierta y con una venta, corte, B nueva con dos ventas y cierre de A. */
    async function offlineDay() {
      goOffline()
      const a = randomUUID()
      const b = randomUUID()
      await open(a)
      const before = (await sell(a)).data.clientId as string
      await startClosing(a)
      await open(b, { cutSessionId: a })
      const after = [(await sell(b)).data.clientId as string, (await sell(b)).data.clientId as string]
      await close(a)
      // El primer intento (sin conexión) ya falló: el próximo envío lleva la cola entera.
      await until(() => getSender().state(TENANT).nextAttemptAt !== null)
      return { a, b, before, after }
    }
    const statuses = () => [...backend.sessions.values()].map((s) => [s.id, s.status])

    it('viaja en el outbox; si el POS no lo manda, el servidor local lo completa', async () => {
      goOffline()
      const a = randomUUID()
      await open(a)
      await startClosing(a)
      const b = randomUUID()
      await open(b) // sin cutSessionId
      expect(JSON.parse(store().getByClientId(b)!.payload).cutSessionId).toBe(a)
      expect(JSON.parse(store().getByClientId(a)!.payload)).not.toHaveProperty('cutSessionId')
    })

    it('el corte falla en el servidor: la apertura corta sola, las ventas del lote quedan en la caja nueva y el corte da DUPLICATE', async () => {
      const { a, b, before, after } = await offlineDay()
      backend.failOnce.add('CASH_SESSION_CLOSING_START')
      backend.mode = 'ok'
      getSender().kick(TENANT, { force: true })
      await until(() => backend.sales.size === 3)

      // Primer lote: el corte quedó pendiente, nada rechazado, y la venta posterior al corte NO entró en la caja vieja
      expect(store().counts().failed).toBe(0)
      expect(backend.batches[0].map((i) => i.type)).toEqual([
        'CASH_SESSION_OPEN', 'SALE', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_OPEN', 'SALE', 'SALE', 'CASH_SESSION_CLOSE',
      ])
      expect(backend.sales.get(before)).toBe(a)
      expect(after.map((id) => backend.sales.get(id))).toEqual([b, b])

      await reconnect()
      expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
      expect(store().resolveCashSessionId(b)).toBe(b) // sin remapeo
      expect(statuses()).toEqual([[a, 'CLOSED'], [b, 'OPEN']])
      expect(after.map((id) => backend.sales.get(id))).toEqual([b, b])
      goOffline()
      expect((await current()).data).toMatchObject({ open: { id: b }, pendingClosing: null })
    })

    it('si el backend no puede cortar (INTERNAL_ERROR en la apertura) no queda nada en FAILED y todo entra después', async () => {
      // El backend tiene otro cierre pendiente (p. ej. de antes de reinstalar el POS)
      const z = randomUUID()
      backend.sessions.set(z, { id: z, terminalKey: TERMINAL, status: 'CLOSING' })
      const { a, b } = await offlineDay()
      backend.mode = 'ok'
      getSender().kick(TENANT, { force: true })
      await until(() => backend.sales.size === 3)
      await new Promise((r) => setTimeout(r, 50))
      expect(store().counts().failed).toBe(0)
      expect(rows().filter((r) => r.status === 'PENDING').map((r) => r.type)).toEqual([
        'CASH_SESSION_CLOSING_START', 'CASH_SESSION_OPEN', 'CASH_SESSION_CLOSE',
      ])
      expect(store().resolveCashSessionId(b)).toBe(b)

      backend.sessions.get(z)!.status = 'CLOSED' // el administrador lo cierra
      await reconnect()
      expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
      expect(statuses()).toEqual([[z, 'CLOSED'], [a, 'CLOSED'], [b, 'OPEN']])
    })

    it('una apertura trabada no demora las ventas: suben en la misma pasada y al instante, sin esperar el reintento', async () => {
      const z = randomUUID()
      backend.sessions.set(z, { id: z, terminalKey: TERMINAL, status: 'CLOSING' })
      goOffline()
      const [a, b] = [randomUUID(), randomUUID()]
      await open(a)
      await startClosing(a)
      await open(b, { cutSessionId: a })
      // Más ventas que un lote: las del segundo lote tampoco esperan
      const queued: string[] = []
      for (let i = 0; i < 60; i++) queued.push((await sell(b)).data.clientId as string)
      await close(a)
      await until(() => getSender().state(TENANT).nextAttemptAt !== null)
      backend.mode = 'ok'
      getSender().kick(TENANT, { force: true })
      await until(() => queued.every((id) => store().getByClientId(id)!.status === 'SENT'))
      await until(() => getSender().state(TENANT).nextAttemptAt !== null)
      expect(store().counts().failed).toBe(0)
      expect(rows().filter((r) => r.status === 'PENDING').map((r) => r.type)).toEqual([
        'CASH_SESSION_CLOSING_START', 'CASH_SESSION_OPEN', 'CASH_SESSION_CLOSE',
      ])
      expect(getSender().state(TENANT)).toMatchObject({ backend: 'ok', failures: 1 })

      // Con el reintento de lo trabado programado, una venta nueva sube YA (sin forzar)
      const fresh = (await sell(b)).data.clientId as string
      await until(() => store().getByClientId(fresh)!.status === 'SENT', 2000)
      expect(store().counts()).toMatchObject({ pending: 3, failed: 0 })

      backend.sessions.get(z)!.status = 'CLOSED'
      await reconnect()
      expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
    })

    it('más operaciones trabadas que un lote no tapan lo nuevo', async () => {
      goOffline()
      for (let i = 0; i < 55; i++) {
        store().enqueue({ type: 'CASH_SESSION_CLOSING_START', payload: JSON.stringify({ sessionId: randomUUID(), cutAt: new Date().toISOString() }), sourceUserId: USER })
      }
      backend.reject.set('CASH_SESSION_CLOSING_START', 'INTERNAL_ERROR')
      const sale = (await sell()).data.clientId as string
      await until(() => getSender().state(TENANT).nextAttemptAt !== null)
      backend.mode = 'ok'
      getSender().kick(TENANT, { force: true })
      await until(() => store().getByClientId(sale)!.status === 'SENT')
      expect(store().counts()).toMatchObject({ pending: 55, failed: 0 })
      await until(() => getSender().state(TENANT).nextAttemptAt !== null)
      // El lote siguiente lleva solo movimientos: las operaciones de caja no se adelantan a las trabadas
      expect(backend.batches.map((b) => b.length)).toEqual([50, 1])
    })

    it('apertura con error interno: ni el corte ni el cierre que la rodean se descartan, y las siguientes tampoco', async () => {
      goOffline()
      const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
      await open(a)
      await startClosing(a)
      await open(b, { cutSessionId: a })
      await close(a)
      await startClosing(b)
      await open(c, { cutSessionId: b })
      await close(b)
      // El corte de A también falla; la apertura de B falla en el primer intento
      backend.failOnce.add('CASH_SESSION_OPEN')
      backend.mode = 'ok'
      getSender().kick(TENANT, { force: true })
      await until(() => backend.batches.length >= 1)
      await new Promise((r) => setTimeout(r, 50))
      expect(store().counts().failed).toBe(0)
      await reconnect()
      expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
      expect(statuses()).toEqual([[a, 'CLOSED'], [b, 'CLOSED'], [c, 'OPEN']])
    })

    it('estado local con el corte todavía sin entrar: la apertura nueva deja la cortada en cierre', async () => {
      const a = randomUUID()
      await open(a)
      await allSettled()
      backend.reject.set('CASH_SESSION_CLOSING_START', 'CASH_SESSION_NOT_FOUND') // rechazado de forma definitiva
      await startClosing(a)
      await until(() => store().counts().failed === 1)
      goOffline()
      expect((await current()).data.open.id).toBe(a)
      const b = randomUUID()
      const opened = await open(b, { cutSessionId: a })
      expect(opened).toMatchObject({ status: 201, data: { id: b, openingAmount: null } })
      expect((await current()).data).toMatchObject({ open: { id: b }, pendingClosing: { id: a, status: 'CLOSING' } })
    })

    it('no se puede cortar si ya hay otro cierre pendiente (409)', async () => {
      goOffline()
      const [a, b] = [randomUUID(), randomUUID()]
      await open(a)
      await startClosing(a)
      await open(b)
      expect(await open(randomUUID(), { cutSessionId: b })).toMatchObject({ status: 409, code: 'CASH_CLOSING_PENDING' })
    })

    it('la caja cortada fue remapeada: cutSessionId se traduce', async () => {
      const server = randomUUID()
      backend.sessions.set(server, { id: server, terminalKey: TERMINAL, status: 'OPEN' })
      goOffline()
      const local = randomUUID()
      await open(local)
      await startClosing(local)
      await open(randomUUID(), { cutSessionId: local })
      await reconnect()
      const cuts = sentItems().filter((i) => i.type === 'CASH_SESSION_OPEN').map((i) => i.cashSessionOpen!.cutSessionId)
      expect(cuts.at(-1)).toBe(server)
      expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
    })

    it('una caja cortada inválida → 400', async () => {
      goOffline()
      expect((await open(randomUUID(), { cutSessionId: 'x' })).status).toBe(400)
    })
  })

  it('el backend ya tenía una caja abierta: lo pendiente y el borrador pasan a esa caja', async () => {
    const server = randomUUID()
    backend.sessions.set(server, { id: server, terminalKey: TERMINAL, status: 'OPEN' })
    goOffline()
    const local = randomUUID()
    await open(local)
    await sell(local)
    await startClosing(local)
    store().saveCashDraft(local, USER, JSON.stringify({ sessionId: local }))
    await reconnect()

    expect(rows().every((r) => r.status === 'SENT')).toBe(true)
    expect(backend.sessions.get(server)!.status).toBe('CLOSING')
    expect(store().resolveCashSessionId(local)).toBe(server)
    expect(store().getCashDraft(server)).not.toBeNull()

    goOffline()
    expect((await current()).data.pendingClosing.id).toBe(server)
    // Lo que el POS siga mandando con el id viejo se traduce
    expect((await sell(local)).data.cashSessionId).toBe(server)
    const ctx = { params: Promise.resolve({ sessionId: local }) }
    const draft = await (await getDraftRoute(request('GET', `/api/_local/cash-drafts/${local}`), ctx)).json()
    expect(draft.data.draft.sessionId).toBe(local)
    expect((await close(local)).status).toBe(200)
    await reconnect()
    expect(backend.sessions.get(server)!.status).toBe('CLOSED')
  })

  it('apertura rechazada: queda a la vista y el estado local no la muestra', async () => {
    backend.reject.set('CASH_SESSION_OPEN', 'CASH_SESSION_CONFLICT')
    await open()
    await until(() => store().counts().failed === 1)
    goOffline()
    expect((await current()).data.open).toBeNull()
    const list = await (await getOutbox(request('GET', '/api/_local/outbox'))).json()
    expect(list.data.items[0]).toMatchObject({ type: 'CASH_SESSION_OPEN', status: 'FAILED', summary: { openingAmount: null } })
  })

  it('la lista local resume corte y cierre', async () => {
    goOffline()
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    await close(a, closeBody({ countedCash: 77 }))
    const list = await (await getOutbox(request('GET', '/api/_local/outbox'))).json()
    expect(list.data.items.map((i: any) => [i.type, i.summary])).toEqual([
      ['CASH_SESSION_CLOSE', { countedCash: 77 }],
      ['CASH_SESSION_CLOSING_START', {}],
      ['CASH_SESSION_OPEN', { openingAmount: null }],
    ])
  })
})

describe('la apertura se acepta DESPUÉS de su corte y su cierre (§6 octies)', () => {
  const NONE = { open: null, pendingClosing: null }
  /** Restante del cierre de la caja A: 900 contados − 600 retirados. */
  const closingA = () => closeBody({ countedCash: 900, movements: [{ id: randomUUID(), type: 'WITHDRAWAL', amount: 600, withdrawalKind: 'HOME' }] })
  const pendingTypes = () => rows().filter((r) => r.status === 'PENDING').map((r) => r.type)
  const restart = () => {
    resetSender()
    getSyncer().forget(TENANT)
    closeAllOutboxStores()
    closeAllCatalogStores()
  }

  /** Jornada sin conexión: A con una venta y su corte; opcionalmente C (con una venta) y el cierre de A. */
  async function offlineDay({ next = false, closeA = true } = {}) {
    goOffline()
    const a = randomUUID()
    const c = randomUUID()
    await open(a, { openingAmount: 500, kind: 'MANUAL' })
    await sell(a)
    await startClosing(a)
    if (next) {
      await open(c, { cutSessionId: a })
      await sell(c)
    }
    if (closeA) await close(a, closingA())
    await until(() => getSender().state(TENANT).nextAttemptAt !== null)
    return { a, c }
  }

  /** Vuelve la red, pero las aperturas siguen fallando: pasa todo lo demás (§6 septies). */
  async function everythingButTheOpenings() {
    backend.reject.set('CASH_SESSION_OPEN', 'INTERNAL_ERROR')
    backend.mode = 'ok'
    getSender().kick(TENANT, { force: true })
    await until(() => rows().every((r) => r.type === 'CASH_SESSION_OPEN' || r.status === 'SENT')
      && getSender().state(TENANT).nextAttemptAt !== null)
    expect(store().counts().failed).toBe(0)
  }
  const acceptOpenings = async () => {
    backend.reject.clear()
    await reconnect()
    expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
  }
  const offlineCurrent = async () => {
    goOffline()
    const data = (await current()).data
    backend.mode = 'ok'
    return data
  }
  const expectNotOfferedAgain = async (id: string) => {
    const before = rows().length
    expect(await close(id)).toMatchObject({ status: 404, code: 'CASH_SESSION_NOT_FOUND' })
    expect(await startClosing(id)).toMatchObject({ status: 404, code: 'CASH_SESSION_NOT_FOUND' })
    expect(rows()).toHaveLength(before)
  }

  it('fin de jornada: la caja cerrada no vuelve a figurar, ni con la apertura pendiente ni al aceptarse', async () => {
    const { a } = await offlineDay()
    await everythingButTheOpenings()
    expect(pendingTypes()).toEqual(['CASH_SESSION_OPEN'])

    const expected = { ...NONE, suggestedOpeningAmount: 300 }
    expect(await offlineCurrent()).toEqual(expected)
    // El `current` del backend no lo corrige por sí solo: la apertura pendiente se aplica encima
    backend.current = { status: 200, body: { success: true, data: expected } }
    expect((await current()).data).toEqual(expected)
    await expectNotOfferedAgain(a)

    await acceptOpenings()
    expect(await offlineCurrent()).toEqual(expected)
    await expectNotOfferedAgain(a)
    expect(backend.sessions.get(a)!.status).toBe('CLOSED')
  })

  it('con otra caja abierta después: la cerrada no queda como cierre pendiente ni se puede confirmar de nuevo', async () => {
    const { a, c } = await offlineDay({ next: true })
    await everythingButTheOpenings()
    expect(pendingTypes()).toEqual(['CASH_SESSION_OPEN', 'CASH_SESSION_OPEN'])

    const expected = { pendingClosing: null, open: { id: c, status: 'OPEN', openingAmount: 300 } }
    expect(await offlineCurrent()).toMatchObject(expected)
    await expectNotOfferedAgain(a)

    await acceptOpenings()
    expect(await offlineCurrent()).toMatchObject(expected)
    await expectNotOfferedAgain(a)
    expect(store().counts()).toMatchObject({ pending: 0, failed: 0 })
  })

  it('solo cortada, sin caja nueva: queda como cierre pendiente (no abierta) y se puede confirmar', async () => {
    const { a } = await offlineDay({ closeA: false })
    await everythingButTheOpenings()
    const expected = { open: null, pendingClosing: { id: a, status: 'CLOSING', openingAmount: 500 } }
    expect(await offlineCurrent()).toMatchObject(expected)

    await acceptOpenings()
    expect(await offlineCurrent()).toMatchObject(expected)
    expect(await close(a, closingA())).toMatchObject({ status: 200, data: { duplicate: false, session: { id: a, status: 'CLOSED' } } })
    await allSettled()
    expect(await offlineCurrent()).toEqual({ ...NONE, suggestedOpeningAmount: 300 })
    expect(backend.sessions.get(a)!.status).toBe('CLOSED')
  })

  it('solo cortada, confirmada con la apertura todavía pendiente: sale del estado y no vuelve', async () => {
    const { a, c } = await offlineDay({ next: true, closeA: false })
    await everythingButTheOpenings()
    expect(await offlineCurrent()).toMatchObject({ open: { id: c }, pendingClosing: { id: a, status: 'CLOSING' } })

    expect((await close(a, closingA())).status).toBe(200)
    await until(() => rows().at(-1)!.status === 'SENT')
    const expected = { pendingClosing: null, open: { id: c, openingAmount: 300 } }
    expect(await offlineCurrent()).toMatchObject(expected)
    await acceptOpenings()
    expect(await offlineCurrent()).toMatchObject(expected)
    await expectNotOfferedAgain(a)
  })

  it('sobrevive al reinicio y a la purga de lo enviado mientras la apertura sigue pendiente', async () => {
    const { a, c } = await offlineDay({ next: true })
    await everythingButTheOpenings()
    store().purge(new Date(Date.now() + 30 * 24 * 3600 * 1000))
    expect(rows().map((r) => r.type)).toEqual(['CASH_SESSION_OPEN', 'CASH_SESSION_OPEN'])
    goOffline()
    restart()

    const expected = { pendingClosing: null, open: { id: c } }
    expect(await offlineCurrent()).toMatchObject(expected)
    await expectNotOfferedAgain(a)
    await sell(c) // tras reiniciar, la próxima operación del POS devuelve el token al sender
    await acceptOpenings()
    expect(await offlineCurrent()).toMatchObject(expected)
  })

  it('un `current` pedido antes de aceptarse la apertura no revive la cerrada ni pisa la caja nueva', async () => {
    const { a, c } = await offlineDay({ next: true })
    await everythingButTheOpenings()
    // Consulta posterior al cierre y anterior a las aperturas: solo ellas se vuelven a aplicar sobre la respuesta.
    await new Promise((r) => setTimeout(r, 10))
    const since = new Date().toISOString()
    await acceptOpenings()
    const server = (await offlineCurrent()) as CurrentSessions
    saveServerState(store(), USER, TERMINAL, server, since)
    expect(await offlineCurrent()).toMatchObject({ pendingClosing: null, open: { id: c } })
    await expectNotOfferedAgain(a)
  })

  it('apertura remapeada: la caja del backend, ya cortada y cerrada, no vuelve a figurar', async () => {
    const server = randomUUID()
    backend.sessions.set(server, { id: server, terminalKey: TERMINAL, status: 'OPEN' })
    const { a } = await offlineDay()
    await reconnect()
    expect(rows().filter((r) => r.status !== 'SENT')).toEqual([])
    expect(store().resolveCashSessionId(a)).toBe(server)
    expect(await offlineCurrent()).toMatchObject(NONE)
    await expectNotOfferedAgain(a)
    await expectNotOfferedAgain(server)
  })

  it('un corte repetido que el backend rechaza después de aceptar el primero no es un error', async () => {
    const a = randomUUID()
    await open(a)
    await startClosing(a)
    await allSettled()
    backend.reject.set('CASH_SESSION_CLOSING_START', 'CASH_SESSION_NOT_CLOSING')
    store().enqueue({ type: 'CASH_SESSION_CLOSING_START', clientId: 'otro-corte', sourceUserId: USER, payload: JSON.stringify({ sessionId: a, cutAt: new Date().toISOString() }) })
    getSender().kick(TENANT, { force: true })
    await allSettled()
    expect(store().getByClientId('otro-corte')!.status).toBe('SENT')
  })
})

describe('movimientos con caja', () => {
  beforeEach(goOffline)

  it('gasto y cobro llevan la caja; el gasto además el medio de pago', async () => {
    const a = randomUUID()
    const expense = await call('POST', '/api/expenses', { description: 'Gasto general', amount: 5, paymentMethodId: MP_METHOD, cashSessionId: a, cashTerminalKey: TERMINAL })
    expect(expense.data).toMatchObject({ cashSessionId: a, paymentMethodId: MP_METHOD })
    await call('POST', '/api/credit/collect', { customerId: randomUUID(), payments: [{ paymentMethodId: CASH_METHOD, amount: 5 }], cashSessionId: a, cashTerminalKey: TERMINAL })
    const [e, c] = rows().map((r) => JSON.parse(r.payload))
    expect(e).toMatchObject({ paymentMethodId: MP_METHOD, cashSessionId: a, cashTerminalKey: TERMINAL })
    expect(c).toMatchObject({ cashSessionId: a, cashTerminalKey: TERMINAL })
  })

  it('una caja inválida nunca rechaza el movimiento: se descarta', async () => {
    const r = await call('POST', '/api/expenses', { description: 'x', amount: 5, paymentMethodId: 'x', cashSessionId: 'x', cashTerminalKey: 7 })
    expect(r.status).toBe(201)
    expect(Object.keys(JSON.parse(rows()[0].payload)).sort()).toEqual(['amount', 'businessId', 'description', 'productId', 'type'])
  })

  it('sin caja, el cuerpo encolado es el de siempre', async () => {
    await sell()
    expect(JSON.parse(rows()[0].payload)).not.toHaveProperty('cashSessionId')
    expect(JSON.parse(rows()[0].payload)).not.toHaveProperty('cashTerminalKey')
  })
})

describe('borrador (endpoints locales)', () => {
  const id = randomUUID()
  const ctx = { params: Promise.resolve({ sessionId: id }) }
  const draft = { sessionId: id, clientId: randomUUID(), movements: [], updatedAt: '2026-11-21T00:00:00Z' }
  const url = `/api/_local/cash-drafts/${id}`
  const body = async (r: Response) => ({ status: r.status, ...(await r.json()) })

  it('guardar, leer, borrar; otro usuario no lo ve ni lo borra', async () => {
    expect(await body(await getDraftRoute(request('GET', url), ctx))).toMatchObject({ data: { available: true, draft: null } })
    await putDraftRoute(request('PUT', url, draft), ctx)
    const other = token(OTHER_USER)
    expect(await body(await getDraftRoute(request('GET', url, undefined, other), ctx))).toMatchObject({ data: { draft: null } })
    await deleteDraftRoute(request('DELETE', url, undefined, other), ctx)
    expect(await body(await getDraftRoute(request('GET', url), ctx))).toMatchObject({ data: { draft } })
    await deleteDraftRoute(request('DELETE', url), ctx)
    expect(store().getCashDraft(id)).toBeNull()
  })

  it('rechaza lo inválido', async () => {
    for (const bad of ['{', 'null', { ...draft, sessionId: randomUUID() }, { ...draft, clientId: 1 }, { ...draft, movements: null }]) {
      expect((await putDraftRoute(request('PUT', url, bad), ctx)).status).toBe(400)
    }
    expect((await putDraftRoute(request('PUT', url, { ...draft, x: 'a'.repeat(300_000) }), ctx)).status).toBe(413)
    expect((await getDraftRoute(request('GET', '/api/_local/cash-drafts/x'), { params: Promise.resolve({ sessionId: 'x' }) })).status).toBe(400)
    store().saveCashDraft(id, USER, '{roto')
    expect(await body(await getDraftRoute(request('GET', url), ctx))).toMatchObject({ data: { draft: null } })
  })

  it('sin sesión o en web: no disponible', async () => {
    expect(await body(await getDraftRoute(request('GET', url, undefined, null), ctx))).toMatchObject({ data: { available: false } })
    vi.stubEnv('OMERO_RUNTIME', 'web')
    expect(await body(await putDraftRoute(request('PUT', url, draft), ctx))).toMatchObject({ data: { available: false } })
    expect(await body(await deleteDraftRoute(request('DELETE', url), ctx))).toMatchObject({ data: { available: false } })
  })
})

describe('web y degradación', () => {
  it('web: la caja va directo al backend', async () => {
    vi.stubEnv('OMERO_RUNTIME', 'web')
    await open()
    await current().catch(() => {})
    await startClosing(randomUUID())
    expect(backend.direct).toHaveLength(2)
    expect(fs.readdirSync(dataDir)).toEqual([])
  })

  it('escritorio sin outbox: proxy directo', async () => {
    vi.stubEnv('OMERO_DATA_DIR', '')
    vi.stubEnv('NODE_ENV', 'production')
    expect((await open()).data).toEqual({ direct: true })
  })

  it('si el disco falla al encolar: proxy directo', async () => {
    vi.spyOn(store(), 'enqueue').mockImplementation(() => { throw new Error('disk full') })
    expect((await open()).data).toEqual({ direct: true })
  })
})
