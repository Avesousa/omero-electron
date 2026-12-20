// @vitest-environment node
/** Resumen de caja en el POS de escritorio contra un backend HTTP falso y SQLite real: en línea, sin conexión y mezclado. */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptySummary } from '../cash/summary'
import type { CashSession, CashSummary } from '../cash/types'
import { closeAllCatalogStores, getCatalogStore } from '../catalog/store-registry'
import { getSyncer } from '../catalog/syncer'
import { handleApiRequest } from '../data-layer'
import { closeAllOutboxStores, getOutboxStore } from './outbox-registry'
import { resetSender } from './outbox-sender'

const TENANT = '724c4579-ea83-4cef-9f37-bcfbfcc12268'
const USER = '99999999-aaaa-bbbb-cccc-000000000001'
const TERMINAL = '5b0e2c1a-1111-4222-8333-444455556666'
const CASH = '00000000-0000-4000-8000-000000000901'

function token(permissions: string[] = [], userId = USER): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `Bearer ${b64({ alg: 'HS256' })}.${b64({ tenantId: TENANT, userId, permissions, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
}

const backend = {
  down: false,
  /** Respuesta del resumen; null = 404. */
  summary: null as CashSummary | null,
  asked: [] as string[],
  onSummary: null as null | (() => void),
}
const FUNDS = [{
  id: 'r1', name: 'Cigarrillos', kind: 'SAVINGS', systemKey: null, scope: 'BUSINESS', businessId: 'kiosco', categoryId: null, targetName: 'Kiosco',
  base: 'COST', percent: null, fixedAmount: null, collectedBasis: 'ALL', reserveMp: false, atClosing: true, showInSummary: true, active: true, sortOrder: 1,
}]

const server = http.createServer((req, res) => {
  const url = new URL(req.url!, 'http://backend')
  req.resume()
  req.on('end', () => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    // Los envíos quedan pendientes: la caja "no logra subir" en estos tests.
    if (backend.down || url.pathname === '/api/sync/batch') return json(503, { success: false })
    if (url.pathname === '/api/cash-funds') return json(200, { success: true, data: FUNDS })
    if (url.pathname.endsWith('/summary')) {
      backend.asked.push(url.pathname)
      backend.onSummary?.()
      return backend.summary ? json(200, { success: true, data: backend.summary }) : json(404, { success: false, code: 'CASH_SESSION_NOT_FOUND' })
    }
    return json(404, { success: false })
  })
})

let dataDir: string
let url: string
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)) })
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omero-cash-sum-'))
  Object.assign(backend, { down: true, summary: null, asked: [], onSummary: null })
  vi.stubEnv('OMERO_RUNTIME', 'desktop')
  vi.stubEnv('BACKEND_URL', url)
  vi.stubEnv('OMERO_DATA_DIR', dataDir)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  backend.down = true
  await new Promise((r) => setTimeout(r, 30))
  resetSender()
  getSyncer().stop()
  getSyncer().forget(TENANT)
  closeAllOutboxStores()
  closeAllCatalogStores()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

async function call(method: string, p: string, body?: unknown, auth = token()) {
  const res = await handleApiRequest(new Request(`http://localhost:3000${p}`, {
    method,
    headers: { authorization: auth, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
  const parsed = (await res.json()) as { success: boolean; data?: any; code?: string }
  return { status: res.status, cache: res.headers.get('x-omero-cache'), ...parsed }
}
const open = (id: string, extra: Record<string, unknown> = {}) => call('POST', '/api/cash-sessions', {
  id, terminalKey: TERMINAL, terminalKind: 'DESKTOP', terminalLabel: 'Caja', openedAt: new Date().toISOString(), kind: 'AUTO', ...extra,
})
const sell = (cashSessionId: string, total = 100) => call('POST', '/api/sales', {
  items: [{ productId: '001', productName: 'Coca', quantity: 1, unitPrice: total, total }],
  payments: [{ paymentMethodId: CASH, amount: total }], cashAmount: total, mpAmount: 0, change: 0, cashSessionId, cashTerminalKey: TERMINAL,
})
const summary = (id: string, auth?: string) => call('GET', `/api/cash-sessions/${id}/summary`, undefined, auth)
const store = () => getOutboxStore(TENANT)!
const catalog = (key: string, value: unknown) => getCatalogStore(TENANT)!.upsertSetting(key, JSON.stringify(value))
const serverSummary = (id: string, extra: Partial<CashSummary> = {}): CashSummary => ({
  ...emptySummary({ id, status: 'OPEN', openingAmount: 500, cutAt: null } as CashSession, true),
  salesCount: 1, salesTotal: 200, salesByGroup: { cash: 200, transfer: 0, credit: 0, other: 0 }, expectedCash: 700, ...extra,
})

