/**
 * Asistente de cierre de caja (R4) para el celular: estado y reglas, sin React. Adaptación táctil de
 * `omero-electron/web/src/app/pos/lib/closingWizard.ts` (rama `feature/caja-apertura-cierre`), que maneja teclas.
 *
 *   Pasos: contado → gastos → compras → retiros → restante → confirmación (→ diferencia, si corresponde)
 *
 * Diferencia con el escritorio: el "resumen del sistema" no es un paso (ya está en la pantalla de Caja) y el cierre
 * arranca por el conteo, a ciegas. El borrador (`draftFromState` / `stateFromDraft`) permite salir y retomar.
 *
 * Cierre a ciegas (`cash_show_expected` apagado): hasta la confirmación no se muestra nada que permita reconstruir el
 * esperado; al llegar a la confirmación el efectivo contado queda bloqueado (también en el borrador).
 */
import { closingTotals, computeCash, fromCents, remainingCash, sumAmounts, toCents, type CashResult } from './cashMath'
import type { CashConfig } from './config'
import { parseCashAmount } from './cashAmount'
import { expectedFromSummary } from './summary'
import type { CashSummary, MovementInput, PaymentGroup, ReviewTrigger, WithdrawalKind } from './types'
import type { PaymentMethodKind } from '../paymentMethods'

export const WIZARD_STEPS = ['count', 'expenses', 'purchases', 'withdrawals', 'remaining', 'confirm'] as const
/** `difference` es la pantalla extra tras la confirmación; no cuenta como paso ni se guarda. */
export type WizardStep = (typeof WIZARD_STEPS)[number] | 'difference'

export const STEP_TITLES: Record<WizardStep, string> = {
  count: 'Efectivo contado',
  expenses: 'Gastos al cierre',
  purchases: 'Compras con plata de la caja',
  withdrawals: 'Retiros',
  remaining: 'Restante',
  confirm: 'Confirmación',
  difference: 'Hay una diferencia',
}

export const HOME_ROW = 'HOME'
export const DEFAULT_EXPENSE_DESCRIPTION = 'Gasto al cierre'
export const DEFAULT_PURCHASE_DESCRIPTION = 'Compra con plata de la caja'
export const MAX_NOTE = 500
export const MAX_DESCRIPTION = 255

export const WIZARD_ERRORS = {
  countRequired: 'Ingresá el efectivo contado (puede ser 0).',
  invalidAmount: 'Revisá el importe: no es válido.',
  amountRequired: 'Escribí el importe.',
  negative: 'El restante no puede quedar negativo: volvé y ajustá los retiros, los gastos o las compras.',
  loading: 'Todavía se está cargando el resumen. Esperá un momento.',
  noSummary: 'No se pudo cargar el resumen. Tocá "Confirmar cierre" otra vez para confirmar igual: el asiento lo calcula el servidor.',
  countLocked: 'El efectivo contado ya no se puede cambiar porque viste la diferencia. Si está mal, lo corrige un administrador.',
} as const

/** Medio con el que se puede pagar un gasto al cierre; `id` null = efectivo. */
export interface ExpenseMethod {
  id: string | null
  name: string
  kind: PaymentMethodKind
}

export const CASH_EXPENSE_METHOD: ExpenseMethod = { id: null, name: 'Efectivo', kind: 'CASH' }

/** Medios para un gasto al cierre: efectivo primero, después los demás activos (sin crédito/fiado). */
export function expenseMethods(methods: readonly { id: string; name: string; kind: PaymentMethodKind; active?: boolean }[]): ExpenseMethod[] {
  const others = methods
    .filter(m => m.active !== false && m.kind !== 'CASH' && m.kind !== 'CREDIT' && !m.id.startsWith('fallback-'))
    .map(m => ({ id: m.id, name: m.name, kind: m.kind }))
  return [CASH_EXPENSE_METHOD, ...others]
}

export interface WizardLine {
  id: string
  amount: number
  description: string
  paymentMethodId: string | null
}

export interface WithdrawalValue {
  /** Id del movimiento (estable). */
  id: string
  input: string
  /** Nombre y sugerido recordados, por si el apartado ya no viene en el resumen. */
  name?: string
  suggested?: number
}

export interface WizardState {
  step: WizardStep
  counted: string
  /** Cierre a ciegas: el conteo ya no se puede cambiar. */
  countLocked: boolean
  expenses: WizardLine[]
  purchases: WizardLine[]
  /** Por clave de fila: `HOME` o el id del apartado. */
  withdrawals: Record<string, WithdrawalValue>
  note: string
  /** Ya se avisó que no hay resumen: otro toque confirma igual. */
  withoutSummary: boolean
}

export interface WithdrawalRow {
  key: string
  kind: WithdrawalKind
  name: string
  suggested: number | null
}

