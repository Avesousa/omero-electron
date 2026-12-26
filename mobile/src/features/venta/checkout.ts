import { useEffect, useMemo, useState } from 'react'
import { applyPromotions, hasTimeRules } from '../../domain/promotions'
import type { CartItem } from '../../domain/types'
import { cartTotal, useCart } from '../../state/cart'
import { usePromotions } from './promotions'
import { ensureVentaData } from './ventaData'

/**
 * Lo que se cobra: las líneas del carrito con las promociones aplicadas (precio de promo, `promotionId`,
 * `promotionName` y `originalPrice`) y el total. El cobro lo llama justo al abrirse y conserva esas líneas durante el
 * pago, como el POS de escritorio.
 */
export function getCheckout(): { items: CartItem[]; total: number } {
  const { promotions, timeZone } = usePromotions.getState()
  const items = applyPromotions(useCart.getState().items, promotions, new Date(), timeZone)
  return { items, total: cartTotal(items) }
}

/** Cada cuánto se recalcula la vigencia de promos con día u horario mientras hay productos en el carrito. */
const SCHEDULE_TICK_MS = 5_000

/** Lo mismo que `getCheckout`, reactivo: cambia con el carrito, las promos y el paso del tiempo. */
export function useCheckout(): { items: CartItem[]; total: number } {
  const raw = useCart(s => s.items)
  const promotions = usePromotions(s => s.promotions)
  const timeZone = usePromotions(s => s.timeZone)
  const [tick, setTick] = useState(0)
  const watch = raw.length > 0 && hasTimeRules(promotions)

  useEffect(() => {
    void ensureVentaData()
  }, [])

  useEffect(() => {
    if (!watch) return
    const timer = window.setInterval(() => setTick(t => t + 1), SCHEDULE_TICK_MS)
    return () => window.clearInterval(timer)
  }, [watch])

  return useMemo(() => {
    const items = raw.length ? applyPromotions(raw, promotions, new Date(), timeZone) : []
    return { items, total: cartTotal(items) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, promotions, timeZone, tick])
}
