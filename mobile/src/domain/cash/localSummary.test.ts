import { describe, expect, it } from 'vitest'
import { localNotice, mergeLocalSummary, queuedMovements, summaryCatalog } from './localSummary'
import type { CashSession, CashSummary } from './types'

const session = { id: 'S1', status: 'OPEN', openingAmount: 1000, cutAt: null } as CashSession
const methods = [
  { id: 'cash', name: 'Efectivo', kind: 'CASH' as const, color: 'green' },
  { id: 'mp', name: 'Mercado Pago', kind: 'MERCADOPAGO' as const, color: 'sky' },
]
const rules = [{
  id: 'r', name: 'Cigarrillos', scope: 'CATEGORY' as const, businessId: null, categoryId: 'cig', targetName: 'x',
  base: 'COST' as const, percent: null, showInSummary: true, active: true, sortOrder: 1,
}]
const catalog = summaryCatalog(methods, [{ code: '7790', costPrice: 80, category: { id: 'cig', businessId: 'b1' } }], rules)

const items = [
  { type: 'SALE', clientId: 'a', createdAt: 'x', sale: { cashSessionId: 's1', items: [{ productId: '7790', quantity: 2, total: 300 }], payments: [{ paymentMethodId: 'cash', amount: 500 }], cashAmount: 500, change: 200 } },
  { type: 'SALE', clientId: 'b', createdAt: 'x', sale: { cashSessionId: 'otra', items: [{ total: 999 }], cashAmount: 999 } },
  { type: 'EXPENSE', clientId: 'c', createdAt: 'x', expense: { cashSessionId: 'S1', description: 'Hielo', amount: 50 } },
  { type: 'CASH_SESSION_OPEN', clientId: 'S1', createdAt: 'x', cashSessionOpen: {} },
]

describe('resumen local de la caja', () => {
  it('toma solo lo encolado de esa caja (sin distinguir mayúsculas)', () => {
    expect(queuedMovements(items, 'S1').map(m => m.clientId)).toEqual(['a', 'c'])
  })

  it('sin resumen del backend: arma uno desde cero con lo encolado', () => {
    const s = mergeLocalSummary({
      base: null, session, movements: queuedMovements(items, 'S1'), catalog, offline: true, snapshotAt: null, showExpected: true, canSeeAll: false,
    })
    expect(s.salesCount).toBe(1)
    expect(s.salesByGroup.cash).toBe(300) // 500 − 200 de vuelto
    expect(s.expenses.cash).toBe(50)
    // 1000 + 300 − 50
    expect(s.expectedCash).toBe(1250)
    expect(s.setAsides[0]).toMatchObject({ ruleId: 'r', saleTotal: 300, costTotal: 160, suggestedAmount: 160 })
    expect(localNotice(s)).toContain('Sin conexión')
    expect(localNotice(s)).toContain('2 operaciones')
  })

  it('a ciegas no calcula el esperado salvo con CAJAS_VER', () => {
    const base = { ...mergeLocalSummary({ base: null, session, movements: [], catalog, offline: false, snapshotAt: null, showExpected: false, canSeeAll: false }) }
    expect(base.expectedCash).toBeNull()
    const all = mergeLocalSummary({ base: null, session, movements: [], catalog, offline: false, snapshotAt: null, showExpected: false, canSeeAll: true })
    expect(all.expectedCash).toBe(1000)
  })

  it('con el resumen del backend y nada pendiente, respeta sus cifras', () => {
    const server = mergeLocalSummary({ base: null, session, movements: [], catalog, offline: false, snapshotAt: null, showExpected: true, canSeeAll: false })
    const fromServer: CashSummary = { ...server, expectedCash: 4321, local: undefined }
    const s = mergeLocalSummary({ base: fromServer, session, movements: [], catalog, offline: false, snapshotAt: 'x', showExpected: true, canSeeAll: false })
    expect(s.expectedCash).toBe(4321)
    expect(localNotice(s)).toBeNull()
  })
})
