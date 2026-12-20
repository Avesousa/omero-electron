/**
 * Monto sugerido de un fondo sobre lo vendido en una caja: espejo exacto de `CashFundMath` del backend. Los dos corren
 * los mismos casos (`__fixtures__/fund-suggestion-cases.json`, idéntico al del backend): si cambia una regla, cambiarla
 * en los dos. Puro y sin dependencias (renderer y servidor local). Importes con 2 decimales HALF_UP, nunca por debajo de 0.
 *
 * Las filas son las de `ReportAggregationRepository.sessionItemsByCategoryAndGroup`: una por (negocio, categoría, grupo
 * de medio) con cada línea repartida entre los medios de su venta en proporción a lo que pagó cada uno. Cobrado en
 * efectivo = filas `CASH` (neto de vuelto); cobrado en Mercado Pago = filas `TRANSFER`; el crédito y los demás medios no
 * cuentan como cobrados. `total`/`cost` son lo que cuentan los reportes (descontado lo fiado y no cobrado);
 * `grossTotal`/`grossCost` son la línea sin ese ajuste y es lo que cuenta como cobrado.
 */
import { fromCents, toCents } from './cashMath'
import type { FundBase, FundCollectedBasis, FundScope, PaymentGroup } from './types'

/** Lo que importa de un fondo para sugerir (un `CashFund` de `GET /api/cash-funds` lo cumple). */
export interface FundRule {
  scope: FundScope
  businessId: string | null
  categoryId: string | null
  base: FundBase
  /** 100 = 100 %. */
  percent: number | null
  fixedAmount: number | null
  collectedBasis: FundCollectedBasis | null
  reserveMp: boolean
}

/** Venta de la caja de un (negocio, categoría, grupo de medio). */
export interface FundRow {
  businessId: string | null
  categoryId: string | null
  group: PaymentGroup
  total: number
  cost: number
  grossTotal: number
  grossCost: number
}

export interface FundSuggestionResult {
  cashSuggested: number
  mpSuggested: number
}

/** Un fondo acotado cuyo negocio o categoría se borró no tiene destino: no sugiere nada. */
function targetMissing(fund: FundRule): boolean {
  if (fund.scope === 'BUSINESS') return fund.businessId === null
  if (fund.scope === 'CATEGORY') return fund.categoryId === null
  return false
}

function inScope(fund: FundRule, row: FundRow): boolean {
  if (fund.scope === 'BUSINESS') return fund.businessId === row.businessId
  if (fund.scope === 'CATEGORY') return fund.categoryId === row.categoryId
  return true
}

/** La base aplicada a una venta y su costo (sin redondear: se redondea el resultado). */
function baseValue(fund: FundRule, sale: number, cost: number): number {
  if (fund.base === 'SALE_TOTAL') return sale
  if (fund.base === 'COST') return cost
  if (fund.base === 'PERCENT_OF_SALE') return (sale * (fund.percent ?? 0)) / 100
  return 0
}

/** Redondea a 2 decimales HALF_UP y no baja de 0. */
const money = (value: number): number => fromCents(Math.max(toCents(value), 0))

/** Suma simple; el ruido de coma flotante lo descarta `toCents` (`toFixed(6)`) al redondear el resultado. */
const sum = (values: number[]): number => values.reduce((total, v) => total + v, 0)

export function suggestForFund(fund: FundRule, rows: readonly FundRow[], alreadySetAsideToday = 0): FundSuggestionResult {
  const none: FundSuggestionResult = { cashSuggested: 0, mpSuggested: 0 }
  if (targetMissing(fund)) return none

  const scoped = rows.filter(r => inScope(fund, r))
  const total = sum(scoped.map(r => r.total))
  const cost = sum(scoped.map(r => r.cost))
  const cash = scoped.filter(r => r.group === 'CASH')
  const mp = scoped.filter(r => r.group === 'TRANSFER')
  const cashSale = sum(cash.map(r => r.grossTotal))
  const cashCost = sum(cash.map(r => r.grossCost))
  const mpSale = sum(mp.map(r => r.grossTotal))
  const mpCost = sum(mp.map(r => r.grossCost))

  if (fund.base === 'FREE') return none
  if (fund.base === 'FIXED_AMOUNT') {
    // El monto fijo siempre se aparta en efectivo: lo que falta del fijo del día contable.
    return { cashSuggested: fromCents(Math.max(toCents(fund.fixedAmount) - toCents(alreadySetAsideToday), 0)), mpSuggested: 0 }
  }
  switch (fund.collectedBasis ?? 'ALL') {
    case 'ALL':
      return { cashSuggested: money(baseValue(fund, total, cost)), mpSuggested: 0 }
    case 'CASH_ONLY':
      return { cashSuggested: money(baseValue(fund, cashSale, cashCost)), mpSuggested: 0 }
    case 'BY_METHOD':
      return {
        cashSuggested: money(baseValue(fund, cashSale, cashCost)),
        mpSuggested: fund.reserveMp ? money(baseValue(fund, mpSale, mpCost)) : 0,
      }
  }
}
