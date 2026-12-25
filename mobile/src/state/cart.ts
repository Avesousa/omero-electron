import { create } from 'zustand'
import { isWeightLine, unitLine, weightLine } from '../domain/cartLines'
import { lineTotal, roundKg } from '../domain/quantity'
import { newLineId } from '../domain/cartLines'
import type { CartItem, Product } from '../domain/types'

/** Carrito de la venta en curso. Mismas reglas que el POS: las unidades de un producto se acumulan en una línea al final. */
interface CartState {
  items: CartItem[]
  add(product: Product, quantity?: number): void
  addWeight(product: Product, weightKg: number, labelTotal?: number): void
  setQuantity(lineId: string, quantity: number): void
  remove(lineId: string): void
  clear(): void
}

export const useCart = create<CartState>(set => ({
  items: [],
  add: (product, quantity = 1) =>
    set(s => {
      const existing = s.items.find(i => i.code === product.code && !isWeightLine(i))
      const line = existing
        ? unitLine(product, existing.quantity + quantity, existing.originalPrice)
        : unitLine(product, quantity)
      return { items: [...s.items.filter(i => i !== existing), line] }
    }),
  addWeight: (product, weightKg, labelTotal) => set(s => ({ items: [...s.items, weightLine(product, weightKg, labelTotal)] })),
  setQuantity: (lineId, quantity) =>
    set(s => ({
      items: s.items.map(i => {
        if (i.id !== lineId) return i
        const price = i.originalPrice || i.price || 0
        const q = isWeightLine(i) ? roundKg(quantity) : quantity
        return { ...i, id: newLineId(), quantity: q, price, total: lineTotal(q, price), fixedTotal: undefined }
      }),
    })),
  remove: lineId => set(s => ({ items: s.items.filter(i => i.id !== lineId) })),
  clear: () => set({ items: [] }),
}))

export const cartTotal = (items: CartItem[]): number => items.reduce((s, i) => s + i.total, 0)
