import { describe, expect, it } from 'vitest'
import { applyMovements, emptySummary, expectedFromSummary, salePayments, suggestedFor, type LocalMovement, type SummaryCatalog, type SummaryMethod } from './summary'
import type { CashSession, CashSummary, SetAsideRule } from './types'

const METHODS: SummaryMethod[] = [
  { id: 'cash', name: 'Efectivo', kind: 'CASH', color: 'green' },
  { id: 'mp', name: 'Mercado Pago', kind: 'MERCADOPAGO', color: 'sky' },
  { id: 'cred', name: 'Crédito', kind: 'CREDIT', color: 'violet' },
  { id: 'card', name: 'Débito', kind: 'CUSTOM', color: 'blue' },
]
const rule = (id: string, extra: Partial<SetAsideRule>): SetAsideRule => ({
  id, name: id, scope: 'BUSINESS', businessId: 'kiosco', categoryId: null, targetName: 'x', base: 'SALE_TOTAL', percent: null,
  showInSummary: true, active: true, sortOrder: 1, ...extra,
})
const catalog: SummaryCatalog = {
  methods: METHODS,
  rules: [
    rule('total', {}),
    rule('costo', { scope: 'CATEGORY', businessId: null, categoryId: 'cig', base: 'COST' }),
    rule('pct', { scope: 'CATEGORY', categoryId: 'cig', base: 'PERCENT_OF_SALE', percent: 33.33 }),
    rule('inactiva', { active: false }),
  ],
  product: code => (code === '001' ? { categoryId: 'cig', businessId: 'kiosco', costPrice: 60 }
    : code === '000' ? { categoryId: 'sistema', businessId: 'kiosco', costPrice: 0 } : null),
}
const session = { id: 's', status: 'OPEN', openingAmount: 1000 } as CashSession
const move = (type: LocalMovement['type'], payload: Record<string, unknown>): LocalMovement => ({ type, payload, clientId: 'c1', createdAt: '2026-01-01T00:00:00Z' })
const sale = (extra: Record<string, unknown>) => move('SALE', { items: [], cashAmount: 0, mpAmount: 0, change: 0, ...extra })
const pay = (paymentMethodId: string, amount: number) => ({ paymentMethodId, amount })
const amounts = (p: Record<string, unknown>, methods = METHODS) => salePayments(p, methods).map(x => [x.kind, x.cents / 100])

describe('pagos de una venta encolada (mismo criterio que el backend)', () => {
  it('el vuelto sale del efectivo', () => {
    expect(amounts({ payments: [pay('mp', 300), pay('cash', 1000)], cashAmount: 1000, mpAmount: 300, change: 200 })).toEqual([['MERCADOPAGO', 300], ['CASH', 800]])
  })
  it('lo que el efectivo no cubre sale de otros medios, nunca del crédito', () => {
    expect(amounts({ payments: [pay('cred', 100), pay('cash', 50), pay('card', 500)], cashAmount: 50, change: 80 })).toEqual([['CREDIT', 100], ['CUSTOM', 470]])
  })
  it('formato viejo: efectivo y MP', () => {
    expect(amounts({ cashAmount: 500, mpAmount: 100, change: 50 })).toEqual([['CASH', 450], ['MERCADOPAGO', 100]])
    expect(salePayments({ cashAmount: 10 }, METHODS)[0].methodId).toBe('cash')
    expect(salePayments({ cashAmount: 10 }, [])[0].methodId).toBeNull()
  })
  it('sin catálogo se deduce de los totales efectivo / MP; el resto es crédito con cliente y otro sin él', () => {
    const payments = [pay('a', 100), pay('b', 200), pay('c', 30)]
    expect(amounts({ payments, cashAmount: 100, mpAmount: 200 }, [])).toEqual([['CASH', 100], ['MERCADOPAGO', 200], ['CUSTOM', 30]])
    expect(amounts({ payments, cashAmount: 100, mpAmount: 200, customerId: 'x' }, [])[2]).toEqual(['CREDIT', 30])
  })
  it('líneas repetidas del mismo medio se suman', () => {
    expect(amounts({ payments: [pay('cash', 10), pay('cash', 5)], cashAmount: 15 })).toEqual([['CASH', 15]])
  })
})

