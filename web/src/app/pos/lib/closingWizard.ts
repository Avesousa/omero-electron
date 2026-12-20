/**
 * Asistente de cierre de caja (R4): estado y teclas, sin React. 100 % operable con el teclado numérico.
 *
 *   Pasos: resumen → contado → gastos → compras → retiros → restante → confirmación (→ diferencia, si corresponde)
 *   Enter avanza (o agrega la línea que se está cargando) · Esc borra lo tipeado o vuelve · Tab sale (queda el borrador)
 *   Gastos y compras: dígitos = importe · + agrega · - quita la última · / cambia el medio (gastos) · * descripción
 *   Retiros: una fila por fondo que se aparta en el cierre (efectivo y, si reserva en Mercado Pago, también esa parte)
 *     más el retiro sin dividir (fondo General). Dígitos = importe de la fila · Enter / flecha abajo siguiente ·
 *     - / flecha arriba anterior · + usa el sugerido
 *   Resumen, restante y confirmación: 8 / 2 (o flechas) desplazan
 *
 * El importe de cada paso queda en el borrador (`draftFromState` / `stateFromDraft`): se puede salir y retomar.
 *
 * Cierre a ciegas: al llegar a la confirmación (donde se ven el esperado y la diferencia) el efectivo contado queda
 * bloqueado, también en el borrador. Se pueden ajustar gastos, compras y retiros; el conteo lo corrige un administrador.
 */
import { computeCash, closingTotals, fromCents, remainingCash, sumAmounts, toCents, type CashResult } from '@/lib/cash/cashMath'
import type { CashConfig } from '@/lib/cash/config'
import type { CashClosingDraft } from '@/lib/cash/draftStore'
import { expectedFromSummary } from '@/lib/cash/summary'
import type { CashFund, CashSummary, FundSuggestion, MovementInput, MpReserveInput, PaymentGroup, ReviewTrigger } from '@/lib/cash/types'
import type { PaymentMethodKind } from '@/shared/constants/paymentMethods'
import { parseCashAmount, typeCashAmount } from './cashAmount'

export const WIZARD_STEPS = ['summary', 'count', 'expenses', 'purchases', 'withdrawals', 'remaining', 'confirm'] as const
/** `difference` es la pantalla extra tras la confirmación; no cuenta como paso ni se guarda. */
export type WizardStep = (typeof WIZARD_STEPS)[number] | 'difference'

export const STEP_TITLES: Record<WizardStep, string> = {
  summary: 'Resumen del sistema',
  count: 'Efectivo contado',
  expenses: 'Gastos al cierre',
  purchases: 'Compras con plata de la caja',
  withdrawals: 'Retiros',
  remaining: 'Restante',
  confirm: 'Confirmación',
  difference: 'Hay una diferencia',
}

/** Fila del retiro sin dividir: va al fondo General (sin `fundId`). */
export const GENERAL_ROW = 'GENERAL'
export const GENERAL_NAME = 'Retiro'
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
  noSummary: 'No se pudo cargar el resumen. Presioná Enter otra vez para confirmar igual: el asiento lo calcula el servidor.',
  stray: 'Presioná Enter otra vez para confirmar el cierre.',
  countLocked: 'El efectivo contado ya no se puede cambiar porque viste la diferencia. Si está mal, lo corrige un administrador.',
} as const

/** Medio con el que se puede pagar un gasto al cierre; `id` null = efectivo. */
export interface ExpenseMethod {
  id: string | null
  name: string
  kind: PaymentMethodKind
}

export const CASH_EXPENSE_METHOD: ExpenseMethod = { id: null, name: 'Efectivo', kind: 'CASH' }

export interface WizardLine {
  id: string
  amount: number
  description: string
  paymentMethodId: string | null
}

/** Con qué sale lo apartado: `CASH` sale del cajón; `MP` es una reserva en Mercado Pago que no lo mueve. */
export type WithdrawalMedium = 'CASH' | 'MP'

