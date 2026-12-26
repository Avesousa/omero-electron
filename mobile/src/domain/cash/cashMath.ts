/**
 * Copia de la caja de escritorio (`omero-electron/web`, rama `feature/caja-apertura-cierre`): mantener sincronizados.
 *
 * Cálculo del arqueo de caja: espejo exacto del contrato §3 y de `CashMath` del backend; ambos corren los mismos casos
 * (`__fixtures__/cash-cases.json`). Se opera en **centavos enteros** (HALF_UP a 2 decimales): en coma flotante
 * `0.1 + 0.2 - 0.3` no da cero y aparecería un sobrante inventado.
 *
 * Puro y sin dependencias: lo usan el POS (renderer) y el servidor local del escritorio (restante del cierre).
 */
import type { ReviewTrigger } from './types'

type Amount = number | null | undefined

/** Importe → centavos enteros, redondeando HALF_UP (alejándose de cero, igual que `BigDecimal`). null = 0. */
export function toCents(value: Amount): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0
  // `toFixed(6)` descarta el ruido binario (1.005 * 100 = 100.49999999999999) antes de redondear.
  const cents = Math.round(Number((Math.abs(value) * 100).toFixed(6)))
  return value < 0 && cents !== 0 ? -cents : cents
}

export function fromCents(cents: number): number {
  return cents / 100
}

/** Suma de importes sin errores de coma flotante. */
export function sumAmounts(...values: Amount[]): number {
  return fromCents(values.reduce<number>((total, v) => total + toCents(v), 0))
}

export interface ExpectedInput {
  /** Fondo inicial; null ("a definir") se trata como 0. */
  opening: number | null
  salesCash: number
  creditCollectionsCash: number
  duringExpensesCash: number
  duringPurchasesCash: number
}

/** expected = opening + salesCash + creditCollectionsCash − duringExpensesCash − duringPurchasesCash */
export function expectedCash(i: ExpectedInput): number {
  return fromCents(
    toCents(i.opening) + toCents(i.salesCash) + toCents(i.creditCollectionsCash)
    - toCents(i.duringExpensesCash) - toCents(i.duringPurchasesCash),
  )
}

/** difference = counted − expected (+ sobrante / − faltante) */
export function cashDifference(counted: number, expected: number): number {
  return fromCents(toCents(counted) - toCents(expected))
}

export interface RemainingInput {
  countedCash: number
  closingExpensesCash: number
  closingPurchasesCash: number
  withdrawalsTotal: number
}

/** remaining = counted − closingExpensesCash − closingPurchasesCash − withdrawalsTotal (puede dar negativo). */
export function remainingCash(i: RemainingInput): number {
  return fromCents(
    toCents(i.countedCash) - toCents(i.closingExpensesCash) - toCents(i.closingPurchasesCash) - toCents(i.withdrawalsTotal),
  )
}

export interface ReviewResult {
  trigger: ReviewTrigger | null
  /** Umbral que se superó (para mostrarlo); null si no corresponde revisión. */
  thresholdApplied: number | null
}

/**
 * ¿El cierre pide revisión? Solo con el control activo y el umbral de ese signo definido; la comparación es estricta
 * (`>`), así que un umbral 0 significa "cualquier diferencia".
 */
export function needsReview(
  difference: number,
  enabled: boolean,
  shortageThreshold: number | null,
  surplusThreshold: number | null,
): ReviewResult {
  const none: ReviewResult = { trigger: null, thresholdApplied: null }
  if (!enabled) return none
  const cents = toCents(difference)
  if (cents < 0 && shortageThreshold !== null && -cents > toCents(shortageThreshold)) {
    return { trigger: 'SHORTAGE', thresholdApplied: shortageThreshold }
  }
  if (cents > 0 && surplusThreshold !== null && cents > toCents(surplusThreshold)) {
    return { trigger: 'SURPLUS', thresholdApplied: surplusThreshold }
  }
  return none
}

export interface CashInput extends ExpectedInput, RemainingInput {
  salesTransfer: number
  salesCredit: number
  salesOther: number
  differenceCheckEnabled: boolean
  shortageThreshold: number | null
  surplusThreshold: number | null
}

export interface CashResult {
  expectedCash: number
  difference: number
  remaining: number
  salesTotal: number
  /** Del asiento: gastos en efectivo durante la caja + al cierre. */
  expensesCash: number
  /** Del asiento: compras con caja durante la caja + al cierre. */
  purchasesCash: number
  /** Lado izquierdo de la identidad: opening + salesTotal + creditCollectionsCash + difference. */
  identityTotal: number
  remainingNegative: boolean
  reviewTrigger: ReviewTrigger | null
  thresholdApplied: number | null
}

export function computeCash(i: CashInput): CashResult {
  const expected = expectedCash(i)
  const difference = cashDifference(i.countedCash, expected)
  const remaining = remainingCash(i)
  const salesTotal = sumAmounts(i.salesCash, i.salesTransfer, i.salesCredit, i.salesOther)
  const review = needsReview(difference, i.differenceCheckEnabled, i.shortageThreshold, i.surplusThreshold)
  return {
    expectedCash: expected,
    difference,
    remaining,
    salesTotal,
    expensesCash: sumAmounts(i.duringExpensesCash, i.closingExpensesCash),
    purchasesCash: sumAmounts(i.duringPurchasesCash, i.closingPurchasesCash),
    identityTotal: sumAmounts(i.opening, salesTotal, i.creditCollectionsCash, difference),
    remainingNegative: toCents(remaining) < 0,
    reviewTrigger: review.trigger,
    thresholdApplied: review.thresholdApplied,
  }
}

export interface ClosingTotals {
  closingExpensesCash: number
  closingPurchasesCash: number
  withdrawalsTotal: number
}

/**
 * Totales en efectivo de los movimientos cargados en el cierre. Compras y retiros son siempre efectivo; un gasto lo es
 * si no tiene medio de pago o si `isCashMethod` dice que su medio es efectivo.
 */
export function closingTotals(
  movements: readonly { type: 'EXPENSE' | 'PURCHASE' | 'WITHDRAWAL'; amount: number; paymentMethodId?: string | null }[],
  isCashMethod: (paymentMethodId: string) => boolean,
): ClosingTotals {
  let expenses = 0
  let purchases = 0
  let withdrawals = 0
  for (const m of movements) {
    if (m.type === 'PURCHASE') purchases += toCents(m.amount)
    else if (m.type === 'WITHDRAWAL') withdrawals += toCents(m.amount)
    else if (!m.paymentMethodId || isCashMethod(m.paymentMethodId)) expenses += toCents(m.amount)
  }
  return {
    closingExpensesCash: fromCents(expenses),
    closingPurchasesCash: fromCents(purchases),
    withdrawalsTotal: fromCents(withdrawals),
  }
}