export function initialWizardState(): WizardState {
  return { step: 'count', counted: '', countLocked: false, expenses: [], purchases: [], withdrawals: {}, note: '', withoutSummary: false }
}

/**
 * A ciegas, hasta que se muestra la confirmación (el conteo queda bloqueado) no se muestra nada que permita reconstruir
 * el efectivo esperado: fondo, ventas en efectivo, gastos, compras ni lo sugerido a apartar.
 */
export const isConcealed = (state: WizardState, blind: boolean): boolean =>
  blind && !state.countLocked && state.step !== 'confirm' && state.step !== 'difference'

/** Filas de retiros: «Casa», los apartados activos del negocio y los que ya tengan algo cargado. */
export function withdrawalRows(summary: CashSummary | null, state: WizardState, homeLabel: string): WithdrawalRow[] {
  const rows: WithdrawalRow[] = [{ key: HOME_ROW, kind: 'HOME', name: homeLabel, suggested: null }]
  for (const s of summary?.setAsides ?? []) {
    rows.push({ key: s.ruleId, kind: 'SET_ASIDE', name: s.name, suggested: s.suggestedAmount })
  }
  for (const [key, value] of Object.entries(state.withdrawals)) {
    if (!rows.some(r => r.key === key)) {
      rows.push({ key, kind: 'SET_ASIDE', name: value.name ?? 'Apartado', suggested: value.suggested ?? null })
    }
  }
  return rows
}

/** Movimientos del cierre tal como viajan (solo importes mayores a 0). */
export function movementsOf(state: WizardState, rows: WithdrawalRow[]): MovementInput[] {
  const expenses: MovementInput[] = state.expenses.map(l => ({
    id: l.id, type: 'EXPENSE', amount: l.amount, description: l.description,
    ...(l.paymentMethodId ? { paymentMethodId: l.paymentMethodId } : {}),
  }))
  const purchases: MovementInput[] = state.purchases.map(l => ({ id: l.id, type: 'PURCHASE', amount: l.amount, description: l.description }))
  const withdrawals: MovementInput[] = rows.flatMap(row => {
    const value = state.withdrawals[row.key]
    const amount = value ? parseCashAmount(value.input) : undefined
    if (!value || !amount) return []
    return [{
      id: value.id, type: 'WITHDRAWAL' as const, amount, description: row.name, withdrawalKind: row.kind,
      ...(row.kind === 'SET_ASIDE' ? { setAsideRuleId: row.key } : {}),
      ...(row.suggested !== null ? { suggestedAmount: row.suggested } : {}),
    }]
  })
  return [...expenses, ...purchases, ...withdrawals]
}

/** Borrador del cierre: se guarda en el celular en cada paso y sobrevive a cerrar la app. */
export interface CashClosingDraft {
  sessionId: string
  /** Id del cierre: estable entre reintentos (idempotencia de `POST .../closing` y de la cola). */
  clientId: string
  step?: number
  countedCash?: number | null
  countLocked?: boolean
  movements: MovementInput[]
  cashierNote?: string
  updatedAt: string
}

export function draftFromState(state: WizardState, rows: WithdrawalRow[]) {
  const step = state.step === 'difference' ? 'confirm' : state.step
  return {
    step: WIZARD_STEPS.indexOf(step),
    countedCash: parseCashAmount(state.counted) ?? null,
    countLocked: state.countLocked,
    movements: movementsOf(state, rows),
    cashierNote: state.note || undefined,
  }
}

export function stateFromDraft(draft: Pick<CashClosingDraft, 'step' | 'countedCash' | 'countLocked' | 'movements' | 'cashierNote'> | null): WizardState {
  const state = initialWizardState()
  if (!draft) return state
  const counted = typeof draft.countedCash === 'number' ? String(draft.countedCash) : ''
  for (const m of draft.movements) {
    if (m.type === 'WITHDRAWAL') {
      const key = m.withdrawalKind === 'SET_ASIDE' && m.setAsideRuleId ? m.setAsideRuleId : HOME_ROW
      state.withdrawals[key] = { id: m.id, input: String(m.amount), name: m.description, suggested: m.suggestedAmount }
    } else {
      const line = { id: m.id, amount: m.amount, description: m.description ?? '', paymentMethodId: m.paymentMethodId ?? null }
      ;(m.type === 'EXPENSE' ? state.expenses : state.purchases).push(line)
    }
  }
  let step: WizardStep = WIZARD_STEPS[draft.step ?? 0] ?? 'count'
  // Sin el efectivo contado no se puede seguir más allá de ese paso.
  if (!counted) step = 'count'
  return { ...state, step, counted, countLocked: !!draft.countLocked && !!counted, note: draft.cashierNote ?? '' }
}

