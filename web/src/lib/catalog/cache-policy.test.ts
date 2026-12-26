// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { matchCatalogRoute } from './cache-policy'

describe('matchCatalogRoute', () => {
  it('lista de productos y de promociones sin query', () => {
    expect(matchCatalogRoute('GET', '/api/products', '')).toEqual({ kind: 'products' })
    expect(matchCatalogRoute('GET', '/api/promotions', '')).toEqual({ kind: 'promotions' })
  })

  it('un "?" vacío cuenta como sin query', () => {
    expect(matchCatalogRoute('GET', '/api/products', '?')).toEqual({ kind: 'products' })
  })

  it('tolera la barra final', () => {
    expect(matchCatalogRoute('GET', '/api/products/', '')).toEqual({ kind: 'products' })
    expect(matchCatalogRoute('GET', '/api/promotions/', '')).toEqual({ kind: 'promotions' })
  })

  it('apartados de caja: la lista se cachea; las demás rutas de caja no', () => {
    expect(matchCatalogRoute('GET', '/api/cash-set-aside-rules', '')).toEqual({ kind: 'cashRules' })
    expect(matchCatalogRoute('GET', '/api/cash-set-aside-rules/1', '')).toBeNull()
    expect(matchCatalogRoute('GET', '/api/cash-sessions/current', '')).toBeNull()
  })

  it('producto por código/código de barras/id numérico', () => {
    expect(matchCatalogRoute('GET', '/api/products/001', '')).toEqual({ kind: 'product', code: '001' })
    expect(matchCatalogRoute('GET', '/api/products/7791234567890', '')).toEqual({ kind: 'product', code: '7791234567890' })
    expect(matchCatalogRoute('get', '/api/products/12', '')).toEqual({ kind: 'product', code: '12' })
  })

  it.each(['/api/products/search', '/api/products/bulk-upload', '/api/products/abc', '/api/products/12abc', '/api/products/-1'])(
    'no cachea rutas con nombre o no numéricas: %s',
    (path) => {
      expect(matchCatalogRoute('GET', path, '')).toBeNull()
    },
  )

  it('no cachea si trae query (una lista filtrada sería incorrecta)', () => {
    expect(matchCatalogRoute('GET', '/api/products', '?categoryId=1')).toBeNull()
    expect(matchCatalogRoute('GET', '/api/promotions', '?status=ACTIVE')).toBeNull()
    expect(matchCatalogRoute('GET', '/api/products/001', '?x=1')).toBeNull()
  })

  it('delta de stock: solo con ?since=<dígitos>', () => {
    expect(matchCatalogRoute('GET', '/api/products/stock', '?since=345')).toEqual({ kind: 'stockDelta', since: 345 })
    expect(matchCatalogRoute('GET', '/api/products/stock/', '?since=0')).toEqual({ kind: 'stockDelta', since: 0 })
  })

  it.each(['', '?', '?since=abc', '?since=', '?since=-1', '?since=1&x=2', '?x=2&since=1', '?since=1234567890123456789'])(
    'delta de stock con query inválida no matchea: %j',
    (search) => {
      expect(matchCatalogRoute('GET', '/api/products/stock', search)).toBeNull()
    },
  )

  it('delta de stock: otros métodos no matchean', () => {
    expect(matchCatalogRoute('POST', '/api/products/stock', '?since=1')).toBeNull()
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])('solo GET: %s no aplica', (method) => {
    expect(matchCatalogRoute(method, '/api/products', '')).toBeNull()
    expect(matchCatalogRoute(method, '/api/products/001', '')).toBeNull()
  })

  it.each(['/api/products/001/stock', '/api/products/1/2', '/api/sales', '/api/expenses', '/api/promotions/5', '/products', '/api'])(
    'otras rutas no aplican: %s',
    (path) => {
      expect(matchCatalogRoute('GET', path, '')).toBeNull()
    },
  )

  it('medios de pago activos del cobro', () => {
    expect(matchCatalogRoute('GET', '/api/payment-methods/active', '')).toEqual({ kind: 'paymentMethods' })
    expect(matchCatalogRoute('GET', '/api/payment-methods', '')).toBeNull()
    expect(matchCatalogRoute('POST', '/api/payment-methods/active', '')).toBeNull()
  })

  it('configuración de negocio por clave (p. ej. mp_offline)', () => {
    expect(matchCatalogRoute('GET', '/api/business/config/mp_offline', '')).toEqual({ kind: 'setting', key: 'mp_offline' })
    expect(matchCatalogRoute('GET', '/api/business/config/currency/', '')).toEqual({ kind: 'setting', key: 'currency' })
  })

  it.each(['/api/business/config', '/api/business/config/', '/api/business/config/a-b', '/api/business/config/a/b', '/api/business/config/mp offline'])(
    'no cachea la lista completa ni claves raras: %s',
    (path) => {
      expect(matchCatalogRoute('GET', path, '')).toBeNull()
    },
  )

  it('la config solo se cachea con GET y sin query', () => {
    expect(matchCatalogRoute('PUT', '/api/business/config/mp_offline', '')).toBeNull()
    expect(matchCatalogRoute('GET', '/api/business/config/mp_offline', '?x=1')).toBeNull()
  })

  it('rechaza códigos absurdamente largos (>20 dígitos)', () => {
    expect(matchCatalogRoute('GET', `/api/products/${'1'.repeat(21)}`, '')).toBeNull()
  })
})
