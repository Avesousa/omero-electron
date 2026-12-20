// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CatalogSyncer, getSyncer, RECOVERY_INTERVAL_MS } from './syncer'
import type { CatalogStore } from './types'

const TENANT = '724c4579-ea83-4cef-9f37-bcfbfcc12268'
const INTERVAL = 5 * 60_000
const T0 = new Date('2026-01-01T10:00:00Z')

function jwt(exp?: number): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `Bearer ${b64({ alg: 'HS256' })}.${b64({ tenantId: TENANT, ...(exp !== undefined ? { exp } : {}) })}.sig`
}
const validAuth = () => jwt(Math.floor(T0.getTime() / 1000) + 3600)

const PRODUCTS = { success: true, data: [{ id: 1, code: '001' }] }
const PROMOS = { success: true, data: [{ id: 'p1' }] }

function makeStore(): CatalogStore & { replaceProducts: ReturnType<typeof vi.fn>; replacePromotions: ReturnType<typeof vi.fn> } {
  return {
    tenantId: TENANT,
    replaceProducts: vi.fn(() => ({ written: true, itemCount: 1, lastSyncAt: '' })),
    replacePromotions: vi.fn(() => ({ written: true, itemCount: 1, lastSyncAt: '' })),
    upsertProduct: vi.fn(),
    getSetting: vi.fn(() => null),
    upsertSetting: vi.fn(),
    getEtag: vi.fn(() => null),
    setEtag: vi.fn(),
    touch: vi.fn(),
    applyStockDelta: vi.fn(() => 0),
    getProducts: vi.fn(() => []),
    getPromotions: vi.fn(() => []),
    findProduct: vi.fn(() => null),
    getMeta: vi.fn(() => null),
    close: vi.fn(),
    wipe: vi.fn(),
  } as never
}

/** fetch simulado: /api/health, /api/products y /api/promotions con respuestas configurables. */
function makeFetch(state: { health: number | 'error'; products: number | 'error'; promotions?: number | 'error'; setting?: number | 'error' }) {
  return vi.fn(async (input: string) => {
    const url = String(input)
    const pick = (v: number | 'error', body: unknown) => {
      if (v === 'error') throw new TypeError('fetch failed')
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: v })
    }
    if (url.endsWith('/api/health')) return pick(state.health, { status: 'UP' })
    if (url.endsWith('/api/products')) return pick(state.products, PRODUCTS)
    if (url.endsWith('/api/promotions')) return pick(state.promotions ?? state.products, PROMOS)
    if (url.endsWith('/api/business/config/mp_offline')) return pick(state.setting ?? state.products, { success: true, data: { key: 'mp_offline', value: 'true' } })
    const cashKey = /\/api\/business\/config\/(cash_[a-z_]+)$/.exec(url)?.[1]
    if (cashKey) return pick(state.setting ?? state.products, { success: true, data: { key: cashKey, value: null } })
    const scaleKey = /\/api\/business\/config\/(scale_[a-z_]+)$/.exec(url)?.[1]
    if (scaleKey) return pick(state.setting ?? state.products, { success: true, data: { key: scaleKey, value: scaleKey === 'scale_enabled' ? 'true' : null } })
    return new Response('nope', { status: 404 })
  })
}

let store: ReturnType<typeof makeStore>
let log: ReturnType<typeof vi.fn>

