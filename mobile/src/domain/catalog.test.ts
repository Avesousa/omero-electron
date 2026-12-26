import { describe, it, expect } from 'vitest'
import { findByCode, searchProducts, transformProduct } from './catalog'

const raw = [
  { id: 1, name: 'Coca Cola 500', code: '101', barcode: '7790895000997', sellingPrice: 1500, stock: 10 },
  { id: 2, name: 'Alfajor Jorgito', code: '202', sellingPrice: 800, stock: 5 },
  { id: 3, name: 'Café molido', code: '303', sellingPrice: 4000, stock: 2 },
]
const products = raw.map(transformProduct)

describe('catalog', () => {
  it('transforma el producto', () => {
    expect(products[0]).toMatchObject({ id: '1', price: 1500, saleFormat: 'UNIT', unitPrice: null })
  })
  it('encuentra por código y por código de barras', () => {
    expect(findByCode(products, '202')?.name).toBe('Alfajor Jorgito')
    expect(findByCode(products, '7790895000997')?.name).toBe('Coca Cola 500')
    expect(findByCode(products, '999')).toBeNull()
  })
  it('busca sin tildes y por palabras', () => {
    expect(searchProducts(products, 'cafe').map(p => p.id)).toEqual(['3'])
    expect(searchProducts(products, 'cola coca').map(p => p.id)).toEqual(['1'])
  })
})
