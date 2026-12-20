import { useEffect, useState, useMemo, useCallback } from 'react'
import type { CartItem, Product } from '../types'
import { STRINGS } from '../constants/strings'
import { price, fingerprint } from '@/lib/pricing'
import { getTenantTimeZone } from '@/lib/tenantTime'
import { useDiscounts } from './useDiscounts'
import { usePromotions } from './usePromotions'
import { isWeightLine, newLineId, unitLine, weightLine } from '../lib/cartLines'
import { lineTotal, roundKg } from '@/lib/quantity'

export const useCart = (showNotification?: (message: string, type: 'success' | 'error' | 'info') => void, canUseDiscounts = true) => {
  const [rawCart, setRawCart] = useState<CartItem[]>([])
  const [scheduleTick, setScheduleTick] = useState(0)
  const { promotions } = usePromotions()
  const discounts = useDiscounts(canUseDiscounts)
  const [selectedDiscountIds, setSelectedDiscountIds] = useState<string[]>([])
  const [removedPromos, setRemovedPromos] = useState(new Map<string,string>())
  const cart = rawCart
  const removePromotion = (id: string) => {
    const promo = promotions.find(p => p.id === id)
    if (promo) setRemovedPromos(prev => new Map(prev).set(id, fingerprint(cart, promo)))
  }
  useEffect(() => {
    if (!removedPromos.size) return
    const next = new Map(removedPromos)
    for (const [id, signature] of removedPromos) {
      const promo = promotions.find(p => p.id === id)
      if (!promo || signature !== fingerprint(rawCart, promo)) next.delete(id)
    }
    if (next.size !== removedPromos.size) setRemovedPromos(next)
  }, [rawCart, promotions, removedPromos])
  const addDiscount = (id: string) => {
    if (discounts.some(d => d.id === id)) setSelectedDiscountIds(prev => prev.includes(id) ? prev : [...prev,id])
  }
  const removeDiscount = (id: string) => setSelectedDiscountIds(prev => prev.filter(d => d !== id))
  const watchSchedule = rawCart.length > 0 && promotions.some(promo =>
    promo.startsAt || promo.endsAt || promo.days?.length || (promo.timeFrom && promo.timeTo)
  )

  useEffect(() => {
    if (!watchSchedule) return
    const timer = window.setInterval(() => setScheduleTick(tick => tick + 1), 1000)
    return () => window.clearInterval(timer)
  }, [watchSchedule])

  const calculate = useCallback((isCreditSale = false, now = new Date()) => price({
    cart, promotions, discounts, selectedDiscountIds, removedPromos, isCreditSale, now, timeZone: getTenantTimeZone(),
  }), [cart, promotions, discounts, selectedDiscountIds, removedPromos])
  const priced = useMemo(() => calculate(), [calculate, scheduleTick])
  const getCheckout = (isCreditSale = false, now = new Date()) => {
    const result = calculate(isCreditSale, now)
    if (result.droppedDiscounts.length) {
      const dropped = new Set(result.droppedDiscounts.map(d => d.id))
      setSelectedDiscountIds(prev => prev.filter(id => !dropped.has(id)))
    }
    return { ...result, items: result.segments, asOf: now }
  }

  /** Agrega unidades. Las líneas por unidad de un mismo producto se acumulan en una sola. */
  const addToCart = (product: Product, quantity: number) => {
    setRawCart(prev => {
      const existingItem = prev.find(item => item.code === product.code && !isWeightLine(item))
      // Si existe, se remueve de su posición y se agrega al final con la nueva cantidad
      const line = existingItem
        ? unitLine(product, existingItem.quantity + quantity, existingItem.originalPrice)
        : unitLine(product, quantity)
      return [...prev.filter(item => item !== existingItem), line]
    })

    if (showNotification) {
      showNotification(`${STRINGS.NOTIF_PRODUCT_ADDED} ${product.name}`, 'success')
    }
  }

  /**
   * Agrega una pesada: siempre es una línea nueva (dos pesadas del mismo producto son dos líneas).
   * `labelTotal` = importe impreso en la etiqueta de la balanza, si lo trae.
   */
  const addWeightToCart = (product: Product, weightKg: number, labelTotal?: number) => {
    setRawCart(prev => [...prev, weightLine(product, weightKg, labelTotal)])
    if (showNotification) {
      showNotification(`${STRINGS.NOTIF_PRODUCT_ADDED} ${product.name}`, 'success')
    }
  }

  /** Corrige el peso de una pesada ya cargada (el importe se recalcula con el precio por kg). */
  const updateCartItemWeight = (lineId: string, weightKg: number) => {
    setRawCart(prev => prev.map(item => {
      if (item.id !== lineId || !isWeightLine(item)) return item
      const quantity = roundKg(weightKg)
      const price = item.originalPrice || item.price || 0
      return { ...item, id: newLineId(), quantity, price, total: lineTotal(quantity, price), fixedTotal: undefined }
    }))
  }

  const removeFromCart = (index: number) => {
    const item = cart[index]
    if (item) {
      setRawCart(prev => prev.filter((_, i) => i !== index))
      if (showNotification) {
        showNotification(`${STRINGS.NOTIF_PRODUCT_DELETED} ${item.name}`, 'info')
      }
      return true
    }
    return false
  }

  /** Cambia la cantidad de la línea por unidad de un producto (las pesadas se corrigen con `updateCartItemWeight`). */
  const updateCartItemQuantity = (productCode: string, newQuantity: number) => {
    setRawCart(prev => {
      const existingItem = prev.find(item => item.code === productCode && !isWeightLine(item))
      if (!existingItem) return prev

      const itemPrice = existingItem.originalPrice || existingItem.price || 0
      const updatedItem: CartItem = {
        ...existingItem,
        id: newLineId(), // Nuevo ID para forzar re-render
        price: itemPrice,
        quantity: newQuantity,
        total: lineTotal(newQuantity, itemPrice),
        originalPrice: itemPrice,
      }
      // Remover el item existente y agregar el actualizado al final
      return [...prev.filter(item => item !== existingItem), updatedItem]
    })
  }

  const clearCart = () => {
    setRawCart([])
    setSelectedDiscountIds([])
    setRemovedPromos(new Map())
    if (showNotification) {
      showNotification(STRINGS.NOTIF_CART_CLEARED, 'success')
    }
  }

  return {
    cart,
    addToCart,
    addWeightToCart,
    updateCartItemQuantity,
    updateCartItemWeight,
    removeFromCart,
    clearCart,
    ...priced,
    discounts, selectedDiscountIds, addDiscount, removeDiscount, removePromotion,
    getCheckout,
    itemCount: cart.length
  }
}