function syncer(fetchFn: ReturnType<typeof makeFetch>, getStore: (t: string) => CatalogStore | null = () => store) {
  return new CatalogSyncer({
    fetchFn: fetchFn as unknown as typeof fetch,
    getStore,
    backendUrl: () => 'https://backend.test',
    intervalMs: () => INTERVAL,
    now: () => Date.now(),
    log,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  store = makeStore()
  log = vi.fn()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('sincronización periódica', () => {
  it('no sincroniza antes del intervalo y sincroniza a los 5 min con el token del tenant', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    const auth = validAuth()
    s.remember(TENANT, auth)

    await vi.advanceTimersByTimeAsync(INTERVAL - 1000)
    expect(fetchFn).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    const urls = fetchFn.mock.calls.map((c) => String(c[0]))
    expect(urls).toEqual([
      'https://backend.test/api/products',
      'https://backend.test/api/promotions',
      'https://backend.test/api/business/config/mp_offline',
      'https://backend.test/api/payment-methods/active',
      'https://backend.test/api/customers?onlyActive=true',
      'https://backend.test/api/customers/fields',
      'https://backend.test/api/cash-funds',
      'https://backend.test/api/business/config/scale_enabled',
      'https://backend.test/api/business/config/scale_brand',
      'https://backend.test/api/business/config/scale_barcode_templates',
      'https://backend.test/api/business/config/scale_amount_decimals',
      'https://backend.test/api/business/config/scale_weight_decimals',
      'https://backend.test/api/business/config/cash_control_enabled',
      'https://backend.test/api/business/config/cash_show_expected',
      'https://backend.test/api/business/config/cash_difference_check_enabled',
      'https://backend.test/api/business/config/cash_shortage_threshold',
      'https://backend.test/api/business/config/cash_surplus_threshold',
      'https://backend.test/api/business/config/cash_open_warning_hours',
      'https://backend.test/api/business/config/cash_home_label',
      'https://backend.test/api/business/config/cash_funds_enabled',
    ])
    expect((fetchFn.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: auth })
    expect(store.replaceProducts).toHaveBeenCalledWith(PRODUCTS.data, expect.any(Date), null)
    expect(store.replacePromotions).toHaveBeenCalledWith(PROMOS.data, expect.any(Date), null)
    expect(s.online).toBe(true)
    expect(s.inRecovery).toBe(false)
    s.stop()
  })

  it('repite cada intervalo', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL * 2 + 10)
    expect(store.replaceProducts).toHaveBeenCalledTimes(2)
    s.stop()
  })

  it('remember() reemplaza el token: se usa siempre el último', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    const viejo = validAuth()
    const nuevo = jwt(Math.floor(T0.getTime() / 1000) + 7200)
    s.remember(TENANT, viejo)
    s.remember(TENANT, nuevo)
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect((fetchFn.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: nuevo })
    s.stop()
  })

  it('sin store (sin caché) no llama al backend', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn, () => null)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(fetchFn).not.toHaveBeenCalled()
    s.stop()
  })

  it('no ejecuta dos syncs superpuestos', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const fetchFn = vi.fn(async () => { await gate; return new Response(JSON.stringify(PRODUCTS)) })
    const s = syncer(fetchFn as never)
    s.remember(TENANT, validAuth())
    const a = s.syncAll()
    const b = s.syncAll() // mientras el primero sigue en curso
    release()
    await Promise.all([a, b])
    expect(fetchFn).toHaveBeenCalledTimes(20) // solo el primer sync: products, promotions, mp_offline, medios de pago, clientes (2), fondos, 5 claves de balanza y 8 de caja
    s.stop()
  })
})

describe('tokens', () => {
  it('un token vencido se olvida sin llamar al backend', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 60)) // vence en 1 min
    await vi.advanceTimersByTimeAsync(INTERVAL) // a los 5 min ya venció
    expect(fetchFn).not.toHaveBeenCalled()
    expect(s.hasTenant(TENANT)).toBe(false)
  })

  it('un JWT sin exp igual se usa hasta recibir 401', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    s.remember(TENANT, jwt(undefined))
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(fetchFn).toHaveBeenCalled()
    s.stop()
  })

  it.each([401, 403])('un %i del backend olvida el token y detiene los timers', async (code) => {
    const fetchFn = makeFetch({ health: 200, products: code })
    const s = syncer(fetchFn)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(s.hasTenant(TENANT)).toBe(false)
    expect(store.replaceProducts).not.toHaveBeenCalled()
    fetchFn.mockClear()
    await vi.advanceTimersByTimeAsync(INTERVAL * 3)
    expect(fetchFn).not.toHaveBeenCalled() // sin tenants no hay timer
  })

  it('403 SUBSCRIPTION_INACTIVE NO olvida el token (el outbox lo necesita) ni dispara la recuperación', async () => {
    const fetchFn = vi.fn(async (input: string) => {
      if (String(input).endsWith('/api/health')) return new Response('{}', { status: 200 })
      return new Response(JSON.stringify({ success: false, code: 'SUBSCRIPTION_INACTIVE' }), { status: 403 })
    })
    const s = syncer(fetchFn as never)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(s.hasTenant(TENANT)).toBe(true)
    expect(store.replaceProducts).not.toHaveBeenCalled()
    s.stop()
  })

  it('403 con cuerpo ilegible sigue siendo "no autorizado"', async () => {
    const fetchFn = vi.fn(async (input: string) =>
      String(input).endsWith('/api/health') ? new Response('{}', { status: 200 }) : new Response('<html>', { status: 403 }))
    const s = syncer(fetchFn as never)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(s.hasTenant(TENANT)).toBe(false)
  })

  it('forget() de un tenant que no existe no falla', () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    expect(() => s.forget('otro')).not.toThrow()
  })

  it('nunca escribe el Authorization en los logs', async () => {
    const fetchFn = makeFetch({ health: 200, products: 'error' })
    const s = syncer(fetchFn)
    const auth = validAuth()
    s.remember(TENANT, auth)
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const logged = JSON.stringify(log.mock.calls)
    expect(logged).not.toContain(auth)
    expect(logged).not.toContain(auth.replace('Bearer ', ''))
    s.stop()
  })
})