describe('sin conexión', () => {
  it('caja nacida en este equipo: se calcula completa con el outbox', async () => {
    catalog('payment_methods', [{ id: CASH, name: 'Efectivo', kind: 'CASH', color: 'green' }])
    catalog('cash_funds', [])
    catalog('cash_funds_enabled', { key: 'cash_funds_enabled', value: 'true' })
    const a = randomUUID()
    await open(a, { openingAmount: 1000, kind: 'MANUAL' })
    await sell(a, 300)
    await call('POST', '/api/expenses', { description: 'Hielo', amount: 50, cashSessionId: a })
    await sell(randomUUID(), 999) // de otra caja
    const r = await summary(a)
    expect(r.cache).toBe('hit')
    expect(r.data).toMatchObject({
      openingAmount: 1000, salesCount: 1, salesTotal: 300, expectedCash: 1250, session: { id: a, status: 'OPEN' },
      local: { offline: true, pendingCount: 2, snapshotAt: null, incomplete: false },
    })
  })

  it('sin resumen del backend, una caja que ya se subió se marca como posiblemente incompleta', async () => {
    const a = randomUUID()
    await open(a)
    store().markSent(a, { serverId: a, sentAt: new Date().toISOString() })
    store().setCashState(USER, TERMINAL, JSON.stringify({ open: { id: a, status: 'OPEN', openingAmount: 1 }, pendingClosing: null, suggestedOpeningAmount: null }))
    expect((await summary(a)).data.local).toMatchObject({ incomplete: true, snapshotAt: null })
  })

  it('fondos sin conexión: lista pedida antes con conexión + productos cacheados', async () => {
    backend.down = false
    expect((await call('GET', '/api/cash-funds')).data).toEqual(FUNDS)
    backend.down = true
    const cached = await call('GET', '/api/cash-funds')
    expect(cached).toMatchObject({ cache: 'hit', data: FUNDS })
    catalog('cash_funds_enabled', { key: 'cash_funds_enabled', value: 'true' })
    getCatalogStore(TENANT)!.replaceProducts([{ id: 1, code: '001', costPrice: 60, categoryId: 'c', category: { businessId: 'kiosco' } } as never])
    const a = randomUUID()
    await open(a)
    await sell(a, 100)
    const s = (await summary(a)).data
    expect(s.fundsEnabled).toBe(true)
    expect(s.funds).toEqual([expect.objectContaining({ fundId: 'r1', cashSuggested: 60, mpSuggested: 0, showInSummary: true })])
  })

  it('con los fondos apagados (o sin saberlo) el resumen sin conexión no trae fondos', async () => {
    getCatalogStore(TENANT)!.replaceProducts([{ id: 1, code: '001', costPrice: 60, categoryId: 'c', category: { businessId: 'kiosco' } } as never])
    catalog('cash_funds', FUNDS)
    const a = randomUUID()
    await open(a)
    await sell(a, 100)
    expect((await summary(a)).data).toMatchObject({ fundsEnabled: false, funds: [] })
    catalog('cash_funds_enabled', { key: 'cash_funds_enabled', value: 'false' })
    expect((await summary(a)).data).toMatchObject({ fundsEnabled: false, funds: [] })
  })

  it('con el último resumen del backend suma solo lo que ese resumen no tiene', async () => {
    const a = randomUUID()
    backend.down = false
    backend.summary = serverSummary(a)
    await open(a)
    await sell(a, 100) // pendiente: se suma
    const online = await summary(a)
    expect(online.cache).toBeNull()
    expect(online.data).toMatchObject({ salesTotal: 300, expectedCash: 800, local: { offline: false, pendingCount: 1, incomplete: false } })

    backend.down = true
    // Una venta se sube (el backend la incluirá en su próximo resumen, no en el guardado)
    const sent = (await sell(a, 40)).data.clientId as string
    store().markSent(sent, { serverId: '1', sentAt: new Date().toISOString() })
    const offline = await summary(a)
    expect(offline.data).toMatchObject({ salesTotal: 340, expectedCash: 840, salesCount: 3, local: { offline: true, pendingCount: 1 } })
  })

  it('sin pendientes en línea las cifras del backend pasan tal cual', async () => {
    const a = randomUUID()
    backend.down = false
    backend.summary = serverSummary(a, { expectedCash: 12345 })
    const r = await summary(a)
    expect(r.data).toMatchObject({ expectedCash: 12345, local: { pendingCount: 0 } })
  })

  it('si algo se sube mientras se consulta, se vuelve a pedir y no se guarda una base ambigua', async () => {
    const a = randomUUID()
    backend.down = false
    backend.summary = serverSummary(a)
    await open(a)
    const ids: string[] = []
    for (let i = 0; i < 2; i++) ids.push((await sell(a, 10)).data.clientId as string)
    let n = 0
    backend.onSummary = () => { if (ids[n]) store().markSent(ids[n++], { serverId: 'x', sentAt: new Date().toISOString() }) }
    const r = await summary(a)
    expect(backend.asked).toHaveLength(2)
    expect(r.data.salesTotal).toBe(200) // lo subido durante la consulta se da por incluido
    expect(store().getMeta(`cash_summary:${a}`)).toBeNull()
    backend.onSummary = null
    await summary(a)
    expect(store().getMeta(`cash_summary:${a}`)).not.toBeNull()
  })

  it('el backend todavía no conoce una caja abierta acá (404): se calcula local', async () => {
    const a = randomUUID()
    backend.down = false
    await open(a, { openingAmount: 5 })
    await new Promise((r) => setTimeout(r, 30))
    expect((await summary(a)).data).toMatchObject({ openingAmount: 5, local: { offline: true } })
    expect((await summary(randomUUID())).status).toBe(404)
  })

  it('una caja desconocida sin conexión, o de otro usuario, no se inventa', async () => {
    expect((await summary(randomUUID())).status).toBe(503)
    const a = randomUUID()
    backend.down = false
    backend.summary = serverSummary(a)
    await summary(a)
    backend.down = true
    expect((await summary(a, token([], '99999999-aaaa-bbbb-cccc-000000000009'))).status).toBe(503)
    // Con el resumen guardado pero la caja ya no está abierta acá: se muestra lo guardado
    expect((await summary(a)).data).toMatchObject({ salesTotal: 200, local: { incomplete: false } })
  })

  it('cierre a ciegas: sin permiso CAJAS_VER no se muestra el esperado; con él sí', async () => {
    catalog('cash_show_expected', { key: 'cash_show_expected', value: 'false' })
    const a = randomUUID()
    await open(a, { openingAmount: 10 })
    expect((await summary(a)).data).toMatchObject({ showExpected: false, expectedCash: null })
    expect((await summary(a, token(['CAJAS_VER']))).data.expectedCash).toBe(10)
  })

  it('el fondo "a definir" se completa al confirmar sin conexión el cierre anterior', async () => {
    const [a, b] = [randomUUID(), randomUUID()]
    await open(a, { openingAmount: 100 })
    await call('POST', `/api/cash-sessions/${a}/closing/start`, { cutAt: new Date().toISOString() })
    await open(b, { cutSessionId: a })
    expect((await summary(b)).data).toMatchObject({ openingAmount: null, expectedCash: null })
    expect((await summary(a)).data.session.status).toBe('CLOSING')
    await call('POST', `/api/cash-sessions/${a}/closing`, { clientId: randomUUID(), countedCash: 80, posExpectedCash: 100, closedAt: new Date().toISOString(), movements: [] })
    expect((await summary(b)).data).toMatchObject({ openingAmount: 80, expectedCash: 80 })
  })

  it('otros errores del backend pasan tal cual; un 200 raro también; si lo local falla no rompe', async () => {
    const a = randomUUID()
    await open(a)
    backend.down = false
    backend.summary = { raro: true } as never
    expect((await summary(a)).data).toEqual({ raro: true })
    backend.summary = serverSummary(a)
    vi.spyOn(store(), 'cashMovementRows').mockImplementationOnce(() => []).mockImplementation(() => { throw new Error('disco') })
    expect((await summary(a)).data.salesTotal).toBe(200)
    backend.down = true
    expect((await summary(a)).status).toBe(503)
  })
})
