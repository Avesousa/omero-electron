import { describe, expect, it } from 'vitest'
import type { CartItem } from '../types'
import { applyPromotions, detectApplicablePromotions, hasTimeRules, lineSavings, type Promotion, type PromotionProduct } from './apply'

const BA = 'America/Argentina/Buenos_Aires'
const NOW = new Date('2026-11-25T15:00:00Z')

const line = (code: string, quantity: number, price = 1500): CartItem => ({
  id: code, code, name: code, price, quantity, total: price * quantity, saleUnit: 'UNIT',
})
const prod = (productCode: string, promotionalPrice: number, minQuantity = 1, variantGroupTag?: string): PromotionProduct => ({
  productCode, productName: productCode, promotionalPrice, minQuantity, variantGroupTag,
})
const promo = (extra: Partial<Promotion>, products = [prod('A', 1000, 1)]): Promotion => ({
  id: 'p1', name: 'Promo', type: 'VOLUME', status: 'ACTIVE', products, ...extra,
})
const apply = (cart: CartItem[], promos: Promotion[], now = NOW, tz = BA) => applyPromotions(cart, promos, now, tz)

describe('applyPromotions: vigencia', () => {
  it('promo sin campos de vigencia: se aplica', () => {
    const out = apply([line('A', 1)], [promo({})])
    expect(out[0].price).toBe(1000)
    expect(out[0].promotionId).toBe('p1')
    expect(out[0].originalPrice).toBe(1500)
  })

  it('fuera de las fechas: no se detecta ni se aplica', () => {
    const p = promo({ startsAt: '2026-12-01T03:00:00Z' })
    expect(detectApplicablePromotions([line('A', 1)], [p], NOW, BA)).toHaveLength(0)
    expect(apply([line('A', 1)], [p])[0].price).toBe(1500)
  })

  it('el horario se evalúa en la zona del negocio', () => {
    const now = new Date('2026-11-26T01:30:00Z') // 22:30 miércoles en BA, 01:30 jueves en UTC
    const p = promo({ days: [3], timeFrom: '22:00', timeTo: '23:00' })
    expect(apply([line('A', 1)], [p], now, BA)[0].price).toBe(1000)
    expect(apply([line('A', 1)], [p], now, 'UTC')[0].price).toBe(1500)
  })

  it('borde de horario: 23:00 justas ya no aplica; 22:59 sí', () => {
    const p = promo({ timeFrom: '18:00', timeTo: '23:00' })
    expect(apply([line('A', 1)], [p], new Date('2026-11-26T01:59:00Z'))[0].price).toBe(1000)
    expect(apply([line('A', 1)], [p], new Date('2026-11-26T02:00:00Z'))[0].price).toBe(1500)
  })

  it('pausada no aplica; no confía en el campo schedule del backend', () => {
    expect(apply([line('A', 1)], [promo({ status: 'PAUSED' })])[0].price).toBe(1500)
    expect(apply([line('A', 1)], [{ ...promo({}), schedule: 'EXPIRED' } as Promotion])[0].price).toBe(1000)
  })
})

describe('applyPromotions: escalones VOLUME', () => {
  const tiers = [prod('A', 1200, 3), prod('A', 1000, 6)]
  it.each([
    [2, 1500, undefined], [3, 1200, 'p1'], [5, 1200, 'p1'], [6, 1000, 'p1'], [20, 1000, 'p1'],
  ])('cantidad %i -> precio %i', (qty, expected, promoId) => {
    const out = apply([line('A', qty)], [promo({}, tiers)])[0]
    expect(out.price).toBe(expected)
    expect(out.total).toBe(expected * qty)
    expect(out.promotionId).toBe(promoId)
  })

  it('las filas en cualquier orden dan lo mismo', () => {
    const p = promo({}, [...tiers].reverse())
    expect(apply([line('A', 5)], [p])[0].price).toBe(1200)
    expect(apply([line('A', 7)], [p])[0].price).toBe(1000)
  })
})

describe('applyPromotions: asociación', () => {
  const combo = promo({ type: 'ASSOCIATION', name: 'Combo' }, [prod('A', 1000), prod('B', 500)])

  it('aplica solo si están todos los productos', () => {
    expect(apply([line('A', 1)], [combo])[0].price).toBe(1500)
    const out = apply([line('A', 1), line('B', 1, 800)], [combo])
    expect(out.map(i => i.price)).toEqual([1000, 500])
    expect(out[1].promotionName).toBe('Combo')
  })

  it('variantes con el mismo tag ocupan un solo lugar', () => {
    const p = promo({ type: 'ASSOCIATION' }, [prod('A', 1000), prod('B1', 500, 1, 'sabor'), prod('B2', 500, 1, 'sabor')])
    expect(apply([line('A', 1), line('B2', 1, 800)], [p])[0].price).toBe(1000)
    expect(apply([line('A', 1)], [p])[0].price).toBe(1500)
  })

  it('VOLUME_ASSOCIATION suma unidades de todos los productos', () => {
    const p = promo({ type: 'VOLUME_ASSOCIATION', minTotalQuantity: 3 }, [prod('A', 1000), prod('B', 1000)])
    expect(apply([line('A', 1), line('B', 1)], [p])[0].price).toBe(1500)
    expect(apply([line('A', 2), line('B', 1)], [p]).map(i => i.price)).toEqual([1000, 1000])
  })

  it('si un producto está en dos promos, gana la primera', () => {
    const p2 = promo({ id: 'p2' }, [prod('A', 900)])
    expect(apply([line('A', 1)], [promo({}), p2])[0].promotionId).toBe('p1')
  })
})

describe('applyPromotions: pesadas y vuelta atrás', () => {
  it('las pesadas no cuentan ni cambian', () => {
    const kg: CartItem = { ...line('A', 0.5, 2000), saleUnit: 'KG', total: 777, fixedTotal: true }
    const out = apply([kg], [promo({})])
    expect(out[0]).toBe(kg)
  })

  it('al dejar de aplicar vuelve al precio original', () => {
    const p = promo({}, [prod('A', 1000, 3)])
    const withPromo = apply([line('A', 3)], [p])
    const back = apply([{ ...withPromo[0], quantity: 2 }], [p])[0]
    expect(back.price).toBe(1500)
    expect(back.total).toBe(3000)
    expect(back.promotionId).toBeUndefined()
  })
})

describe('lineSavings / hasTimeRules', () => {
  it('ahorro de la línea', () => {
    const out = apply([line('A', 3)], [promo({})])[0]
    expect(lineSavings(out)).toBe(1500)
    expect(lineSavings(line('A', 3))).toBe(0)
  })
  it('detecta reglas de horario', () => {
    expect(hasTimeRules([promo({})])).toBe(false)
    expect(hasTimeRules([promo({ days: [1] })])).toBe(true)
  })
})
