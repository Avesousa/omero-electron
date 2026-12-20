import type { CartItem } from '@/app/pos/types'
import type { PromotionSchedule } from '@/lib/promotions/schedule'

export interface PromotionProduct {
  productCode: string
  promotionalPrice: number
  minQuantity: number
  variantGroupTag?: string | null
}
export interface Promotion extends PromotionSchedule {
  id: string
  name: string
  type: 'VOLUME' | 'ASSOCIATION' | 'ASSOCIATION_VOLUME' | 'VOLUME_ASSOCIATION'
  status: 'ACTIVE' | 'PAUSED' | 'FINISHED'
  applyMode?: 'ALL_UNITS' | 'FULL_SETS'
  minTotalQuantity?: number | null
  products: PromotionProduct[]
}
export interface Discount {
  id: string
  name: string
  percent: number
  status: 'ACTIVE' | 'PAUSED'
  sortOrder: number
  effectiveCategoryIds: string[]
  combinableWithPromotions: boolean
  combinableWithDiscounts: boolean
  appliesToCredit: boolean
}
export interface AppliedDiscount {
  discountId: string
  discountName: string
  percent: number
  amount: number
}
export interface Segment extends CartItem {
  listPrice: number
  discounts: AppliedDiscount[]
  promotionUnitPrice?: number
  preDiscountTotal?: number
}
export interface AdjustmentRow {
  kind: 'PROMO' | 'DISCOUNT'
  refId: string
  name: string
  count?: number
  total: number
  reached: boolean
}
export type CartRow = AdjustmentRow | { kind: 'PRODUCT'; item: CartItem }
export interface PricingInput {
  cart: CartItem[]
  promotions: Promotion[]
  discounts?: Discount[]
  selectedDiscountIds?: string[]
  removedPromos?: ReadonlyMap<string, string>
  isCreditSale?: boolean
  now: Date
  timeZone: string
}
export interface PricedCart {
  rows: CartRow[]
  segments: Segment[]
  total: number
  droppedDiscounts: Discount[]
}

