import { describe, expect, it } from 'vitest'
import {
  addLine, back, CASH_EXPENSE_METHOD, closingPreview, draftFromState, expenseMethods, HOME_ROW, initialWizardState, isConcealed,
  movementsOf, next, removeLine, setCounted, setWithdrawal, stateFromDraft, WIZARD_ERRORS, withdrawalRows, wizardRemaining,
  type WizardContext, type WizardState,
} from './closingWizard'
import type { CashSummary } from './types'

let seq = 0
const newId = () => `id-${++seq}`

const METHODS = expenseMethods([
  { id: 'cash', name: 'Efectivo', kind: 'CASH' },
  { id: 'mp', name: 'Mercado Pago', kind: 'MERCADOPAGO' },
  { id: 'cred', name: 'Crédito', kind: 'CREDIT' },
  { id: 'off', name: 'Viejo', kind: 'CUSTOM', active: false },
])

/** Ejemplo R5: fondo 10.000 · efectivo 50.000 · MP 30.000 · cobro 2.000 · gasto previo 5.000 → esperado 57.000. */
const summary = {
  openingAmount: 10000,
  salesByGroup: { cash: 50000, transfer: 30000, credit: 0, other: 0 },
  creditCollections: { cash: 2000, total: 2000, byMethod: [] },
  expenses: { cash: 5000, transfer: 0, credit: 0, other: 0, items: [] },
  purchasesCash: 0,
  setAsides: [{ ruleId: 'cig', name: 'Cigarrillos', scope: 'BUSINESS', base: 'SALE_TOTAL', percent: null, showInSummary: true, saleTotal: 20000, costTotal: 0, suggestedAmount: 20000 }],
} as unknown as CashSummary

const config = { differenceCheckEnabled: true, shortageThreshold: 100, surplusThreshold: null }

function ctxFor(state: WizardState, extra: Partial<WizardContext> = {}): WizardContext {
  const rows = withdrawalRows(summary, state, 'Casa')
  const review = closingPreview(summary, state, rows, config, METHODS).reviewTrigger
  return { blind: false, methods: METHODS, rows, summaryStatus: 'ready', review, ...extra }
}

/** Carga el ejemplo R5 completo: contado 56.500, gasto 1.500, compra 4.000, Cigarrillos 20.000 y Casa 21.000. */
function exampleState(): WizardState {
  let s = setCounted(initialWizardState(), '56500').state
  s = next(s, ctxFor(s)).state
  s = addLine(s, 'expenses', { amount: '1500', description: '', paymentMethodId: null }, newId).state
  s = next(s, ctxFor(s)).state
  s = addLine(s, 'purchases', { amount: '4000', description: 'Mercadería', paymentMethodId: null }, newId).state
  s = next(s, ctxFor(s)).state
  const rows = withdrawalRows(summary, s, 'Casa')
  s = setWithdrawal(s, rows[1], '20000', newId)
  s = setWithdrawal(s, rows[0], '21000', newId)
  return next(s, ctxFor(s)).state
}