export interface WithdrawalValue {
  /** Id del movimiento (efectivo) o de la reserva (Mercado Pago); estable. */
  id: string
  input: string
  /** Nombre, sugerido, fondo y medio recordados, por si el fondo ya no viene en el resumen. */
  name?: string
  suggested?: number
  fundId?: string | null
  medium?: WithdrawalMedium
}

export interface WizardState {
  step: WizardStep
  counted: string
  /** Cierre a ciegas: el conteo ya no se puede cambiar. */
  countLocked: boolean
  expenses: WizardLine[]
  purchases: WizardLine[]
  /** Línea que se está cargando (gastos y compras). */
  entry: { amount: string; description: string; method: number }
  /** Por clave de fila: `GENERAL`, `<fondo>:CASH` o `<fondo>:MP`. */
  withdrawals: Record<string, WithdrawalValue>
  row: number
  note: string
  /** Se tipeó algo en la confirmación: el próximo Enter no confirma (lector de códigos). */
  stray: boolean
  /** Ya se avisó que no hay resumen: otro Enter confirma igual. */
  withoutSummary: boolean
}

export interface WithdrawalRow {
  key: string
  /** null = fondo General (el retiro viaja sin `fundId`). */
  fundId: string | null
  medium: WithdrawalMedium
  name: string
  suggested: number | null
}

export const rowKey = (fundId: string | null, medium: WithdrawalMedium): string => (fundId === null ? GENERAL_ROW : `${fundId}:${medium}`)

const emptyEntry = () => ({ amount: '', description: '', method: 0 })

export function initialWizardState(): WizardState {
  return {
    step: 'summary', counted: '', countLocked: false, expenses: [], purchases: [], entry: emptyEntry(), withdrawals: {}, row: 0, note: '',
    stray: false, withoutSummary: false,
  }
}

/**
 * A ciegas, hasta que se muestra la confirmación (el conteo queda bloqueado) no se muestra nada que permita reconstruir
 * el efectivo esperado: fondo, ventas en efectivo, gastos, compras ni lo sugerido a apartar.
 */
export const isConcealed = (state: WizardState, blind: boolean): boolean =>
  blind && !state.countLocked && state.step !== 'confirm' && state.step !== 'difference'

/**
 * Filas de retiros: el retiro sin dividir (General), una por cada fondo del resumen que se aparta en el cierre (más la de
 * Mercado Pago si reserva ahí) y las que ya tengan algo cargado. Con los fondos apagados queda solo el retiro General.
 * El resumen trae a General como un fondo más, con `systemKey: 'GENERAL'`: esa fila es la del retiro sin dividir y no se repite.
 * `funds` (la lista cacheada de `GET /api/cash-funds`) solo sirve con un backend que todavía no informa `systemKey`.
 */
export function withdrawalRows(summary: CashSummary | null, state: WizardState, funds: readonly CashFund[] | null): WithdrawalRow[] {
  const inSummary = summary?.fundsEnabled ? summary.funds ?? [] : []
  const cachedGeneral = funds?.find(f => f.systemKey === 'GENERAL')
  const isGeneral = (f: FundSuggestion) => f.systemKey === 'GENERAL' || (f.systemKey === undefined && f.fundId === cachedGeneral?.id)
  const generalName = inSummary.find(isGeneral)?.name || cachedGeneral?.name || GENERAL_NAME
  const rows: WithdrawalRow[] = [{ key: GENERAL_ROW, fundId: null, medium: 'CASH', name: generalName, suggested: null }]
  for (const f of inSummary) {
    if (isGeneral(f)) continue
    rows.push({ key: rowKey(f.fundId, 'CASH'), fundId: f.fundId, medium: 'CASH', name: f.name, suggested: f.cashSuggested })
    if (f.reserveMp) rows.push({ key: rowKey(f.fundId, 'MP'), fundId: f.fundId, medium: 'MP', name: f.name, suggested: f.mpSuggested })
  }
  // Con los fondos apagados lo que quedó cargado en un fondo (el negocio los apagó con el cierre a medias) pasa a General.
  const fundsOff = !!summary && !summary.fundsEnabled
  for (const [key, value] of Object.entries(state.withdrawals)) {
    if (rows.some(r => r.key === key)) continue
    const medium = value.medium ?? 'CASH'
    if (fundsOff) {
      if (medium === 'CASH') rows.push({ key, fundId: null, medium, name: value.name ?? generalName, suggested: null })
      continue
    }
    rows.push({ key, fundId: value.fundId ?? null, medium, name: value.name ?? 'Fondo', suggested: value.suggested ?? null })
  }
  return rows
}

