import { describe, expect, it } from 'vitest'
import type { Product } from '../../domain/types'
import { localPage, mergePage, PAGE_SIZE, pagePath } from './productPages'

const raw = (id: number, name = `Prod ${id}`) => ({ id, code: String(id), name, sellingPrice: 100, stock: 5, saleFormat: 'UNIT' })

describe('pagePath', () => {
  it('sin búsqueda ordena por nombre', () => {
    expect(pagePath('', 0)).toBe('/api/products/page?page=0&size=60&sort=name%2Casc')
  })
  it('con búsqueda deja la relevancia del servidor', () => {
    expect(pagePath(' coca ', 2)).toBe('/api/products/page?page=2&size=60&q=coca')
  })
})

describe('mergePage', () => {
  it('suma la página y dice si hay más', () => {
    const a = mergePage([], { content: [raw(1), raw(2)], page: 0, totalPages: 3, totalElements: 130 })
    expect(a.items.map(p => p.id)).toEqual(['1', '2'])
    expect(a.hasMore).toBe(true)
    expect(a.total).toBe(130)
    const b = mergePage(a.items, { content: [raw(2), raw(3)], page: 2, totalPages: 3 })
    expect(b.items.map(p => p.id)).toEqual(['1', '2', '3'])
    expect(b.hasMore).toBe(false)
  })
})

describe('localPage', () => {
  const all = Array.from({ length: 130 }, (_, i) => ({ id: String(i), code: String(i), name: `Item ${String(i).padStart(3, '0')}` }) as Product)
  it('muestra de a 60', () => {
    expect(localPage(all, '', 1).items).toHaveLength(PAGE_SIZE)
    expect(localPage(all, '', 1).hasMore).toBe(true)
    expect(localPage(all, '', 3).items).toHaveLength(130)
    expect(localPage(all, '', 3).hasMore).toBe(false)
  })
  it('filtra con la búsqueda', () => {
    const r = localPage(all, 'item 05', 1)
    expect(r.items.map(p => p.name).sort()).toEqual(['Item 005', 'Item 050', 'Item 051', 'Item 052', 'Item 053', 'Item 054', 'Item 055', 'Item 056', 'Item 057', 'Item 058', 'Item 059', 'Item 105'])
    expect(r.hasMore).toBe(false)
  })
})
