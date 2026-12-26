import { describe, expect, it } from 'vitest'
import cases from './__fixtures__/cash-cases.json'
import {
  cashDifference, closingTotals, computeCash, expectedCash, fromCents, needsReview, remainingCash, sumAmounts, toCents,
  type CashInput, type CashResult,
} from './cashMath'

const fixtures = cases.cases as unknown as { name: string; input: CashInput; expected: CashResult }[]

describe('cashMath: casos compartidos con el backend (cash-cases.json)', () => {
  it('el archivo de casos no está vacío', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(16)
  })

  it.each(fixtures)('$name', ({ input, expected }) => {
    expect(computeCash(input)).toEqual(expected)
  })

  it.each(fixtures)('la identidad contable cierra: $name', ({ input, expected }) => {
    const r = computeCash(input)
    const right = sumAmounts(
      input.salesTransfer, input.salesCredit, input.salesOther,
      r.expensesCash, r.purchasesCash, input.withdrawalsTotal, r.remaining,
    )
    expect(right).toBe(expected.identityTotal)
  })
})

describe('redondeo a centavos (HALF_UP)', () => {
  it.each([
    [1.005, 101],
    [-1.005, -101],
    [2.675, 268],
    [0.004, 0],
    [-0.004, 0],
    [1234567.89, 123456789],
  ])('%s → %s centavos', (value, cents) => {
    expect(toCents(value)).toBe(cents)
  })

  it('null, undefined y valores no finitos valen 0', () => {
    expect([toCents(null), toCents(undefined), toCents(Number.NaN), toCents(Number.POSITIVE_INFINITY)]).toEqual([0, 0, 0, 0])
    expect(Object.is(toCents(-0.001), 0)).toBe(true)
  })

  it('no arrastra el error de coma flotante', () => {
    expect(fromCents(30)).toBe(0.3)
    expect(sumAmounts(0.1, 0.2)).toBe(0.3)
    expect(cashDifference(0.3, sumAmounts(0.1, 0.2))).toBe(0)
  })
})

describe('piezas sueltas', () => {
  it('esperado y restante', () => {
    expect(expectedCash({ opening: 10000, salesCash: 50000, creditCollectionsCash: 2000, duringExpensesCash: 4000, duringPurchasesCash: 1000 })).toBe(57000)
    expect(remainingCash({ countedCash: 100, closingExpensesCash: 50, closingPurchasesCash: 40, withdrawalsTotal: 30 })).toBe(-20)
  })

  it('needsReview es estricto y respeta el signo', () => {
    expect(needsReview(-100, true, 100, null).trigger).toBeNull()
    expect(needsReview(-100.01, true, 100, null)).toEqual({ trigger: 'SHORTAGE', thresholdApplied: 100 })
    expect(needsReview(0.01, true, null, 0)).toEqual({ trigger: 'SURPLUS', thresholdApplied: 0 })
    expect(needsReview(0, true, 0, 0).trigger).toBeNull()
    expect(needsReview(500, true, 0, null).trigger).toBeNull()
  })

  it('totales del cierre: un gasto sin medio o en efectivo sale del cajón; otro medio no', () => {
    expect(closingTotals([
      { type: 'EXPENSE', amount: 10.1 },
      { type: 'EXPENSE', amount: 5, paymentMethodId: null },
      { type: 'EXPENSE', amount: 3, paymentMethodId: 'efectivo' },
      { type: 'EXPENSE', amount: 99, paymentMethodId: 'mp' },
      { type: 'PURCHASE', amount: 20.2 },
      { type: 'WITHDRAWAL', amount: 7 },
    ], id => id === 'efectivo')).toEqual({ closingExpensesCash: 18.1, closingPurchasesCash: 20.2, withdrawalsTotal: 7 })
  })
})
