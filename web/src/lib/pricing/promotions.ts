import type { CartItem } from '@/app/pos/types'
import { pickTier } from '@/lib/promotions/tiers'
import type { Promotion, PromotionProduct } from './types'

type Entry = { item: CartItem; rule: PromotionProduct; available: number }
export type Take = (line: CartItem, quantity: number, promotionalPrice: number) => void

export function fingerprint(cart: CartItem[], promotion: Promotion): string {
  const codes = new Set(promotion.products.map(rule => rule.productCode))
  return JSON.stringify(cart.filter(item => item.saleUnit !== 'KG' && codes.has(item.code))
    .map(({code, quantity}) => [code, quantity] as const)
    .sort(([a], [b]) => a.localeCompare(b)))
}

function takeCheapest(entries: Entry[], quantity: number, take: Take) {
  for (const entry of [...entries].sort((a, b) => a.item.price - b.item.price)) {
    const count = Math.min(entry.available, quantity)
    if (count > 0) take(entry.item, count, entry.rule.promotionalPrice)
    quantity -= count
    if (quantity <= 0) break
  }
}

/** Devuelve la cantidad de combos para el ticket. El orden de las entradas es el de carga del carrito. */
export function allocatePromotion(promotion: Promotion, cart: CartItem[], remaining: Map<string, number>, take: Take): number {
  const fullSets = promotion.applyMode === 'FULL_SETS'
  const byCode = new Map<string, PromotionProduct[]>()
  for (const rule of promotion.products) {
    if (!(rule.minQuantity > 0)) continue
    const tiers = byCode.get(rule.productCode) ?? []
    tiers.push(rule)
    byCode.set(rule.productCode, tiers)
  }
  const entries: Entry[] = []
  let count = 0
  for (const item of cart) {
    const tiers = byCode.get(item.code)
    if (!tiers || item.saleUnit === 'KG' || item.code === '000' || item.code.startsWith('000-')) continue
    let available = remaining.get(item.id) ?? 0
    if (promotion.type !== 'VOLUME') {
      entries.push({ item, rule: tiers[0], available })
    } else if (fullSets) {
      for (const tier of [...tiers].sort((a,b) => b.minQuantity - a.minQuantity)) {
        const sets = Math.floor(available / tier.minQuantity)
        if (!sets) continue
        const units = sets * tier.minQuantity
        take(item, units, tier.promotionalPrice)
        available -= units
        count += sets
      }
    } else {
      const tier = pickTier(tiers, item.quantity)
      if (tier && available > 0) {
        take(item, available, tier.promotionalPrice)
        count = 1
      }
    }
  }
  if (promotion.type === 'VOLUME') return count

  if (promotion.type === 'VOLUME_ASSOCIATION') {
    const threshold = promotion.minTotalQuantity ?? 0
    if (threshold <= 0) return 0
    const units = entries.reduce((n,e) => n + (fullSets ? e.available : e.item.quantity), 0)
    const combos = Math.floor(units / threshold)
    if (!combos) return 0
    if (fullSets) {
      takeCheapest(entries, combos * threshold, take)
      return combos
    }
  } else {
    const slots = new Map<string, PromotionProduct[]>()
    const slotKey = (rule: PromotionProduct) => rule.variantGroupTag ? 'tag:' + rule.variantGroupTag : 'code:' + rule.productCode
    for (const rule of promotion.products) {
      const key = slotKey(rule)
      const rules = slots.get(key) ?? []
      rules.push(rule)
      slots.set(key, rules)
    }
    if (!slots.size) return 0
    const groups = Array.from(slots, ([key,rules]) => ({
      min: rules[0].minQuantity,
      entries: entries.filter(entry => slotKey(entry.rule) === key),
    }))
    if (fullSets) {
      const combos = Math.min(...groups.map(group => group.min > 0
        ? Math.floor(group.entries.reduce((n,e) => n + e.available, 0) / group.min) : 0))
      if (!combos) return 0
      for (const group of groups) takeCheapest(group.entries, combos * group.min, take)
      return combos
    }
    // ALL_UNITS conserva la regla histórica: una variante debe alcanzar su propio mínimo.
    if (!groups.every(group => group.entries.some(e => e.item.quantity >= e.rule.minQuantity))) return 0
  }
  for (const entry of entries) {
    if (entry.available > 0) take(entry.item, entry.available, entry.rule.promotionalPrice)
  }
  return entries.some(e => e.available > 0) ? 1 : 0
}

