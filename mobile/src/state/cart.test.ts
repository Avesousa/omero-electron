import { describe, it, expect, beforeEach } from 'vitest'
import { cartTotal, useCart } from './cart'
import type { Product } from '../domain/types'

const coca: Product = { id: '1', name: 'Coca', code: '101', price: 1500, stock: 10, saleFormat: 'UNIT' }
const chicle: Product = { id: '3', name: 'Chicle', code: '303', price: 2000, stock: 10, saleFormat: 'UNIT' }
const pan: Product = { id: '2', name: 'Pan', code: '202', price: 2000, stock: 10, saleFormat: 'GRAMS' }

describe('cart', () => {
  beforeEach(() => useCart.getState().clear())

  it('acumula unidades del mismo producto y lo deja al final', () => {
    const c = useCart.getState()
    c.add(coca)
    c.add(chicle, 1)
    c.add(coca, 2)
    const items = useCart.getState().items
    expect(items.map(i => i.code)).toEqual(['303', '101'])
    expect(items[1].quantity).toBe(3)
    expect(cartTotal(items)).toBe(2000 + 4500)
  })

  it('las pesadas son líneas separadas', () => {
    const c = useCart.getState()
    c.addWeight(pan, 0.5)
    c.addWeight(pan, 0.25)
    const items = useCart.getState().items
    expect(items).toHaveLength(2)
    expect(cartTotal(items)).toBe(1500)
  })

  it('cambia cantidad y borra', () => {
    useCart.getState().add(coca)
    const id = useCart.getState().items[0].id
    useCart.getState().setQuantity(id, 4)
    expect(useCart.getState().items[0].total).toBe(6000)
    useCart.getState().remove(useCart.getState().items[0].id)
    expect(useCart.getState().items).toHaveLength(0)
  })
})
