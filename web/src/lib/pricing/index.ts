import type { CartItem } from '@/app/pos/types'
import { isPromotionActiveNow } from '@/lib/promotions/schedule'
import { allocatePromotion, fingerprint } from './promotions'
import { afterDiscount, fromCents, roundCents, toCents } from './money'
import type { AdjustmentRow, Discount, PricedCart, PricingInput, Promotion, Segment } from './types'

export { fingerprint } from './promotions'
export type { AdjustmentRow, CartRow, Discount, Promotion, Segment } from './types'

interface Portion {
  quantity: number
  unitCents: number
  promotion?: Promotion
}

interface Adjustment extends AdjustmentRow {
  anchor?: string
  cents: number
}

function pricePortion(item: CartItem, portion: Portion, discounts: Discount[], adjustments: Map<string, Adjustment>): Segment {
  const byTotal = item.saleUnit === 'KG' || item.fixedTotal
  const listPrice = item.price
  const originalTotal = byTotal ? toCents(item.total) : portion.unitCents * portion.quantity
  let unit = portion.unitCents
  let total = originalTotal
  const applied: Segment['discounts'] = []
  let stackable = true
  for (const discount of discounts) {
    if (item.code === '000' || item.code.startsWith('000-') || !item.categoryId || !discount.effectiveCategoryIds.includes(item.categoryId)) continue
    if (portion.promotion && !discount.combinableWithPromotions) continue
    if (applied.length && (!stackable || !discount.combinableWithDiscounts)) continue
    const before = total
    if (byTotal) {
      total = afterDiscount(total, discount.percent)
      unit = roundCents(total / portion.quantity)
    } else {
      unit = afterDiscount(unit, discount.percent)
      total = unit * portion.quantity
    }
    const amount = before - total
    applied.push({ discountId: discount.id, discountName: discount.name, percent: discount.percent, amount: fromCents(amount) })
    const row = adjustments.get(discount.id)!
    row.cents -= amount
    row.reached = true
    row.anchor ??= item.id
    stackable = discount.combinableWithDiscounts
  }

  return {
    ...item, quantity: portion.quantity, price: fromCents(unit), total: fromCents(total), listPrice,
    promotionId: portion.promotion?.id, promotionName: portion.promotion?.name,
    discounts: applied,
    ...(applied.length && portion.promotion ? { promotionUnitPrice: fromCents(portion.unitCents) } : {}),
    ...(applied.length && item.fixedTotal ? { preDiscountTotal: fromCents(originalTotal) } : {}),
  }
}

export function price(input: PricingInput): PricedCart {
  const { cart, promotions, now, timeZone } = input
  const remaining = new Map(cart.map(item => [item.id, item.quantity]))
  const portions = new Map<string, Portion[]>()
  const promoRows = new Map<string, Adjustment>()
  const addPortion = (item: CartItem, quantity: number, unitCents: number, promotion?: Promotion) => {
    const list = portions.get(item.id) ?? []
    const existing = list.find(p => p.unitCents === unitCents && p.promotion?.id === promotion?.id)
    if (existing) existing.quantity += quantity
    else list.push({ quantity, unitCents, promotion })
    portions.set(item.id, list)
  }
  for (const promo of promotions) {
    if (promo.status !== 'ACTIVE' || !isPromotionActiveNow(promo, now, timeZone)) continue
    const excluded = input.removedPromos?.has(promo.id) && input.removedPromos.get(promo.id) === fingerprint(cart, promo)
    const row: Adjustment = { kind: 'PROMO', refId: promo.id, name: promo.name, total: 0, cents: 0, reached: true }
    const count = allocatePromotion(promo, cart, remaining, (item, qty, promoPrice) => {
      remaining.set(item.id, remaining.get(item.id)! - qty)
      const list = toCents(item.price)
      const unit = excluded ? list : toCents(promoPrice)
      addPortion(item, qty, unit, excluded ? undefined : promo)
      row.cents -= (list - unit) * qty
    })
    if (count && !excluded) {
      if (promo.applyMode === 'FULL_SETS') row.count = count
      promoRows.set(promo.id, row)
    }
  }

  const active = new Map((input.discounts ?? []).filter(d => d.status === 'ACTIVE').map(d => [d.id, d]))
  const selected = [...new Set(input.selectedDiscountIds)].map(id => active.get(id)).filter((d): d is Discount => !!d)
  const droppedDiscounts = input.isCreditSale ? selected.filter(d => !d.appliesToCredit) : []
  const discounts = selected.filter(d => !input.isCreditSale || d.appliesToCredit)
  const discountRows = new Map<string, Adjustment>(discounts.map(d => [d.id, {
    kind: 'DISCOUNT', refId: d.id, name: d.name, total: 0, cents: 0, reached: false,
  }]))
  const segments: Segment[] = []
  let totalCents = 0
  for (const item of cart) {
    const left = remaining.get(item.id)!
    if (left > 0) addPortion(item, left, toCents(item.price))
    for (const part of portions.get(item.id) ?? []) {
      if (part.promotion) {
        const row = promoRows.get(part.promotion.id)!
        row.anchor ??= item.id
      }
      const segment = pricePortion(item, part, discounts, discountRows)
      totalCents += toCents(segment.total)
      segments.push(segment)
    }
  }

  // La caja numera del producto más nuevo al más antiguo. Cada ajuste sigue al último producto alcanzado.
  const rows: PricedCart['rows'] = []
  const byAnchor = new Map<string | undefined, AdjustmentRow[]>()
  for (const { anchor, cents, ...adjustment } of [...promoRows.values(), ...discountRows.values()]) {
    const group = byAnchor.get(anchor) ?? []
    group.push({ ...adjustment, total: fromCents(cents) })
    byAnchor.set(anchor, group)
  }
  for (const item of [...cart].reverse()) rows.push({ kind: 'PRODUCT', item }, ...(byAnchor.get(item.id) ?? []))
  rows.push(...(byAnchor.get(undefined) ?? []))
  return { rows, segments, total: fromCents(totalCents), droppedDiscounts }
}

