import { beforeEach, describe, expect, it, vi } from 'vitest'

const saved: Record<string, unknown> = {}
vi.mock('../native/prefs', () => ({
  prefGet: async (k: string) => saved[k] ?? null,
  prefSet: async (k: string, v: unknown) => {
    saved[k] = v
  },
  prefRemove: async (k: string) => {
    delete saved[k]
  },
}))

import { setFetch } from '../api/client'
import { fetchProductByCode, upsertProduct, useCatalog } from './catalog'
import type { Product } from '../domain/types'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const prod = (id: string, code: string, name = 'X'): Product =>
  ({ id, code, name, price: 100, stock: 5, saleFormat: 'UNIT' }) as Product

describe('catálogo del celular', () => {
  beforeEach(() => {
    useCatalog.setState({ products: [prod('1', '779')], loadedAt: 1, refreshing: false, error: null })
    for (const k of Object.keys(saved)) delete saved[k]
  })

  it('upsert reemplaza por id y guarda el caché', async () => {
    await upsertProduct(prod('1', '779', 'Nuevo nombre'))
    expect(useCatalog.getState().products).toHaveLength(1)
    expect(useCatalog.getState().products[0].name).toBe('Nuevo nombre')
    expect(saved['catalog.products']).toMatchObject({ at: 1 })
  })

  it('trae del servidor un código que falta y lo suma', async () => {
    const urls: string[] = []
    setFetch(async url => {
      urls.push(String(url))
      return json(200, { success: true, data: { id: 2, code: '123', name: 'Alfajor', sellingPrice: 900, stock: 3 } })
    })
    const p = await fetchProductByCode(' 123 ')
    expect(p).toMatchObject({ id: '2', code: '123', price: 900 })
    expect(urls[0]).toMatch(/\/api\/products\/123$/)
    expect(useCatalog.getState().products.map(x => x.code)).toEqual(['779', '123'])
  })

  it('no toca el catálogo si el servidor no lo tiene', async () => {
    setFetch(async () => json(404, { success: false, error: 'no existe', code: 'PRODUCT_NOT_FOUND' }))
    expect(await fetchProductByCode('999')).toBeNull()
    expect(useCatalog.getState().products).toHaveLength(1)
  })

  it('sin conexión devuelve null', async () => {
    setFetch(async () => {
      throw new TypeError('fail')
    })
    expect(await fetchProductByCode('999')).toBeNull()
  })
})