describe('applyMovements', () => {
  const base = () => emptySummary(session, true)
  const item = (productId: string, total: number, extra: Record<string, unknown> = {}) => ({ productId, total, quantity: 2, ...extra })

  it('suma ventas, gastos y cobros por grupo y medio; no modifica el original', () => {
    const original = base()
    const s = applyMovements(original, [
      sale({ items: [item('001', 800)], payments: [pay('cash', 1000)], cashAmount: 1000, change: 200 }),
      sale({ items: [item('999', 300.1)], payments: [pay('mp', 300.1)], mpAmount: 300.1 }),
      sale({ items: [item('999', 0.2)], payments: [pay('card', 0.2)] }),
      sale({ items: [item('999', 50)], payments: [pay('cred', 50)], customerId: 'c' }),
      move('EXPENSE', { amount: 100, description: 'Hielo' }),
      move('EXPENSE', { amount: 40, description: 'Flete', paymentMethodId: 'mp' }),
      move('EXPENSE', { amount: 7, paymentMethodId: 'desconocido' }),
      move('EXPENSE', { amount: 3, paymentMethodId: 'cash' }),
      move('CREDIT_COLLECTION', { payments: [pay('cash', 20), pay('mp', 30), pay('raro', 1)] }),
    ], catalog)
    expect(original.salesCount).toBe(0)
    expect(s.salesCount).toBe(4)
    expect(s.salesTotal).toBe(1150.3)
    expect(s.salesByGroup).toEqual({ cash: 800, transfer: 300.1, credit: 50, other: 0.2 })
    expect(s.salesByMethod.map(m => [m.name, m.amount])).toEqual([['Efectivo', 800], ['Mercado Pago', 300.1], ['Débito', 0.2], ['Crédito', 50]])
    expect(s.expenses).toMatchObject({ cash: 103, transfer: 40, credit: 0, other: 7 })
    expect(s.expenses.items.map(i => i.description)).toEqual(['Hielo', 'Flete', 'Gasto', 'Gasto'])
    expect(s.priorCashOut).toBe(103)
    expect(s.creditCollections).toMatchObject({ cash: 20, total: 51 })
    expect(expectedFromSummary(s)).toBe(1717) // 1000 + 800 + 20 − 103
  })

  it('se suma sobre lo que ya informó el backend', () => {
    const server: CashSummary = {
      ...base(), salesCount: 2, salesTotal: 100, salesByGroup: { cash: 100, transfer: 0, credit: 0, other: 0 }, purchasesCash: 25,
      salesByMethod: [{ paymentMethodId: 'CASH', name: 'Efectivo', group: 'CASH', color: null, amount: 100 }],
      setAsides: [{ ruleId: 'total', name: 'total', scope: 'BUSINESS', base: 'SALE_TOTAL', percent: null, showInSummary: true, saleTotal: 10, costTotal: 5, suggestedAmount: 10 }],
    }
    const s = applyMovements(server, [sale({ items: [item('001', 90)], payments: [pay('cash', 90)], cashAmount: 90 })], catalog)
    expect(s.salesByMethod).toHaveLength(1)
    expect(s.salesByMethod[0].amount).toBe(190)
    expect(s.setAsides.find(x => x.ruleId === 'total')).toMatchObject({ saleTotal: 100, suggestedAmount: 100 })
    expect(expectedFromSummary(s)).toBe(1165) // 1000 + 190 − 25 de compras
  })

  it('apartados: venta total, costo (por la unidad del stock) y porcentaje; las inactivas no aparecen', () => {
    const s = applyMovements(base(), [
      sale({ items: [item('001', 100), item('001', 50, { quantity: 0.5, stockQuantity: 0.25 }), item('000', 10), item('999', 999)] }),
    ], catalog)
    expect(s.setAsides.map(x => [x.ruleId, x.saleTotal, x.costTotal, x.suggestedAmount])).toEqual([
      ['total', 160, 145, 160], // 000: su costo es lo cobrado
      ['costo', 150, 135, 135],
      ['pct', 150, 135, 50],
    ])
  })

  it('sin reglas conocidas no se tocan los sugeridos', () => {
    const s = applyMovements(base(), [sale({ items: [item('001', 100)] })], { ...catalog, rules: null })
    expect(s.setAsides).toEqual([])
  })

  it('datos raros no rompen', () => {
    const s = applyMovements(base(), [move('SALE', { items: 'x', payments: [null] }), move('CREDIT_COLLECTION', {})], catalog)
    expect(s.salesTotal).toBe(0)
  })

  it('con el fondo "a definir" no hay esperado; porcentaje sin valor = 0', () => {
    expect(expectedFromSummary({ ...base(), openingAmount: null })).toBeNull()
    expect(suggestedFor({ base: 'PERCENT_OF_SALE', percent: null, saleTotal: 10, costTotal: 1 })).toBe(0)
  })
})