/** Nombre de la fila en pantalla: un fondo que reserva en Mercado Pago tiene dos filas y se distinguen por el medio. */
export function rowLabel(rows: readonly WithdrawalRow[], row: WithdrawalRow): string {
  if (row.fundId === null) return row.name
  if (row.medium === 'MP') return `${row.name} · Mercado Pago`
  return rows.some(r => r.fundId === row.fundId && r.medium === 'MP') ? `${row.name} · Efectivo` : row.name
}

function filledRows(state: WizardState, rows: WithdrawalRow[], medium: WithdrawalMedium) {
  return rows.flatMap(row => {
    const value = state.withdrawals[row.key]
    const amount = value ? parseCashAmount(value.input) : undefined
    return value && amount && row.medium === medium ? [{ row, value, amount }] : []
  })
}

/** Movimientos del cierre tal como viajan (solo importes mayores a 0). Los retiros son siempre efectivo. */
export function movementsOf(state: WizardState, rows: WithdrawalRow[]): MovementInput[] {
  const expenses: MovementInput[] = state.expenses.map(l => ({
    id: l.id, type: 'EXPENSE', amount: l.amount, description: l.description,
    ...(l.paymentMethodId ? { paymentMethodId: l.paymentMethodId } : {}),
  }))
  const purchases: MovementInput[] = state.purchases.map(l => ({ id: l.id, type: 'PURCHASE', amount: l.amount, description: l.description }))
  const withdrawals: MovementInput[] = filledRows(state, rows, 'CASH').map(({ row, value, amount }) => ({
    id: value.id, type: 'WITHDRAWAL' as const, amount, description: row.name,
    ...(row.fundId ? { fundId: row.fundId } : {}),
    ...(row.suggested !== null ? { suggestedAmount: row.suggested } : {}),
  }))
  return [...expenses, ...purchases, ...withdrawals]
}

/** Reservas en Mercado Pago de los fondos que las admiten: no mueven el cajón ni entran en el restante. */
export function mpReservesOf(state: WizardState, rows: WithdrawalRow[]): MpReserveInput[] {
  return filledRows(state, rows, 'MP').flatMap(({ row, value, amount }) => row.fundId
    ? [{ id: value.id, fundId: row.fundId, amount, ...(row.suggested !== null ? { suggestedAmount: row.suggested } : {}) }]
    : [])
}

export function draftFromState(state: WizardState, rows: WithdrawalRow[]) {
  const step = state.step === 'difference' ? 'confirm' : state.step
  return {
    step: WIZARD_STEPS.indexOf(step),
    countedCash: parseCashAmount(state.counted) ?? null,
    countLocked: state.countLocked,
    movements: movementsOf(state, rows),
    mpReserves: mpReservesOf(state, rows),
    cashierNote: state.note || undefined,
  }
}

/** Retiro de un borrador de una versión anterior: tenía `withdrawalKind` y, en un apartado, `setAsideRuleId`. */
type LegacyWithdrawal = MovementInput & { withdrawalKind?: 'HOME' | 'SET_ASIDE'; setAsideRuleId?: string }