describe('modo recuperación', () => {
  it('tras un fallo entra en recuperación; sondea /api/health cada 30 s y sincroniza al volver', async () => {
    const state = { health: 'error' as number | 'error', products: 'error' as number | 'error' }
    const fetchFn = makeFetch(state)
    const s = syncer(fetchFn)
    s.remember(TENANT, validAuth())

    await vi.advanceTimersByTimeAsync(INTERVAL) // el sync falla
    expect(s.online).toBe(false)
    expect(s.inRecovery).toBe(true)

    // sigue caído: sondea pero no sincroniza
    fetchFn.mockClear()
    await vi.advanceTimersByTimeAsync(RECOVERY_INTERVAL_MS)
    expect(fetchFn.mock.calls.map((c) => String(c[0]))).toEqual(['https://backend.test/api/health'])
    expect(store.replaceProducts).not.toHaveBeenCalled()

    // vuelve la conexión: el siguiente sondeo detecta y sincroniza de inmediato
    state.health = 200
    state.products = 200
    await vi.advanceTimersByTimeAsync(RECOVERY_INTERVAL_MS)
    expect(store.replaceProducts).toHaveBeenCalledTimes(1)
    expect(s.online).toBe(true)
    expect(s.inRecovery).toBe(false)
    s.stop()
  })

  it.each([500, 503])('un %i del backend en el sync también dispara recuperación', async (code) => {
    const s = syncer(makeFetch({ health: 200, products: code }))
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(s.inRecovery).toBe(true)
    s.stop()
  })

  it('una respuesta 200 con forma inválida cuenta como fallo y no toca la caché', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true, data: 'no-es-lista' })))
    const s = syncer(fetchFn as never)
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(store.replaceProducts).not.toHaveBeenCalled()
    expect(s.inRecovery).toBe(true)
    s.stop()
  })

  it('un error inesperado se loguea y no rompe el timer', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }), () => { throw new Error('store roto') })
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('store roto'))
    s.stop()
  })
})

describe('configuración de negocio (mp_offline)', () => {
  it('se cachea en cada sync', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(store.upsertSetting).toHaveBeenCalledWith('mp_offline', JSON.stringify({ key: 'mp_offline', value: 'true' }), expect.any(Date), null)
    s.stop()
  })

  it('las claves de balanza se cachean igual: sin conexión el POS sigue leyendo etiquetas', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(store.upsertSetting).toHaveBeenCalledWith('scale_enabled', JSON.stringify({ key: 'scale_enabled', value: 'true' }), expect.any(Date), null)
    expect(store.upsertSetting).toHaveBeenCalledWith('scale_barcode_templates', JSON.stringify({ key: 'scale_barcode_templates', value: null }), expect.any(Date), null)
    expect(store.upsertSetting).toHaveBeenCalledWith('cash_control_enabled', JSON.stringify({ key: 'cash_control_enabled', value: null }), expect.any(Date), null)
    expect(store.upsertSetting).toHaveBeenCalledTimes(14) // mp_offline, 5 de balanza y 8 de caja
    s.stop()
  })

  it.each([404, 500, 'error'] as const)('si falla (%s) NO cuenta como fallo del sync ni dispara recuperación', async (setting) => {
    const s = syncer(makeFetch({ health: 200, products: 200, setting }))
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(store.replaceProducts).toHaveBeenCalled()
    expect(s.inRecovery).toBe(false)
    expect(s.online).toBe(true)
    s.stop()
  })
})