describe('asistente de cierre (celular)', () => {
  it('medios para un gasto: efectivo primero, sin crédito ni inactivos', () => {
    expect(METHODS.map(m => m.id)).toEqual([null, 'mp'])
    expect(METHODS[0]).toBe(CASH_EXPENSE_METHOD)
  })

  it('el conteo es obligatorio y tiene que ser válido', () => {
    const s = initialWizardState()
    expect(next(s, ctxFor(s)).error).toBe(WIZARD_ERRORS.countRequired)
    const bad = { ...s, counted: '999999999' }
    expect(next(bad, ctxFor(bad))).toMatchObject({ error: WIZARD_ERRORS.invalidAmount, state: { counted: '' } })
    const zero = { ...s, counted: '0' }
    expect(next(zero, ctxFor(zero)).state.step).toBe('expenses')
  })

  it('ejemplo R5: restante 10.000 y faltante 500 que pide revisión', () => {
    const s = exampleState()
    expect(s.step).toBe('remaining')
    const rows = withdrawalRows(summary, s, 'Casa')
    expect(wizardRemaining(s, METHODS, rows)).toBe(10000)
    const preview = closingPreview(summary, s, rows, config, METHODS)
    expect(preview).toMatchObject({ expected: 57000, difference: -500, remaining: 10000, identityTotal: 91500, reviewTrigger: 'SHORTAGE' })
    expect(movementsOf(s, rows).map(m => [m.type, m.amount])).toEqual([
      ['EXPENSE', 1500], ['PURCHASE', 4000], ['WITHDRAWAL', 21000], ['WITHDRAWAL', 20000],
    ])
    expect(movementsOf(s, rows).find(m => m.setAsideRuleId === 'cig')).toMatchObject({ withdrawalKind: 'SET_ASIDE', suggestedAmount: 20000 })

    const confirm = next(s, ctxFor(s)).state
    expect(confirm.step).toBe('confirm')
    const diff = next(confirm, ctxFor(confirm))
    expect(diff.state.step).toBe('difference')
    expect(next(diff.state, ctxFor(diff.state)).submit).toBe(true)
  })

  it('sin revisión confirma directo', () => {
    const s = { ...exampleState(), step: 'confirm' as const }
    expect(next(s, { ...ctxFor(s), review: null }).submit).toBe(true)
  })

  it('restante negativo no avanza ni confirma', () => {
    let s = setCounted(initialWizardState(), '100').state
    const row = withdrawalRows(summary, s, 'Casa')[0]
    s = { ...setWithdrawal(s, row, '500', newId), step: 'remaining' }
    expect(next(s, ctxFor(s)).error).toBe(WIZARD_ERRORS.negative)
    expect(next({ ...s, step: 'confirm' }, ctxFor(s)).error).toBe(WIZARD_ERRORS.negative)
  })

  it('un retiro con importe inválido no deja seguir', () => {
    let s: WizardState = { ...initialWizardState(), counted: '100', step: 'withdrawals' }
    s = setWithdrawal(s, withdrawalRows(summary, s, 'Casa')[0], '999999999', newId)
    expect(next(s, ctxFor(s)).error).toContain(WIZARD_ERRORS.invalidAmount)
  })

  it('sin resumen avisa una vez y después confirma igual', () => {
    const s = { ...exampleState(), step: 'confirm' as const }
    const ctx = { ...ctxFor(s), summaryStatus: 'failed' as const, review: null }
    const first = next(s, ctx)
    expect(first.error).toBe(WIZARD_ERRORS.noSummary)
    expect(next(first.state, ctx).submit).toBe(true)
    expect(next(s, { ...ctx, summaryStatus: 'loading' }).error).toBe(WIZARD_ERRORS.loading)
  })

  it('a ciegas: oculta hasta la confirmación y ahí bloquea el conteo', () => {
    const s = exampleState()
    expect(isConcealed(s, true)).toBe(true)
    expect(isConcealed(s, false)).toBe(false)
    const confirm = next(s, ctxFor(s, { blind: true })).state
    expect(confirm.countLocked).toBe(true)
    expect(setCounted(confirm, '1').error).toBe(WIZARD_ERRORS.countLocked)
    expect(isConcealed(back(confirm).state, true)).toBe(false) // ya se vio: no se vuelve a ocultar
  })

  it('agregar y quitar líneas', () => {
    const s = initialWizardState()
    expect(addLine(s, 'expenses', { amount: '', description: '', paymentMethodId: null }, newId).error).toBe(WIZARD_ERRORS.amountRequired)
    expect(addLine(s, 'expenses', { amount: '0', description: '', paymentMethodId: null }, newId).error).toBe(WIZARD_ERRORS.invalidAmount)
    const added = addLine(s, 'expenses', { amount: '10.5', description: ' Hielo ', paymentMethodId: 'mp' }, newId).state
    expect(added.expenses[0]).toMatchObject({ amount: 10.5, description: 'Hielo', paymentMethodId: 'mp' })
    const purchase = addLine(s, 'purchases', { amount: '3', description: '', paymentMethodId: 'mp' }, newId).state
    expect(purchase.purchases[0]).toMatchObject({ description: 'Compra con plata de la caja', paymentMethodId: null })
    expect(removeLine(added, 'expenses', added.expenses[0].id).expenses).toHaveLength(0)
  })

  it('un gasto pagado con MP no sale del cajón', () => {
    let s = setCounted(initialWizardState(), '1000').state
    s = addLine(s, 'expenses', { amount: '400', description: '', paymentMethodId: 'mp' }, newId).state
    expect(wizardRemaining(s, METHODS, withdrawalRows(null, s, 'Casa'))).toBe(1000)
  })

  it('atrás: desde el conteo sale; desde la diferencia vuelve a la confirmación', () => {
    expect(back(initialWizardState()).exit).toBe(true)
    expect(back({ ...initialWizardState(), step: 'difference' }).state.step).toBe('confirm')
    expect(back({ ...initialWizardState(), step: 'purchases' }).state.step).toBe('expenses')
  })

  it('el borrador ida y vuelta conserva todo', () => {
    const s = { ...exampleState(), note: 'faltó cambio' }
    const rows = withdrawalRows(summary, s, 'Casa')
    const restored = stateFromDraft(draftFromState(s, rows))
    expect(restored.step).toBe('remaining')
    expect(movementsOf(restored, withdrawalRows(summary, restored, 'Casa'))).toEqual(movementsOf(s, rows))
    expect(restored.note).toBe('faltó cambio')
    expect(restored.withdrawals[HOME_ROW].input).toBe('21000')
  })

  it('un borrador sin conteo vuelve al conteo', () => {
    expect(stateFromDraft({ step: 4, countedCash: null, movements: [] }).step).toBe('count')
    expect(stateFromDraft(null).step).toBe('count')
  })
})