export function stateFromDraft(draft: CashClosingDraft | null): WizardState {
  const state = initialWizardState()
  if (!draft) return state
  const counted = typeof draft.countedCash === 'number' ? String(draft.countedCash) : ''
  for (const m of draft.movements) {
    if (m.type === 'WITHDRAWAL') {
      // Los apartados se convirtieron en fondos con el mismo id; el retiro «Casa» queda en General (se reparte después).
      const legacy = m as LegacyWithdrawal
      const fundId = m.fundId ?? (legacy.withdrawalKind === 'SET_ASIDE' ? legacy.setAsideRuleId ?? null : null)
      state.withdrawals[rowKey(fundId, 'CASH')] = {
        id: m.id, input: String(m.amount), name: m.description, suggested: m.suggestedAmount, fundId, medium: 'CASH',
      }
    } else {
      const line = { id: m.id, amount: m.amount, description: m.description ?? '', paymentMethodId: m.paymentMethodId ?? null }
      ;(m.type === 'EXPENSE' ? state.expenses : state.purchases).push(line)
    }
  }
  for (const r of draft.mpReserves ?? []) {
    state.withdrawals[rowKey(r.fundId, 'MP')] = { id: r.id, input: String(r.amount), suggested: r.suggestedAmount, fundId: r.fundId, medium: 'MP' }
  }
  let step: WizardStep = WIZARD_STEPS[draft.step ?? 0] ?? 'summary'
  // Sin el efectivo contado no se puede seguir más allá de ese paso.
  if (!counted && WIZARD_STEPS.indexOf(step) > 1) step = 'count'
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
  /** Reservas en Mercado Pago (no entran en los retiros ni en el restante). */
  mpReserves: { name: string; amount: number }[]
}

const GROUP: Record<PaymentMethodKind, PaymentGroup> = { CASH: 'CASH', MERCADOPAGO: 'TRANSFER', CREDIT: 'CREDIT', CUSTOM: 'OTHER' }

/** El asiento que resultaría con lo cargado (cálculo del POS; el backend lo rehace al confirmar). */
export function closingPreview(
  summary: CashSummary | null,
  state: WizardState,
  rows: WithdrawalRow[],
  config: Pick<CashConfig, 'differenceCheckEnabled' | 'shortageThreshold' | 'surplusThreshold'>,
  methods: ExpenseMethod[],
): ClosingPreview {
  const movements = movementsOf(state, rows)
  const kindOf = (id: string) => methods.find(m => m.id === id)?.kind
  const totals = closingTotals(movements, id => kindOf(id) === 'CASH')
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
    mpReserves: filledRows(state, rows, 'MP').map(({ row, amount }) => ({ name: row.name, amount })),
  }
}

/** Restante con lo cargado (no necesita el resumen). */
export function wizardRemaining(state: WizardState, methods: ExpenseMethod[], rows: WithdrawalRow[]): number {
  const totals = closingTotals(movementsOf(state, rows), id => methods.find(m => m.id === id)?.kind === 'CASH')
  return remainingCash({ countedCash: parseCashAmount(state.counted) ?? 0, ...totals })
}

/** Lo que sale al cierre además de los retiros, para mostrar mientras se cargan. */
export const sumLines = (lines: WizardLine[]): number => sumAmounts(...lines.map(l => l.amount))

export interface WizardContext {
  /** Cierre a ciegas (`cash_show_expected` apagado). */
  blind: boolean
  methods: ExpenseMethod[]
  rows: WithdrawalRow[]
  remaining: number
  summaryStatus: 'ready' | 'loading' | 'failed'
  /** Revisión que dispararía el cierre con lo cargado. */
  review: ReviewTrigger | null
  newId: () => string
}

export type WizardEffect =
  | { type: 'exit' }
  | { type: 'submit' }
  | { type: 'error'; message: string }
  | { type: 'focus-text' }
  | { type: 'reload' }
  | { type: 'scroll'; direction: 1 | -1 }

export interface WizardTransition {
  state: WizardState
  effect?: WizardEffect
}

const isDigit = (key: string) => /^\d$/.test(key)
const typed = (key: string) => isDigit(key) || key === '.' || key === 'Backspace'
const scrollKey = (key: string): 1 | -1 | null => (key === '8' || key === 'ArrowUp' ? -1 : key === '2' || key === 'ArrowDown' ? 1 : null)
const fail = (state: WizardState, message: string): WizardTransition => ({ state, effect: { type: 'error', message } })

