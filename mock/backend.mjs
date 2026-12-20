// Backend falso para grabar y probar el POS sin Railway, base ni Mercado Pago. Sin dependencias.
// Guarda todo en memoria. Los pagos se disparan con `node mock/notify.mjs`.
import http from 'node:http'

export const MOCK_PORT = Number(process.env.MOCK_PORT ?? 8787)

const TENANT_ID = '00000000-0000-4000-8000-000000000001'
const PERMISSIONS = [
  'VENTAS_VER', 'VENTAS_CREAR', 'GASTOS_VER', 'GASTOS_CREAR', 'POS_RESUMEN_VER', 'POS_MERCADOPAGO_VER',
  'POS_CREDITO_USAR', 'MERCADOPAGO_VER', 'PRODUCTOS_VER',
]
const USER = {
  id: '1', name: 'Caja Demo', email: 'demo@omero.test', role: 'cajero', tenantId: TENANT_ID, permissions: PERMISSIONS,
}

const PRODUCTS = [
  ['101', 'Alfajor triple', 1200], ['102', 'Gaseosa cola 1,5 L', 2800], ['103', 'Agua mineral 500 ml', 900],
  ['104', 'Galletitas de chocolate', 1500], ['105', 'Yerba mate 1 kg', 5400], ['106', 'Leche entera 1 L', 1600],
  ['107', 'Pan lactal', 2900], ['108', 'Café molido 500 g', 8200], ['109', 'Fideos 500 g', 1100],
  ['110', 'Aceite de girasol 900 ml', 2400],
].map(([code, name, price]) => ({
  id: code, code, name, sellingPrice: price, stock: 100, barcode: `779000000${code}`, saleFormat: 'UNIT',
}))

const PAYMENT_METHODS = [
  { id: '1', kind: 'CASH', name: 'Efectivo', color: 'green', shortcutKey: 1, position: 1, active: true },
  { id: '2', kind: 'MERCADOPAGO', name: 'MercadoPago', color: 'sky', shortcutKey: 2, position: 2, active: true },
]

/** Movimientos del día, los más nuevos primero. */
const transactions = []
let saleSeq = 1000

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = () => {
  const now = Math.floor(Date.now() / 1000)
  return `${b64({ alg: 'HS256' })}.${b64({ sub: USER.email, tenantId: TENANT_ID, iat: now, exp: now + 7 * 86400 })}.mock`
}

const streams = new Set()
const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
const broadcast = (event, data) => streams.forEach((res) => send(res, event, data))
let mpConnected = true
const status = () => ({ connected: mpConnected, lastChecked: new Date().toISOString() })

const METHODS = {
  bank_transfer: 'Transferencia', account_money: 'Dinero en cuenta',
  debit_card: 'Tarjeta de débito', credit_card: 'Tarjeta de crédito', qr: 'QR',
}

export function emitPayment({ amount, type = 'bank_transfer', method } = {}) {
  const id = String(Date.now())
  const receivedAt = new Date().toISOString()
  const payment = {
    id,
    amount: amount ?? Math.round(Math.random() * 190 + 10) * 100,
    method: method ?? METHODS[type] ?? type,
    paymentType: type,
    receivedAt,
  }
  transactions.unshift({
    id, amount: payment.amount, direction: 'INCOMING', mpStatus: 'approved', paymentTypeId: type,
    operationType: 'regular_payment', source: 'WEBHOOK', occurredAt: receivedAt,
    reconciliationStatus: 'PENDING', saleId: null, saleTotal: null, note: null,
    links: [], linkedAmount: 0, unallocatedAmount: payment.amount,
  })
  broadcast('payment', payment)
  return { payment, listeners: streams.size }
}

const readBody = (req) => new Promise((resolve) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    try { resolve(JSON.parse(raw || '{}')) } catch { resolve({}) }
  })
})

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const ok = (res, data, code = 200) => json(res, code, { success: true, data })

async function handle(req, res) {
  const { pathname, searchParams } = new URL(req.url, 'http://mock')
  const route = `${req.method} ${pathname}`

  // ── Control (lo usa notify.mjs) ──
  if (route === 'POST /_mock/payment') return ok(res, emitPayment(await readBody(req)))
  if (route === 'POST /_mock/status') {
    mpConnected = (await readBody(req)).connected !== false
    broadcast('status', status())
    return ok(res, { connected: mpConnected, listeners: streams.size })
  }

  // ── SSE de Mercado Pago ──
  if (route === 'POST /api/mercadopago/events/ticket') return ok(res, { ticket: 'mock', expiresInSeconds: 30 })
  if (route === 'GET /api/mercadopago/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    res.flushHeaders()
    streams.add(res)
    send(res, 'status', status())
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
    req.on('close', () => { clearInterval(ping); streams.delete(res) })
    return
  }
  if (route === 'GET /api/mercadopago/transactions') return ok(res, transactions)
  if (route === 'POST /api/mercadopago/polling/start') return ok(res, null)

  // ── Sesión: cualquier email y contraseña entran ──
  if (route === 'POST /api/auth/login' || route === 'POST /api/auth/login-key' || route === 'POST /api/auth/refresh') {
    return ok(res, { accessToken: jwt(), refreshToken: 'mock-refresh', expiresIn: String(7 * 86400), user: USER })
  }
  if (pathname.startsWith('/api/auth/')) return ok(res, null)

  // ── Datos del negocio ──
  if (route === 'GET /api/health') return ok(res, { status: 'UP' })
  if (route === 'GET /api/products') return ok(res, PRODUCTS)
  if (route === 'GET /api/products/stock') return ok(res, { version: Number(searchParams.get('since') ?? 0), items: [] })
  if (req.method === 'GET' && pathname.startsWith('/api/products/')) {
    const code = decodeURIComponent(pathname.split('/').pop())
    const product = PRODUCTS.find((p) => p.code === code || p.barcode === code)
    return product ? ok(res, product) : json(res, 404, { success: false, error: 'Producto no encontrado' })
  }
  if (route === 'GET /api/promotions') return ok(res, [])
  if (route === 'GET /api/payment-methods/active') return ok(res, PAYMENT_METHODS)
  if (route === 'GET /api/business/config') {
    return ok(res, [{ key: 'timezone', value: 'America/Argentina/Buenos_Aires' }, { key: 'currency', value: 'ARS' }])
  }
  if (req.method === 'GET' && pathname.startsWith('/api/business/config/')) {
    const key = decodeURIComponent(pathname.split('/').pop())
    return ok(res, { key, value: key === 'mp_offline' ? 'true' : null })
  }
  if (route === 'GET /api/billing/entitlement') {
    return ok(res, {
      status: 'ACTIVE', accessGranted: true, accessUntil: null, trialEndsAt: null, graceUntil: null,
      planCode: 'demo', courtesy: false, enforced: false, canManage: false,
    })
  }
  if (route === 'POST /api/sales' || route === 'POST /api/expenses') {
    const body = await readBody(req)
    return ok(res, { ...body, id: ++saleSeq, createdAt: new Date().toISOString() }, 201)
  }
  if (req.method === 'GET' && pathname.startsWith('/api/customers')) return ok(res, [])

  console.warn(`[mock] sin respuesta propia: ${route}`)
  return json(res, 404, { success: false, error: 'No disponible en el modo demo' })
}

export function startMockBackend(port = MOCK_PORT) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[mock]', err)
      if (!res.headersSent) json(res, 500, { success: false, error: 'Error en el modo demo' })
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startMockBackend()
  console.log(`[mock] backend en http://127.0.0.1:${MOCK_PORT}`)
}