/** En un cierre a ciegas, haber llegado a la confirmación bloquea el conteo. */
export function lockSeenCount(state: WizardState, blind: boolean): WizardState {
  const shown = state.step === 'confirm' || state.step === 'difference'
  return blind && shown && !state.countLocked && parseCashAmount(state.counted) !== undefined ? { ...state, countLocked: true } : state
}

export interface ClosingPreview extends CashResult {
  /** null mientras no se escriba. */
  countedCash: number | null
  /** null si no hay resumen o el fondo está "a definir". */
  expected: number | null
  openingAmount: number | null
  salesCash: number
  salesTransfer: number
  salesCredit: number
  salesOther: number
  creditCollectionsCash: number
  /** Gastos de la caja + al cierre, por grupo. */
  expensesByGroup: Record<PaymentGroup, number>
  closingExpensesCash: number
  closingPurchasesCash: number
  withdrawalsTotal: number
  withdrawals: { name: string; amount: number }[]
}

const GROUP: Record<PaymentMethodKind, PaymentGroup> = { CASH: 'CASH', MERCADOPAGO: 'TRANSFER', CREDIT: 'CREDIT', CUSTOM: 'OTHER' }

const cashChecker = (methods: ExpenseMethod[]) => (id: string) => methods.find(m => m.id === id)?.kind === 'CASH'

/** El asiento que resultaría con lo cargado (cálculo del celular; el backend lo rehace al confirmar). */
export function closingPreview(
  summary: CashSummary | null,
  state: WizardState,
  rows: WithdrawalRow[],
  config: Pick<CashConfig, 'differenceCheckEnabled' | 'shortageThreshold' | 'surplusThreshold'>,
  methods: ExpenseMethod[],
): ClosingPreview {
  const movements = movementsOf(state, rows)
  const kindOf = (id: string) => methods.find(m => m.id === id)?.kind
  const totals = closingTotals(movements, cashChecker(methods))
  const counted = parseCashAmount(state.counted) ?? null
  const expected = summary ? expectedFromSummary(summary) : null
  const input = {
    opening: summary?.openingAmount ?? null,
    salesCash: summary?.salesByGroup.cash ?? 0,
    salesTransfer: summary?.salesByGroup.transfer ?? 0,
    salesCredit: summary?.salesByGroup.credit ?? 0,
    salesOther: summary?.salesByGroup.other ?? 0,
    creditCollectionsCash: summary?.creditCollections.cash ?? 0,
    duringExpensesCash: summary?.expenses.cash ?? 0,
    duringPurchasesCash: summary?.purchasesCash ?? 0,
  }
  const result = computeCash({
    ...input,
    ...totals,
    countedCash: counted ?? 0,
    // Sin esperado o sin contado no hay diferencia que revisar.
    differenceCheckEnabled: config.differenceCheckEnabled && expected !== null && counted !== null,
    shortageThreshold: config.shortageThreshold,
    surplusThreshold: config.surplusThreshold,
  })

  const expensesByGroup: Record<PaymentGroup, number> = {
    CASH: summary?.expenses.cash ?? 0, TRANSFER: summary?.expenses.transfer ?? 0,
    CREDIT: summary?.expenses.credit ?? 0, OTHER: summary?.expenses.other ?? 0,
  }
  for (const line of state.expenses) {
    const group = line.paymentMethodId ? GROUP[kindOf(line.paymentMethodId) ?? 'CUSTOM'] : 'CASH'
    expensesByGroup[group] = fromCents(toCents(expensesByGroup[group]) + toCents(line.amount))
  }

  return {
    ...result,
    ...input,
    ...totals,
    openingAmount: input.opening,
    countedCash: counted,
    expected,
    expensesByGroup,
    withdrawals: movements.filter(m => m.type === 'WITHDRAWAL').map(m => ({ name: m.description ?? '', amount: m.amount })),
  }
}

/** Restante con lo cargado (no necesita el resumen). */
export function wizardRemaining(state: WizardState, methods: ExpenseMethod[], rows: WithdrawalRow[]): number {
  return remainingCash({ countedCash: parseCashAmount(state.counted) ?? 0, ...closingTotals(movementsOf(state, rows), cashChecker(methods)) })
}

export const sumLines = (lines: WizardLine[]): number => sumAmounts(...lines.map(l => l.amount))

/* ── Transiciones (botones de la pantalla) ───────────────────────────────── */

export interface WizardContext {
  /** Cierre a ciegas (`cash_show_expected` apagado). */
  blind: boolean
  methods: ExpenseMethod[]
  rows: WithdrawalRow[]
  summaryStatus: 'ready' | 'loading' | 'failed'
  /** Revisión que dispararía el cierre con lo cargado. */
  review: ReviewTrigger | null
}