function goTo(state: WizardState, step: WizardStep): WizardState {
  return { ...state, step, entry: emptyEntry(), row: 0, stray: false, withoutSummary: false }
}

function move(state: WizardState, delta: 1 | -1): WizardTransition {
  const index = WIZARD_STEPS.indexOf(state.step as (typeof WIZARD_STEPS)[number]) + delta
  if (index < 0) return { state, effect: { type: 'exit' } }
  const step = WIZARD_STEPS[Math.min(index, WIZARD_STEPS.length - 1)]
  return { state: goTo(state, step), ...(step === 'confirm' ? { effect: { type: 'reload' } as const } : {}) }
}

function addLine(state: WizardState, ctx: WizardContext): WizardTransition {
  const amount = parseCashAmount(state.entry.amount)
  if (amount === undefined) return fail(state, WIZARD_ERRORS.amountRequired)
  if (!amount) return fail({ ...state, entry: { ...state.entry, amount: '' } }, WIZARD_ERRORS.invalidAmount)
  const isExpense = state.step === 'expenses'
  const line: WizardLine = {
    id: ctx.newId(),
    amount,
    description: state.entry.description.trim().slice(0, MAX_DESCRIPTION)
      || (isExpense ? DEFAULT_EXPENSE_DESCRIPTION : DEFAULT_PURCHASE_DESCRIPTION),
    paymentMethodId: isExpense ? ctx.methods[state.entry.method]?.id ?? null : null,
  }
  const list = isExpense ? 'expenses' : 'purchases'
  return { state: { ...state, [list]: [...state[list], line], entry: emptyEntry() } }
}

function linesKey(state: WizardState, key: string, ctx: WizardContext): WizardTransition {
  const { entry } = state
  if (typed(key)) return { state: { ...state, entry: { ...entry, amount: typeCashAmount(entry.amount, key) } } }
  if (key === 'Enter') return entry.amount ? addLine(state, ctx) : move(state, 1)
  if (key === '+') return addLine(state, ctx)
  if (key === 'Escape') return entry.amount ? { state: { ...state, entry: { ...entry, amount: '' } } } : move(state, -1)
  if (key === '-') {
    const list = state.step === 'expenses' ? 'expenses' : 'purchases'
    return { state: { ...state, [list]: state[list].slice(0, -1) } }
  }
  if (key === '/' && state.step === 'expenses') {
    return { state: { ...state, entry: { ...entry, method: (entry.method + 1) % Math.max(ctx.methods.length, 1) } } }
  }
  if (key === '*') return { state, effect: { type: 'focus-text' } }
  return { state }
}

function setWithdrawal(state: WizardState, row: WithdrawalRow, input: string, ctx: WizardContext): WizardState {
  const previous = state.withdrawals[row.key]
  const value: WithdrawalValue = {
    id: previous?.id ?? ctx.newId(), input, name: row.name, fundId: row.fundId, medium: row.medium,
    ...(row.suggested !== null ? { suggested: row.suggested } : {}),
  }
  return { ...state, withdrawals: { ...state.withdrawals, [row.key]: value } }
}

function withdrawalsKey(state: WizardState, key: string, ctx: WizardContext): WizardTransition {
  const index = Math.min(state.row, ctx.rows.length - 1)
  const row = ctx.rows[index]
  const input = state.withdrawals[row.key]?.input ?? ''
  if (typed(key)) return { state: setWithdrawal(state, row, typeCashAmount(input, key), ctx) }
  if (key === '+') {
    // A ciegas el sugerido no se ve: usarlo lo revelaría (igual viaja como `suggestedAmount` al confirmar).
    if (isConcealed(state, ctx.blind)) return { state }
    return row.suggested && row.suggested > 0 ? { state: setWithdrawal(state, row, String(row.suggested), ctx) } : { state }
  }
  if (key === '-' || key === 'ArrowUp') return { state: { ...state, row: Math.max(index - 1, 0) } }
  if (key === 'Enter' || key === 'ArrowDown') {
    if (parseCashAmount(input) === null) return fail(setWithdrawal(state, row, '', ctx), WIZARD_ERRORS.invalidAmount)
    if (index < ctx.rows.length - 1) return { state: { ...state, row: index + 1 } }
    return key === 'Enter' ? move(state, 1) : { state }
  }
  if (key === 'Escape') return move(state, -1)
  return { state }
}

