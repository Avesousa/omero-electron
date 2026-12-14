import { describe, expect, it } from 'vitest'
import { unitLine, weightLine } from '../../domain/cartLines'
import { DEFAULT_SCALE_CONFIG, type ScaleConfig } from '../../domain/scale'
import type { Product } from '../../domain/types'
import { freePriceProduct, isFreePriceLine, resolveCode, unitStockProblem } from './saleLogic'

const coca: Product = { id: '1', name: 'Coca', code: '101', barcode: '7790895000997', price: 1500, stock: 3, saleFormat: 'UNIT' }
const queso: Product = { id: '2', name: 'Queso', code: '202', price: 10000, stock: 5, saleFormat: 'GRAMS', scalePlu: 123 }
const vacio: Product = { id: '3', name: 'Agotado', code: '303', price: 100, stock: 0, saleFormat: 'UNIT' }
const huevo: Product = { id: '4', name: 'Huevo', code: '404', price: 4000, stock: 1, saleFormat: 'MIXED', unitWeightKg: 0.06, unitPrice: 240 }
const products = [coca, queso, vacio, huevo]
const scale: ScaleConfig = { enabled: true, brand: 'SYSTEL', templates: ['20PPPPIIIIII'], amountDecimals: 2, weightDecimals: 3 }

describe('resolveCode', () => {
  it('000 es precio libre', () => {
    expect(resolveCode('000', products, scale, [])).toEqual({ kind: 'free-price' })
  })

  it('por código o código de barras', () => {
    expect(resolveCode('101', products, scale, [])).toEqual({ kind: 'product', product: coca })
    expect(resolveCode(' 7790895000997 ', products, scale, [])).toEqual({ kind: 'product', product: coca })
  })

  it('con peso pide los kg; sin stock avisa', () => {
    expect(resolveCode('202', products, scale, [])).toEqual({ kind: 'weight', product: queso })
    expect(resolveCode('303', products, scale, [])).toEqual({ kind: 'no-stock', product: vacio })
  })

  it('etiqueta de balanza con importe', () => {
    expect(resolveCode('2001230042004', products, scale, [])).toEqual({
      kind: 'scale-line', product: queso, weightKg: 0.004, labelTotal: 42,
    })
  })

  it('balanza apagada: la etiqueta no se encuentra', () => {
    expect(resolveCode('2001230042004', products, DEFAULT_SCALE_CONFIG, [])).toEqual({ kind: 'not-found', code: '2001230042004' })
  })

  it('etiqueta de un PLU desconocido es un error', () => {
    expect(resolveCode('2009990042009', products, scale, []).kind).toMatch(/error|not-found/)
  })

  it('no encontrado', () => {
    expect(resolveCode('999', products, scale, [])).toEqual({ kind: 'not-found', code: '999' })
  })
})

describe('unitStockProblem', () => {
  it('suma lo que ya está en el carrito', () => {
    const cart = [unitLine(coca, 2)]
    expect(unitStockProblem(coca, cart, 1)).toBeNull()
    expect(unitStockProblem(coca, [unitLine(coca, 3)], 1)).toMatch(/Stock insuficiente de Coca/)
  })

  it('al cambiar la cantidad de una línea no se cuenta esa línea', () => {
    const line = unitLine(coca, 2)
    expect(unitStockProblem(coca, [line], 3, line.id)).toBeNull()
    expect(unitStockProblem(coca, [line], 4, line.id)).not.toBeNull()
  })

  it('por unidad y peso: cuenta los kg de cada unidad y las pesadas', () => {
    expect(unitStockProblem(huevo, [], 16)).toBeNull()
    expect(unitStockProblem(huevo, [], 17)).not.toBeNull()
    expect(unitStockProblem(huevo, [weightLine(huevo, 0.5)], 9)).not.toBeNull()
  })
})

describe('precio libre', () => {
  it('cada importe es un producto propio', () => {
    const p = freePriceProduct(1234.5, 42)
    expect(p).toMatchObject({ code: '000-42', name: 'Precio libre', price: 1234.5 })
    expect(isFreePriceLine(unitLine(p, 1))).toBe(true)
    expect(isFreePriceLine(unitLine(coca, 1))).toBe(false)
  })
})