export interface WizardTransition {
  state: WizardState
  error?: string
  /** Volver desde el primer paso: salir del asistente (el borrador queda). */
  exit?: boolean
  /** Todo validado: confirmar el cierre. */
  submit?: boolean
}

const done = (state: WizardState, blind: boolean, extra: Omit<WizardTransition, 'state'> = {}): WizardTransition =>
  ({ ...extra, state: lockSeenCount(state, blind) })

function goTo(state: WizardState, step: WizardStep): WizardState {
  return { ...state, step, withoutSummary: false }
}

/** Escribir en el conteo (respeta el bloqueo del cierre a ciegas). */
export function setCounted(state: WizardState, input: string): WizardTransition {
  if (state.countLocked) return { state, error: WIZARD_ERRORS.countLocked }
  return { state: { ...state, counted: input } }
}

export function addLine(
  state: WizardState,
  list: 'expenses' | 'purchases',
  entry: { amount: string; description: string; paymentMethodId: string | null },
  newId: () => string,
): WizardTransition {
  const amount = parseCashAmount(entry.amount)
  if (amount === undefined) return { state, error: WIZARD_ERRORS.amountRequired }
  if (!amount) return { state, error: WIZARD_ERRORS.invalidAmount }
  const isExpense = list === 'expenses'
  const line: WizardLine = {
    id: newId(),
    amount,
    description: entry.description.trim().slice(0, MAX_DESCRIPTION) || (isExpense ? DEFAULT_EXPENSE_DESCRIPTION : DEFAULT_PURCHASE_DESCRIPTION),
    paymentMethodId: isExpense ? entry.paymentMethodId : null,
  }
  return { state: { ...state, [list]: [...state[list], line] } }
}

export function removeLine(state: WizardState, list: 'expenses' | 'purchases', id: string): WizardState {
  return { ...state, [list]: state[list].filter(l => l.id !== id) }
}

export function setWithdrawal(state: WizardState, row: WithdrawalRow, input: string, newId: () => string): WizardState {
  const previous = state.withdrawals[row.key]
  const value: WithdrawalValue = {
    id: previous?.id ?? newId(), input, name: row.name, ...(row.suggested !== null ? { suggested: row.suggested } : {}),
  }
  return { ...state, withdrawals: { ...state.withdrawals, [row.key]: value } }
}

/** «Siguiente» (o «Confirmar cierre» en la confirmación). */
export function next(state: WizardState, ctx: WizardContext): WizardTransition {
  const remaining = wizardRemaining(state, ctx.methods, ctx.rows)
  switch (state.step) {
    case 'count': {
      const counted = parseCashAmount(state.counted)
      if (counted === undefined) return { state, error: WIZARD_ERRORS.countRequired }
      if (counted === null) return { state: { ...state, counted: '' }, error: WIZARD_ERRORS.invalidAmount }
      return done(goTo(state, 'expenses'), ctx.blind)
    }
    case 'expenses':
      return done(goTo(state, 'purchases'), ctx.blind)
    case 'purchases':
      return done(goTo(state, 'withdrawals'), ctx.blind)
    case 'withdrawals': {
      const bad = ctx.rows.find(r => parseCashAmount(state.withdrawals[r.key]?.input ?? '') === null)
      if (bad) return { state, error: `${WIZARD_ERRORS.invalidAmount} (${bad.name})` }
      return done(goTo(state, 'remaining'), ctx.blind)
    }
    case 'remaining':
      if (remaining < 0) return { state, error: WIZARD_ERRORS.negative }
      return done(goTo(state, 'confirm'), ctx.blind)
    case 'confirm':
    case 'difference': {
      if (remaining < 0) return { state, error: WIZARD_ERRORS.negative }
      if (parseCashAmount(state.counted) === undefined) return { state: goTo(state, 'count'), error: WIZARD_ERRORS.countRequired }
      if (ctx.summaryStatus === 'loading') return { state, error: WIZARD_ERRORS.loading }
      if (ctx.summaryStatus === 'failed' && !state.withoutSummary) {
        return { state: { ...state, withoutSummary: true }, error: WIZARD_ERRORS.noSummary }
      }
      // Pantalla de diferencia: solo con el control activo y el umbral de ese signo superado.
      if (state.step === 'confirm' && ctx.review) return done({ ...state, step: 'difference' }, ctx.blind)
      return done(state, ctx.blind, { submit: true })
    }
  }
}

/** «Atrás». Desde el conteo sale del asistente (el borrador queda guardado). */
export function back(state: WizardState): WizardTransition {
  if (state.step === 'difference') return { state: goTo(state, 'confirm') }
  const index = WIZARD_STEPS.indexOf(state.step)
  if (index <= 0) return { state, exit: true }
  return { state: goTo(state, WIZARD_STEPS[index - 1]) }
}
