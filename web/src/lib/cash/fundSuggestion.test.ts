import { describe, expect, it } from 'vitest'
import fixture from './__fixtures__/fund-suggestion-cases.json'
import { suggestForFund, type FundRow, type FundRule } from './fundSuggestion'

interface Case {
  name: string
  fund: FundRule
  sessionItems: FundRow[]
  alreadySetAsideToday: number
  expected: { cashSuggested: number; mpSuggested: number }
}

const cases = fixture.cases as unknown as Case[]

describe('fundSuggestion: casos compartidos con el backend (fund-suggestion-cases.json)', () => {
  it('el archivo de casos no está vacío y es la versión que se espera', () => {
    expect(fixture.version).toBe(1)
    expect(cases.length).toBeGreaterThanOrEqual(30)
  })

  it.each(cases)('$name', ({ fund, sessionItems, alreadySetAsideToday, expected }) => {
    expect(suggestForFund(fund, sessionItems, alreadySetAsideToday)).toEqual(expected)
  })
})

describe('fundSuggestion: bordes que el fixture no recorre', () => {
  const global: FundRule = {
    scope: 'GLOBAL', businessId: null, categoryId: null, base: 'SALE_TOTAL', percent: null, fixedAmount: null,
    collectedBasis: 'ALL', reserveMp: false,
  }
  const row = (group: FundRow['group'], total: number): FundRow => ({
    businessId: 'b1', categoryId: 'c1', group, total, cost: total / 2, grossTotal: total, grossCost: total / 2,
  })

  it('sin collectedBasis (fondo viejo) se comporta como ALL', () => {
    expect(suggestForFund({ ...global, collectedBasis: null }, [row('CASH', 100), row('TRANSFER', 50)]).cashSuggested).toBe(150)
  })

  it('un porcentaje decimal no arrastra ruido de coma flotante', () => {
    const fund: FundRule = { ...global, base: 'PERCENT_OF_SALE', percent: 12.5 }
    expect(suggestForFund(fund, [row('CASH', 100.05)]).cashSuggested).toBe(12.51)
  })

  it('nunca sugiere un importe negativo', () => {
    expect(suggestForFund(global, [row('CASH', -10)]).cashSuggested).toBe(0)
  })
})
