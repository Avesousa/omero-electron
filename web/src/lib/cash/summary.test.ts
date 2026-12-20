import { describe, expect, it } from 'vitest'
import { applyMovements, emptySummary, expectedFromSummary, fundRowsOfSale, salePayments, type LocalMovement, type SummaryCatalog, type SummaryMethod } from './summary'
import type { CashFund, CashSession, CashSummary, FundSuggestion } from './types'

const METHODS: SummaryMethod[] = [
  { id: 'cash', name: 'Efectivo', kind: 'CASH', color: 'green' },
  { id: 'mp', name: 'Mercado Pago', kind: 'MERCADOPAGO', color: 'sky' },
  { id: 'cred', name: 'Crédito', kind: 'CREDIT', color: 'violet' },
  { id: 'card', name: 'Débito', kind: 'CUSTOM', color: 'blue' },
]
const fund = (id: string, extra: Partial<CashFund> = {}): CashFund => ({
  id, name: id, kind: 'SAVINGS', systemKey: null, costNature: null, expenseType: null, scope: 'BUSINESS', businessId: 'kiosco',
  categoryId: null, targetName: 'x', base: 'SALE_TOTAL', percent: null, fixedAmount: null, collectedBasis: 'ALL', reserveMp: false,
  atClosing: true, showInSummary: true, active: true, sortOrder: 1, ...extra,
})
const suggestion = (id: string, cash: number, mp = 0): FundSuggestion => ({
  fundId: id, name: id, kind: 'SAVINGS', systemKey: null, fundNature: null, reserveMp: false, base: 'SALE_TOTAL', collectedBasis: 'ALL',
  cashSuggested: cash, mpSuggested: mp, showInSummary: true,
})
const catalog: SummaryCatalog = {
  methods: METHODS,
  funds: [
    fund('total'),
    fund('costo', { scope: 'CATEGORY', businessId: null, categoryId: 'cig', base: 'COST' }),
    fund('pct', { scope: 'CATEGORY', businessId: null, categoryId: 'cig', base: 'PERCENT_OF_SALE', percent: 33.33 }),
    fund('inactivo', { active: false }),
    fund('en-el-admin', { atClosing: false }),
    fund('fijo', { scope: 'GLOBAL', businessId: null, base: 'FIXED_AMOUNT', fixedAmount: 250 }),
    fund('todo', { scope: 'GLOBAL', businessId: null }),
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
  const base = () => emptySummary(session, true, true)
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
      funds: [suggestion('total', 10)],
    }
    const s = applyMovements(server, [sale({ items: [item('001', 90)], payments: [pay('cash', 90)], cashAmount: 90 })], catalog)
    expect(s.salesByMethod).toHaveLength(1)
    expect(s.salesByMethod[0].amount).toBe(190)
    // El sugerido del backend (10) más lo que aporta la venta pendiente (90); el resto de la caché no se agrega con conexión.
    expect(s.funds.map(f => [f.fundId, f.cashSuggested])).toEqual([['total', 100]])
    expect(expectedFromSummary(s)).toBe(1165) // 1000 + 190 − 25 de compras
  })

  it('fondos: venta total, costo (por la unidad del stock) y porcentaje; lo que no se aparta en el cierre o está inactivo no aparece', () => {
    const s = applyMovements(base(), [
      sale({ items: [item('001', 100), item('001', 50, { quantity: 0.5, stockQuantity: 0.25 }), item('000', 10), item('999', 999)] }),
    ], catalog, true)
    // 000: su costo es lo cobrado; un producto que no se conoce solo cuenta en un fondo global
    expect(s.funds.map(f => [f.fundId, f.cashSuggested])).toEqual([
      ['total', 160], ['costo', 135], ['pct', 50], ['fijo', 250], ['todo', 1159],
    ])
  })

  it('el reparto por medio, el vuelto y el crédito pendiente siguen la misma cuenta que el backend', () => {
    const byMethod = fund('mp', { scope: 'GLOBAL', businessId: null, base: 'PERCENT_OF_SALE', percent: 10, collectedBasis: 'BY_METHOD', reserveMp: true })
    const cashOnly = fund('efectivo', { scope: 'GLOBAL', businessId: null, collectedBasis: 'CASH_ONLY' })
    const cat = { ...catalog, funds: [byMethod, cashOnly, fund('total', { scope: 'GLOBAL', businessId: null })] }
    // 400 pagados 300 en efectivo y 100 por Mercado Pago
    const mixed = applyMovements(base(), [sale({ items: [item('001', 400)], payments: [pay('cash', 300), pay('mp', 100)], cashAmount: 300, mpAmount: 100 })], cat, true)
    expect(mixed.funds.map(f => [f.fundId, f.cashSuggested, f.mpSuggested])).toEqual([['mp', 30, 10], ['efectivo', 300, 0], ['total', 400, 0]])
    // 200 pagados 100 en efectivo y 100 fiados: lo fiado no cuenta ni como vendido ni como cobrado
    const fiado = applyMovements(base(), [sale({ items: [item('001', 200)], payments: [pay('cash', 100), pay('cred', 100)], cashAmount: 100, customerId: 'c' })], cat, true)
    expect(fiado.funds.map(f => [f.fundId, f.cashSuggested, f.mpSuggested])).toEqual([['mp', 10, 0], ['efectivo', 100, 0], ['total', 100, 0]])
    // el vuelto sale del efectivo: se entregaron 150 por una venta de 100 pagada con 150 en efectivo
    const vuelto = applyMovements(base(), [sale({ items: [item('001', 100)], payments: [pay('cash', 150)], cashAmount: 150, change: 50 })], cat, true)
    expect(vuelto.funds.find(f => f.fundId === 'efectivo')!.cashSuggested).toBe(100)
  })

  it('las filas de una venta: una por (negocio, categoría, medio), con lo bruto y lo neto del crédito', () => {
    const rows = fundRowsOfSale({
      items: [item('001', 200), item('999', 100)], payments: [pay('cash', 100), pay('cred', 200)], cashAmount: 100, customerId: 'c',
    }, catalog)
    // 300 de venta: 100 en efectivo y 200 fiados; el fiado se imputa por orden de carga (los 200 de la primera línea)
    const cents = (n: number) => Math.round(n * 100) / 100
    expect(rows.map(r => ({ ...r, total: cents(r.total), cost: cents(r.cost), grossTotal: cents(r.grossTotal), grossCost: cents(r.grossCost) }))).toEqual([
      { businessId: 'kiosco', categoryId: 'cig', group: 'CASH', total: 0, cost: 0, grossTotal: 66.67, grossCost: 40 },
      { businessId: 'kiosco', categoryId: 'cig', group: 'CREDIT', total: 0, cost: 0, grossTotal: 133.33, grossCost: 80 },
      { businessId: null, categoryId: null, group: 'CASH', total: 33.33, cost: 0, grossTotal: 33.33, grossCost: 0 },
      { businessId: null, categoryId: null, group: 'CREDIT', total: 66.67, cost: 0, grossTotal: 66.67, grossCost: 0 },
    ])
    expect(fundRowsOfSale({ items: [] }, catalog)).toEqual([])
  })

  it('sin conexión los fondos del catálogo figuran aunque no haya ventas; el monto fijo no cambia con ellas', () => {
    const empty = applyMovements(base(), [], catalog, true)
    expect(empty.funds.map(f => [f.fundId, f.cashSuggested, f.mpSuggested])).toEqual([
      ['total', 0, 0], ['costo', 0, 0], ['pct', 0, 0], ['fijo', 250, 0], ['todo', 0, 0],
    ])
    expect(empty.funds[3]).toMatchObject({ kind: 'SAVINGS', base: 'FIXED_AMOUNT', showInSummary: true })
    expect(applyMovements(base(), [], catalog).funds).toEqual([]) // con conexión: la lista es la del backend
  })

  it('sin conexión el fondo del catálogo conserva su systemKey (General/Casa)', () => {
    const cat = { ...catalog, funds: [fund('gen', { systemKey: 'GENERAL', scope: 'GLOBAL', businessId: null, base: 'FREE' }), fund('casa', { systemKey: 'HOME' })] }
    expect(applyMovements(base(), [], cat, true).funds.map(f => [f.fundId, f.systemKey])).toEqual([['gen', 'GENERAL'], ['casa', 'HOME']])
  })

  it('con los fondos apagados no hay fondos, vengan de donde vengan', () => {
    const off = { ...base(), fundsEnabled: false, funds: [suggestion('total', 10)] }
    expect(applyMovements(off, [sale({ items: [item('001', 100)] })], catalog, true).funds).toEqual([])
  })

  it('sin fondos conocidos no se tocan los sugeridos del backend', () => {
    const server = { ...base(), funds: [suggestion('total', 10)] }
    const s = applyMovements(server, [sale({ items: [item('001', 100)] })], { ...catalog, funds: null }, true)
    expect(s.funds).toEqual(server.funds)
  })

  it('datos raros no rompen', () => {
    const s = applyMovements(base(), [move('SALE', { items: 'x', payments: [null] }), move('CREDIT_COLLECTION', {})], catalog)
    expect(s.salesTotal).toBe(0)
  })

  it('con el fondo "a definir" no hay esperado', () => {
    expect(expectedFromSummary({ ...base(), openingAmount: null })).toBeNull()
  })
})
