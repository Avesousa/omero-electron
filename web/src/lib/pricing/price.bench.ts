import { bench, describe } from 'vitest'
import { price, type PricingInput } from './index'

const input: PricingInput = {
  cart: Array.from({ length: 100 }, (_, index) => {
    const unitPrice = 350 + index * 13
    const quantity = 2 + (index % 7)
    return {
      id: String(index),
      code: String(index + 100),
      name: `Producto ${index}`,
      categoryId: 'almacen',
      price: unitPrice,
      quantity,
      total: unitPrice * quantity,
    }
  }),
  promotions: Array.from({ length: 50 }, (_, index) => ({
    id: String(index),
    name: `Promo ${index}`,
    type: index % 2 === 0 ? 'VOLUME' : 'VOLUME_ASSOCIATION',
    status: 'ACTIVE',
    applyMode: 'FULL_SETS',
    minTotalQuantity: 3,
    products: [
      { productCode: String(100 + index), minQuantity: 3, promotionalPrice: 250 },
      { productCode: String(150 + index), minQuantity: 3, promotionalPrice: 300 },
    ],
  })),
  discounts: [
    {
      id: 'almacen-5',
      name: '5 % Almacén',
      status: 'ACTIVE',
      sortOrder: 0,
      percent: 5,
      effectiveCategoryIds: ['almacen'],
      combinableWithPromotions: true,
      combinableWithDiscounts: false,
      appliesToCredit: true,
    },
  ],
  selectedDiscountIds: ['almacen-5'],
  now: new Date('2026-12-07T18:00:00Z'),
  timeZone: 'America/Argentina/Buenos_Aires',
}

describe('Motor de precios', () => {
  bench('100 líneas, 50 promos y un descuento', () => {
    price(input)
  })
})