/** Enter en la confirmación (o en la pantalla de diferencia): valida y envía. */
function confirmEnter(state: WizardState, ctx: WizardContext): WizardTransition {
  if (state.stray) return fail({ ...state, stray: false }, WIZARD_ERRORS.stray)
  if (ctx.remaining < 0) return fail(state, WIZARD_ERRORS.negative)
  if (parseCashAmount(state.counted) === undefined) return fail(goTo(state, 'count'), WIZARD_ERRORS.countRequired)
  if (ctx.summaryStatus === 'loading') return fail(state, WIZARD_ERRORS.loading)
  if (ctx.summaryStatus === 'failed' && !state.withoutSummary) {
    return fail({ ...state, withoutSummary: true }, WIZARD_ERRORS.noSummary)
  }
  // Pantalla de diferencia: solo con el control activo y el umbral de ese signo superado.
  if (state.step === 'confirm' && ctx.review) return { state: { ...state, step: 'difference', stray: false } }
  return { state, effect: { type: 'submit' } }
}

export function wizardKey(state: WizardState, key: string, ctx: WizardContext): WizardTransition {
  const transition = keyTransition(state, key, ctx)
  return { ...transition, state: lockSeenCount(transition.state, ctx.blind) }
}

function keyTransition(state: WizardState, key: string, ctx: WizardContext): WizardTransition {
  if (key === 'Tab') return { state, effect: { type: 'exit' } }
  const scroll = scrollKey(key)

  switch (state.step) {
    case 'summary':
      if (key === 'Enter') return move(state, 1)
      if (key === 'Escape') return move(state, -1)
      if (key === '+') return { state, effect: { type: 'reload' } }
      return scroll ? { state, effect: { type: 'scroll', direction: scroll } } : { state }

    case 'count': {
      if (state.countLocked) {
        if (key === 'Enter') return move(state, 1)
        if (key === 'Escape') return move(state, -1)
        return typed(key) ? fail(state, WIZARD_ERRORS.countLocked) : { state }
      }
      if (typed(key)) return { state: { ...state, counted: typeCashAmount(state.counted, key) } }
      if (key === 'Escape') return move(state, -1)
      if (key !== 'Enter') return { state }
      const counted = parseCashAmount(state.counted)
      if (counted === undefined) return fail(state, WIZARD_ERRORS.countRequired)
      if (counted === null) return fail({ ...state, counted: '' }, WIZARD_ERRORS.invalidAmount)
      return move(state, 1)
    }

    case 'expenses':
    case 'purchases':
      return linesKey(state, key, ctx)

    case 'withdrawals':
      return withdrawalsKey(state, key, ctx)

    case 'remaining':
      if (key === 'Enter') return ctx.remaining < 0 ? fail(state, WIZARD_ERRORS.negative) : move(state, 1)
      if (key === 'Escape') return move(state, -1)
      return scroll ? { state, effect: { type: 'scroll', direction: scroll } } : { state }

    case 'confirm':
    case 'difference':
      if (key === 'Enter') return confirmEnter(state, ctx)
      if (key === 'Escape') return { state: goTo(state, state.step === 'difference' ? 'confirm' : 'remaining') }
      if (key === '*' && state.step === 'difference') return { state, effect: { type: 'focus-text' } }
      if (scroll) return { state, effect: { type: 'scroll', direction: scroll } }
      return isDigit(key) ? { state: { ...state, stray: true } } : { state }
  }
}