describe('estado y ciclo de vida', () => {
  it('setOnline() es pasivo: no dispara sincronizaciones', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    expect(s.online).toBeNull()
    s.setOnline(false)
    expect(s.online).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('stop() limpia timers: no hay más syncs', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    s.remember(TENANT, validAuth())
    s.stop()
    await vi.advanceTimersByTimeAsync(INTERVAL * 2)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('start() es idempotente', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    s.remember(TENANT, validAuth())
    s.start()
    s.start()
    await vi.advanceTimersByTimeAsync(INTERVAL + 10)
    expect(store.replaceProducts).toHaveBeenCalledTimes(1)
    s.stop()
  })
})

describe('dependencias por defecto y singleton', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('con las dependencias por defecto (runtime web → sin store) usa el intervalo del entorno y no llama al backend', async () => {
    vi.stubEnv('OMERO_RUNTIME', 'web')
    vi.stubEnv('BACKEND_URL', 'https://b.test')
    vi.stubEnv('CATALOG_SYNC_INTERVAL_MS', '1000')
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const s = new CatalogSyncer()
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchSpy).not.toHaveBeenCalled() // el store por defecto es null en web
    s.stop()
  })

  it('getSyncer() devuelve siempre la misma instancia', () => {
    expect(getSyncer()).toBe(getSyncer())
  })
})

describe('eventos y token para el outbox', () => {
  it('getAuthorization devuelve el token vigente y null si falta o venció', () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    expect(s.getAuthorization(TENANT)).toBeNull()
    const auth = validAuth()
    s.remember(TENANT, auth)
    expect(s.getAuthorization(TENANT)).toBe(auth)
    vi.setSystemTime(new Date(T0.getTime() + 2 * 3600_000))
    expect(s.getAuthorization(TENANT)).toBeNull()
    s.stop()
  })

  it('remember emite "authorization" solo cuando el token es nuevo o cambió', () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    const events: unknown[] = []
    const off = s.subscribe((e) => events.push(e))
    const auth = validAuth()
    s.remember(TENANT, auth)
    s.remember(TENANT, auth) // mismo token: sin evento
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 7200)) // token distinto
    expect(events).toEqual([
      { type: 'authorization', tenantId: TENANT },
      { type: 'authorization', tenantId: TENANT },
    ])
    off()
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 9000))
    expect(events).toHaveLength(2) // desuscripto
    s.stop()
  })

  it('emite "online" al recuperar (setOnline y sincronización) y no en cada éxito', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    const events: unknown[] = []
    s.subscribe((e) => events.push(e))
    s.setOnline(false)
    s.setOnline(true)
    s.setOnline(true) // ya estaba online: sin evento
    expect(events.filter((e) => (e as { type: string }).type === 'online')).toHaveLength(1)

    s.setOnline(false)
    s.remember(TENANT, validAuth())
    await s.syncAll() // éxito tras estar offline → recuperó
    expect(events.filter((e) => (e as { type: string }).type === 'online')).toHaveLength(2)
    await s.syncAll() // éxito sostenido: sin evento nuevo
    expect(events.filter((e) => (e as { type: string }).type === 'online')).toHaveLength(2)
    s.stop()
  })

  it('un listener que falla no rompe al syncer ni a los demás', () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    const ok = vi.fn()
    s.subscribe(() => {
      throw new Error('boom')
    })
    s.subscribe(ok)
    s.setOnline(true)
    expect(ok).toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('listener falló'))
    s.stop()
  })

  it('el sondeo de recuperación emite "online" cuando el backend vuelve', async () => {
    const fetchFn = makeFetch({ health: 200, products: 500 })
    const s = syncer(fetchFn)
    const events: unknown[] = []
    s.subscribe((e) => events.push(e))
    s.remember(TENANT, validAuth())
    await s.syncAll() // falla → recuperación
    expect(s.inRecovery).toBe(true)
    await vi.advanceTimersByTimeAsync(RECOVERY_INTERVAL_MS)
    expect(events.some((e) => (e as { type: string }).type === 'online')).toBe(true)
    s.stop()
  })
})

