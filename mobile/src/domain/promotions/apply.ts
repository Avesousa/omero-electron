/**
 * Promociones de la caja: cuáles aplican al carrito y a qué precio queda cada línea. Misma regla que el POS de
 * escritorio (`web/src/app/pos/hooks/usePromotions.ts`), en funciones puras para probarlas sin React.
 *
 *   ASSOCIATION / ASSOCIATION_VOLUME  aplica si cada "lugar" de la promo está en el carrito con su cantidad mínima
 *                                     (los productos con el mismo `variantGroupTag` comparten un lugar).
 *   VOLUME                            cada producto por separado; con escalones rige el más alto alcanzado.
 *   VOLUME_ASSOCIATION                la suma de unidades de los productos de la promo llega a `minTotalQuantity`.
 *
 * Las pesadas (líneas por kg) nunca cuentan ni cambian de precio. Si un producto está en dos promos, gana la primera.
 */
import { lineTotal } from '../quantity'
import { isWeightLine } from '../cartLines'
import type { CartItem } from '../types'
import { isPromotionActiveNow, type PromotionSchedule } from './schedule'
import { pickTier } from './tiers'

export interface PromotionProduct {
  productCode: string
  productName: string
  promotionalPrice: number
  minQuantity: number
  variantGroupTag?: string | null
  normalPrice?: number | null
  costPrice?: number | null
}

export type PromotionType = 'ASSOCIATION' | 'ASSOCIATION_VOLUME' | 'VOLUME' | 'VOLUME_ASSOCIATION'

export interface Promotion extends PromotionSchedule {
  id: string
  name: string
  type: PromotionType
  status: 'ACTIVE' | 'PAUSED' | 'FINISHED'
  minTotalQuantity?: number | null
  products: PromotionProduct[]
}

/** Zona por defecto del negocio (la misma del backend). */
export const DEFAULT_TENANT_TZ = 'America/Argentina/Buenos_Aires'

/** Promos que aplican ahora a este carrito. */
export function detectApplicablePromotions(
  fullCart: CartItem[],
  promotions: Promotion[],
  now: Date = new Date(),
  timeZone: string = DEFAULT_TENANT_TZ,
): Promotion[] {
  // Las promociones se activan por cantidad de unidades: una pesada no cuenta.
  const cart = fullCart.filter(item => !isWeightLine(item))
  const qtyOf = (code: string) => cart.find(item => item.code === code)?.quantity
  const meets = (pp: PromotionProduct) => {
    const q = qtyOf(pp.productCode)
    return q !== undefined && q >= pp.minQuantity
  }

  return promotions.filter(promotion => {
    if (promotion.status !== 'ACTIVE') return false
    if (!isPromotionActiveNow(promotion, now, timeZone)) return false
    switch (promotion.type) {
      case 'ASSOCIATION':
      case 'ASSOCIATION_VOLUME':
        return buildSlots(promotion.products).every(slot => slot.some(meets))
      case 'VOLUME':
        return promotion.products.some(meets)
      case 'VOLUME_ASSOCIATION': {
        if (!promotion.minTotalQuantity) return false
        const total = promotion.products.reduce((sum, pp) => sum + (qtyOf(pp.productCode) ?? 0), 0)
        return total >= promotion.minTotalQuantity
      }
      default:
        return false
    }
  })
}

/** El carrito con el precio de promoción en las líneas que corresponde (y el precio normal en las demás). */
export function applyPromotions(
  fullCart: CartItem[],
  promotions: Promotion[],
  now: Date = new Date(),
  timeZone: string = DEFAULT_TENANT_TZ,
): CartItem[] {
  const applicable = detectApplicablePromotions(fullCart, promotions, now, timeZone)
  const cart = fullCart.filter(item => !isWeightLine(item))
  const promoMap = new Map<string, { id: string; name: string; price: number }>()

  for (const promotion of applicable) {
    const volumeTiers = promotion.type === 'VOLUME' ? groupTiers(promotion.products) : null
    for (const pp of promotion.products) {
      if (promoMap.has(pp.productCode)) continue
      if (volumeTiers) {
        const item = cart.find(i => i.code === pp.productCode)
        const tier = item ? pickTier(volumeTiers.get(pp.productCode) ?? [], item.quantity) : null
        if (tier) promoMap.set(pp.productCode, { id: promotion.id, name: promotion.name, price: tier.promotionalPrice })
        continue
      }
      promoMap.set(pp.productCode, { id: promotion.id, name: promotion.name, price: pp.promotionalPrice })
    }
  }

  return fullCart.map(item => {
    // Una pesada queda tal cual: ni precio promocional ni recálculo (el importe puede venir de la etiqueta).
    if (isWeightLine(item)) return item
    const originalPrice = item.originalPrice || item.price
    const promo = promoMap.get(item.code)
    if (promo) {
      return {
        ...item,
        originalPrice,
        price: promo.price,
        total: lineTotal(item.quantity, promo.price),
        promotionId: promo.id,
        promotionName: promo.name,
      }
    }
    return {
      ...item,
      originalPrice,
      price: originalPrice,
      total: lineTotal(item.quantity, originalPrice),
      promotionId: undefined,
      promotionName: undefined,
    }
  })
}

/** Cuánto se ahorra en una línea por la promo (0 si no tiene). */
export function lineSavings(item: CartItem): number {
  if (!item.promotionId || !item.originalPrice || isWeightLine(item)) return 0
  return Math.max(0, lineTotal(item.quantity, item.originalPrice) - item.total)
}

/** La vigencia depende de la hora: hay que recalcular con el paso del tiempo. */
export function hasTimeRules(promotions: Promotion[]): boolean {
  return promotions.some(p => !!(p.startsAt || p.endsAt || p.days?.length || (p.timeFrom && p.timeTo)))
}

function groupTiers(products: PromotionProduct[]): Map<string, PromotionProduct[]> {
  const map = new Map<string, PromotionProduct[]>()
  for (const pp of products) {
    const list = map.get(pp.productCode) ?? []
    list.push(pp)
    map.set(pp.productCode, list)
  }
  return map
}

/** Productos con el mismo `variantGroupTag` forman un lugar (cualquiera lo cumple); sin tag, cada uno es su lugar. */
function buildSlots(products: PromotionProduct[]): PromotionProduct[][] {
  const tagMap = new Map<string, PromotionProduct[]>()
  const individual: PromotionProduct[][] = []
  for (const pp of products) {
    if (pp.variantGroupTag) {
      const group = tagMap.get(pp.variantGroupTag) ?? []
      group.push(pp)
      tagMap.set(pp.variantGroupTag, group)
    } else {
      individual.push([pp])
    }
  }
  return [...individual, ...tagMap.values()]
}