describe('renovador de sesión (caja de dispositivo)', () => {
  it('un token vencido se renueva en lugar de olvidarse y el catálogo se sigue refrescando', async () => {
    const fetchFn = makeFetch({ health: 200, products: 200 })
    const s = syncer(fetchFn)
    const short = jwt(Math.floor(T0.getTime() / 1000) + 60)
    s.remember(TENANT, short)
    s.setRenewer(async (tenantId) => {
      s.remember(tenantId, validAuth()) // el renovador deja el JWT nuevo (como hace la sesión de la caja)
      return true
    })
    vi.setSystemTime(new Date(T0.getTime() + 120_000))
    await s.syncAll()
    expect(s.hasTenant(TENANT)).toBe(true)
    expect(store.replaceProducts).toHaveBeenCalled()
    s.stop()
  })

  it('si el renovador no logra un token nuevo, lo olvida como antes', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 60))
    s.setRenewer(async () => false)
    vi.setSystemTime(new Date(T0.getTime() + 120_000))
    await s.syncAll()
    expect(s.hasTenant(TENANT)).toBe(false)
    s.stop()
  })

  it('un renovador que lanza no rompe al syncer', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 60))
    s.setRenewer(async () => {
      throw new Error('boom')
    })
    vi.setSystemTime(new Date(T0.getTime() + 120_000))
    await expect(s.syncAll()).resolves.toBeUndefined()
    expect(s.hasTenant(TENANT)).toBe(false)
    s.stop()
  })

  it('un 401 al refrescar el catálogo intenta renovar una vez (y no olvida si lo logra)', async () => {
    const s = syncer(makeFetch({ health: 200, products: 401 }))
    s.remember(TENANT, validAuth())
    const renewer = vi.fn(async () => true)
    s.setRenewer(renewer)
    await s.syncAll()
    expect(renewer).toHaveBeenCalledWith(TENANT)
    expect(s.hasTenant(TENANT)).toBe(true)
    renewer.mockResolvedValue(false)
    await s.syncAll()
    expect(s.hasTenant(TENANT)).toBe(false)
    s.stop()
  })

  it('un token renovado que igual llega vencido se olvida', async () => {
    const s = syncer(makeFetch({ health: 200, products: 200 }))
    s.remember(TENANT, jwt(Math.floor(T0.getTime() / 1000) + 60))
    s.setRenewer(async (t) => {
      s.remember(t, jwt(Math.floor(T0.getTime() / 1000) + 10)) // ya vencido
      return true
    })
    vi.setSystemTime(new Date(T0.getTime() + 120_000))
    await s.syncAll()
    expect(s.hasTenant(TENANT)).toBe(false)
    s.stop()
  })
})


describe('caché condicional (ETag) y delta de stock', () => {
  const ETAG = { products: '"3-10"', promotions: '"7"', mp: '"cfg-1"' }
  type Call = { url: string; inm: string | undefined }

  /** Estado del backend falso: ETags actuales, respuesta del delta y qué pasa con las demás rutas. */
  function backendFake(state: { etags: boolean; delta?: number | 'error'; deltaVersion?: number; products?: string }) {
    const calls: Call[] = []
    const fn = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input)
      const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
      calls.push({ url: url.replace('https://backend.test', ''), inm })
      const reply = (etag: string | null, body: unknown) => {
        if (state.etags && etag && inm === etag) return new Response(null, { status: 304, headers: { ETag: etag } })
        return new Response(JSON.stringify(body), { status: 200, headers: etag && state.etags ? { ETag: etag } : {} })
      }
      if (url.includes('/api/products/stock')) {
        if (state.delta === 'error') throw new TypeError('fetch failed')
        if ((state.delta ?? 200) !== 200) return new Response('{}', { status: state.delta as number })
        return new Response(JSON.stringify({ success: true, data: { version: state.deltaVersion ?? 12, items: [{ code: '001', stock: 4 }] } }), { status: 200 })
      }
      if (url.endsWith('/api/products')) return reply(state.products ?? ETAG.products, PRODUCTS)
      if (url.endsWith('/api/promotions')) return reply(ETAG.promotions, PROMOS)
      if (url.endsWith('/api/business/config/mp_offline')) return reply(ETAG.mp, { success: true, data: { key: 'mp_offline', value: 'true' } })
      if (url.includes('/api/business/config/scale_') || url.includes('/api/business/config/cash_')) return new Response(JSON.stringify({ success: true, data: { key: 'k', value: null } }), { status: 200 })
      return new Response('nope', { status: 404 })
    })
    return { fn, calls }
  }

  /** Store con snapshot y ETags ya guardados. */
  function storeWithEtags(etags: Record<string, string | null>) {
    const st = makeStore()
    ;(st.getEtag as ReturnType<typeof vi.fn>).mockImplementation((k: string) => etags[k] ?? null)
    ;(st.setEtag as ReturnType<typeof vi.fn>).mockImplementation((k: string, v: string | null) => {
      etags[k] = v
    })
    ;(st.getMeta as ReturnType<typeof vi.fn>).mockImplementation((r: string) => ({ resource: r, lastSyncAt: '', itemCount: 1 }))
    ;(st.getSetting as ReturnType<typeof vi.fn>).mockImplementation((k: string) => (k === 'mp_offline' ? { json: '{}', syncedAt: '' } : null))
    return st
  }

  async function runCycle(s: CatalogSyncer) {
    s.remember(TENANT, validAuth())
    await vi.advanceTimersByTimeAsync(INTERVAL)
    s.stop()
  }
  const mk = (fn: ReturnType<typeof vi.fn>, st: CatalogStore) => syncer(fn as never, () => st)
  const syncCalls = (calls: Call[]) => calls.filter((c) => !c.url.includes('scale_') && !c.url.includes('cash') && !c.url.includes('payment') && !c.url.includes('customers'))

  it('primer ciclo (sin ETag guardado): sin If-None-Match, sin delta, y guarda el ETag del 200', async () => {
    const etags: Record<string, string | null> = {}
    const st = storeWithEtags(etags)
    ;(st.getMeta as ReturnType<typeof vi.fn>).mockReturnValue(null)
    ;(st.getSetting as ReturnType<typeof vi.fn>).mockReturnValue(null)
    const { fn, calls } = backendFake({ etags: true })
    await runCycle(mk(fn, st))
    expect(syncCalls(calls).map((c) => c.url)).toEqual(['/api/products', '/api/promotions', '/api/business/config/mp_offline'])
    expect(calls.every((c) => c.inm === undefined)).toBe(true)
    expect(st.replaceProducts).toHaveBeenCalledWith(PRODUCTS.data, expect.any(Date), ETAG.products)
    expect(st.replacePromotions).toHaveBeenCalledWith(PROMOS.data, expect.any(Date), ETAG.promotions)
    expect(st.upsertSetting).toHaveBeenCalledWith('mp_offline', expect.any(String), expect.any(Date), ETAG.mp)
  })

  it('un ETag sin snapshot local no se manda nunca', async () => {
    const st = storeWithEtags({ promotions: ETAG.promotions })
    ;(st.getMeta as ReturnType<typeof vi.fn>).mockReturnValue(null)
    const { fn, calls } = backendFake({ etags: true })
    await runCycle(mk(fn, st))
    expect(calls.find((c) => c.url === '/api/promotions')!.inm).toBeUndefined()
  })

  it('con ETag y snapshot: 304 → touch y éxito, sin reescribir ni activar la recuperación', async () => {
    const st = storeWithEtags({ products: ETAG.products, promotions: ETAG.promotions, 'setting:mp_offline': ETAG.mp })
    const { fn, calls } = backendFake({ etags: true, deltaVersion: 10 })
    const s = mk(fn, st)
    await runCycle(s)
    expect(calls.find((c) => c.url === '/api/promotions')!.inm).toBe(ETAG.promotions)
    expect(calls.find((c) => c.url === '/api/business/config/mp_offline')!.inm).toBe(ETAG.mp)
    expect(st.touch).toHaveBeenCalledWith('products')
    expect(st.touch).toHaveBeenCalledWith('promotions')
    expect(st.touch).toHaveBeenCalledWith('setting:mp_offline')
    expect(st.replaceProducts).not.toHaveBeenCalled()
    expect(st.replacePromotions).not.toHaveBeenCalled()
    expect(s.inRecovery).toBe(false)
    expect(s.online).toBe(true)
  })

  it('no manda If-None-Match a medios de pago ni clientes', async () => {
    const st = storeWithEtags({ products: ETAG.products })
    const { fn, calls } = backendFake({ etags: true })
    await runCycle(mk(fn, st))
    for (const c of calls.filter((x) => x.url.includes('payment') || x.url.includes('customers'))) expect(c.inm).toBeUndefined()
  })

  it('delta primero: con versión de stock pide ?since=, aplica los items y recompone el ETag; luego products da 304', async () => {
    const etags: Record<string, string | null> = { products: '"3-10"' }
    const st = storeWithEtags(etags)
    const { fn, calls } = backendFake({ etags: true, deltaVersion: 12, products: '"3-12"' })
    await runCycle(mk(fn, st))
    expect(calls[0].url).toBe('/api/products/stock?since=10')
    expect(calls[0].inm).toBeUndefined()
    expect(st.applyStockDelta).toHaveBeenCalledWith([{ code: '001', stock: 4 }])
    expect(etags.products).toBe('"3-12"')
    expect(calls.find((c) => c.url === '/api/products')!.inm).toBe('"3-12"')
    expect(st.touch).toHaveBeenCalledWith('products')
    expect(st.replaceProducts).not.toHaveBeenCalled()
  })

  it.each([410, 400, 404, 500])('delta con %i: borra el ETag de products y baja el catálogo completo', async (status) => {
    const etags: Record<string, string | null> = { products: '"3-10"' }
    const st = storeWithEtags(etags)
    const { fn, calls } = backendFake({ etags: true, delta: status })
    await runCycle(mk(fn, st))
    expect(st.applyStockDelta).not.toHaveBeenCalled()
    expect(calls.find((c) => c.url === '/api/products')!.inm).toBeUndefined()
    expect(st.replaceProducts).toHaveBeenCalledWith(PRODUCTS.data, expect.any(Date), ETAG.products)
    expect(log).toHaveBeenCalled()
  })

  it('delta con cuerpo inválido borra el ETag', async () => {
    const etags: Record<string, string | null> = { products: '"3-10"' }
    const st = storeWithEtags(etags)
    const { fn } = backendFake({ etags: true })
    fn.mockImplementationOnce(async () => new Response('{"success":true,"data":{"version":"x"}}', { status: 200 }))
    await runCycle(mk(fn, st))
    expect(st.setEtag).toHaveBeenCalledWith('products', null)
  })

  it('delta con versión menor a la guardada (backend reiniciado): borra el ETag', async () => {
    const etags: Record<string, string | null> = { products: '"3-10"' }
    const st = storeWithEtags(etags)
    const { fn, calls } = backendFake({ etags: true, deltaVersion: 2 })
    await runCycle(mk(fn, st))
    expect(etags.products).toBeNull()
    expect(calls.find((c) => c.url === '/api/products')!.inm).toBeUndefined()
  })

  it('un ETag con otro formato no pide delta', async () => {
    const st = storeWithEtags({ products: 'W/"abc"' })
    const { fn, calls } = backendFake({ etags: true })
    await runCycle(mk(fn, st))
    expect(calls.some((c) => c.url.includes('/stock'))).toBe(false)
  })

  it('falla de red en el delta se ignora (no borra el ETag); la ruta de productos decide el resultado', async () => {
    const etags: Record<string, string | null> = { products: '"3-10"' }
    const st = storeWithEtags(etags)
    const { fn } = backendFake({ etags: true, delta: 'error', deltaVersion: 10 })
    const s = mk(fn, st)
    await runCycle(s)
    expect(etags.products).toBe('"3-10"')
    expect(s.inRecovery).toBe(false)
  })

  it('backend viejo: 200 sin ETag borra el guardado (se pasa null a replaceProducts)', async () => {
    const st = storeWithEtags({ products: '"3-10"' })
    const { fn } = backendFake({ etags: false, delta: 404 })
    await runCycle(mk(fn, st))
    expect(st.replaceProducts).toHaveBeenCalledWith(PRODUCTS.data, expect.any(Date), null)
  })

  it('un 304 sin haber mandado validador cuenta como fallo de la ruta crítica', async () => {
    const st = makeStore()
    const fn = vi.fn(async (input: string) =>
      String(input).endsWith('/api/health') ? new Response('{}', { status: 200 }) : new Response(null, { status: 304 }),
    )
    const s = syncer(fn as never, () => st)
    await runCycle(s)
    expect(s.online).toBe(false)
  })

  it('un fallo de SQLite en el delta no rompe el ciclo', async () => {
    const st = storeWithEtags({ products: '"3-10"' })
    ;(st.applyStockDelta as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('disco')
    })
    const { fn } = backendFake({ etags: true, deltaVersion: 12 })
    const s = mk(fn, st)
    await runCycle(s)
    expect(s.online).toBe(true)
  })
})
