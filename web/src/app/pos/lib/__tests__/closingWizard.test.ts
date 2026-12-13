import { describe, expect, it } from 'vitest'
import { DEFAULT_CASH_CONFIG } from '@/lib/cash/config'
import { emptySummary } from '@/lib/cash/summary'
import type { CashSession, CashSummary } from '@/lib/cash/types'
import {
  CASH_EXPENSE_METHOD, closingPreview, draftFromState, HOME_ROW, initialWizardState, lockSeenCount, movementsOf, stateFromDraft, sumLines,
  withdrawalRows, wizardKey, wizardRemaining, WIZARD_ERRORS, WIZARD_STEPS, type ExpenseMethod, type WizardContext, type WizardState,
} from '../closingWizard'

const MP: ExpenseMethod = { id: 'mp', name: 'Mercado Pago', kind: 'MERCADOPAGO' }
const CARD: ExpenseMethod = { id: 'card', name: 'Débito', kind: 'CUSTOM' }
const METHODS = [CASH_EXPENSE_METHOD, MP, CARD]

/** Ejemplo R5: esperado 57.000. */
const summary: CashSummary = {
  ...emptySummary({ id: 's', openingAmount: 10000 } as CashSession, true),
  salesCount: 3, salesTotal: 80000, salesByGroup: { cash: 50000, transfer: 30000, credit: 0, other: 0 },
  creditCollections: { cash: 2000, total: 2000, byMethod: [] },
  expenses: { cash: 5000, transfer: 0, credit: 0, other: 0, items: [] },
  setAsides: [{ ruleId: 'cig', name: 'Cigarrillos', scope: 'BUSINESS', base: 'SALE_TOTAL', percent: null, showInSummary: true, saleTotal: 20000, costTotal: 0, suggestedAmount: 20000 }],
}

let ids = 0
/** Aplica teclas sobre el estado, como el hook. */
function run(keys: string, from: WizardState = initialWizardState(), extra: Partial<WizardContext> = {}, config = DEFAULT_CASH_CONFIG) {
  let state = from
  const effects: string[] = []
  const errors: string[] = []
  for (const key of keys.split(' ').filter(Boolean)) {
    const rows = withdrawalRows(summary, state, 'Casa')
    const t = wizardKey(state, key, {
      blind: false, methods: METHODS, rows, remaining: wizardRemaining(state, METHODS, rows), summaryStatus: 'ready',
      review: closingPreview(summary, state, rows, config, METHODS).reviewTrigger, newId: () => `m${++ids}`, ...extra,
    })
    state = t.state
    if (t.effect) {
      effects.push(t.effect.type)
      if (t.effect.type === 'error') errors.push(t.effect.message)
    }
  }
  return { state, effects, errors }
}
const digits = (n: string) => n.split('').join(' ')
const at = (step: WizardState['step'], extra: Partial<WizardState> = {}): WizardState => ({ ...initialWizardState(), step, ...extra })

describe('flujo feliz (ejemplo R5/R6, solo teclado numérico)', () => {
  it('llega a confirmar con faltante 500 y restante 10.000', () => {
    const { state, effects } = run([
      'Enter', digits('56500'), 'Enter',
      digits('1500'), 'Enter', 'Enter', // gasto al cierre
      digits('4000'), 'Enter', 'Enter', // compra
      digits('21000'), 'Enter', '+', 'Enter', // Casa, apartado sugerido
      'Enter',
    ].join(' '))
    expect(state.step).toBe('confirm')
    expect(effects).toEqual(['reload'])
    const rows = withdrawalRows(summary, state, 'Casa')
    const p = closingPreview(summary, state, rows, DEFAULT_CASH_CONFIG, METHODS)
    expect(p).toMatchObject({ expected: 57000, countedCash: 56500, difference: -500, remaining: 10000, salesTotal: 80000, expensesCash: 6500, purchasesCash: 4000, withdrawalsTotal: 41000, identityTotal: 91500, reviewTrigger: null })
    expect(p.expensesByGroup).toEqual({ CASH: 6500, TRANSFER: 0, CREDIT: 0, OTHER: 0 })
    expect(movementsOf(state, rows)).toEqual([
      { id: expect.any(String), type: 'EXPENSE', amount: 1500, description: 'Gasto al cierre' },
      { id: expect.any(String), type: 'PURCHASE', amount: 4000, description: 'Compra con plata de la caja' },
      { id: expect.any(String), type: 'WITHDRAWAL', amount: 21000, description: 'Casa', withdrawalKind: 'HOME' },
      { id: expect.any(String), type: 'WITHDRAWAL', amount: 20000, description: 'Cigarrillos', withdrawalKind: 'SET_ASIDE', setAsideRuleId: 'cig', suggestedAmount: 20000 },
    ])
    expect(run('Enter', state).effects).toEqual(['submit'])
  })
})

describe('navegación', () => {
  it('Tab sale de cualquier paso; Esc en el primero sale y en los demás vuelve', () => {
    for (const step of [...WIZARD_STEPS, 'difference' as const]) expect(run('Tab', at(step)).effects).toEqual(['exit'])
    expect(run('Escape').effects).toEqual(['exit'])
    expect(run('Escape', at('count')).state.step).toBe('summary')
    expect(run('Escape', at('expenses')).state.step).toBe('count')
    expect(run('Escape', at('purchases')).state.step).toBe('expenses')
    expect(run('Escape', at('withdrawals')).state.step).toBe('purchases')
    expect(run('Escape', at('remaining')).state.step).toBe('withdrawals')
    expect(run('Escape', at('confirm')).state.step).toBe('remaining')
    expect(run('Escape', at('difference')).state.step).toBe('confirm')
  })

  it('8 / 2 y flechas desplazan en las pantallas de lectura; + recarga el resumen', () => {
    for (const step of ['summary', 'remaining', 'confirm', 'difference'] as const) {
      expect(run('8 2 ArrowUp ArrowDown', at(step)).effects).toEqual(['scroll', 'scroll', 'scroll', 'scroll'])
    }
    expect(run('+').effects).toEqual(['reload'])
    expect(run('x', at('summary')).effects).toEqual([])
    expect(run('x', at('remaining')).effects).toEqual([])
    expect(run('x', at('count')).state.counted).toBe('')
  })
})

describe('efectivo contado', () => {
  it('es obligatorio, admite 0 y rechaza un código de barras', () => {
    expect(run('Enter', at('count')).errors).toEqual([WIZARD_ERRORS.countRequired])
    expect(run('0 Enter', at('count')).state.step).toBe('expenses')
    const scanned = run(`${digits('7790001000019')} Enter`, at('count'))
    expect(scanned.errors).toEqual([WIZARD_ERRORS.invalidAmount])
    expect(scanned.state).toMatchObject({ step: 'count', counted: '' })
  })
})

describe('gastos y compras', () => {
  it('/ cambia el medio, - quita la última, * pide la descripción, Esc borra lo tipeado', () => {
    const { state, effects } = run('5 0 / +', at('expenses'))
    expect(state.expenses[0]).toMatchObject({ amount: 50, paymentMethodId: 'mp' })
    expect(state.entry).toEqual({ amount: '', description: '', method: 0 })
    expect(effects).toEqual([])
    expect(run('/ / /', at('expenses')).state.entry.method).toBe(0)
    expect(run('-', state).state.expenses).toEqual([])
    expect(run('*', state).effects).toEqual(['focus-text'])
    const typed = run('7 Escape', state)
    expect(typed.state).toMatchObject({ step: 'expenses', entry: { amount: '' } })
  })

  it('la descripción escrita se guarda; las compras no cambian de medio', () => {
    const { state } = run('3 +', { ...at('purchases'), entry: { amount: '', description: '  Hielo  ', method: 0 } })
    expect(state.purchases[0]).toMatchObject({ description: 'Hielo', paymentMethodId: null })
    expect(run('/ x', at('purchases')).state.entry.method).toBe(0)
    expect(sumLines(state.purchases)).toBe(3)
  })

  it('+ sin importe avisa; un importe 0 o enorme no se agrega', () => {
    expect(run('+', at('expenses')).errors).toEqual([WIZARD_ERRORS.amountRequired])
    expect(run('0 Enter', at('expenses')).errors).toEqual([WIZARD_ERRORS.invalidAmount])
    expect(run(`${digits('7790001000019')} Enter`, at('expenses')).state.expenses).toEqual([])
  })

  it('un gasto con otro medio no sale del cajón', () => {
    const state = run('1 0 0 / + 2 0 +', at('expenses', { counted: '500' })).state
    const rows = withdrawalRows(summary, state, 'Casa')
    expect(wizardRemaining(state, METHODS, rows)).toBe(480)
    expect(closingPreview(summary, state, rows, DEFAULT_CASH_CONFIG, METHODS).expensesByGroup).toEqual({ CASH: 5020, TRANSFER: 100, CREDIT: 0, OTHER: 0 })
    expect(movementsOf(state, rows)[0]).toMatchObject({ paymentMethodId: 'mp' })
  })
})

describe('retiros', () => {
  it('Enter o flecha avanzan de fila, - y flecha arriba vuelven, y la última fila no se pasa con la flecha', () => {
    const from = at('withdrawals')
    expect(run('1 Enter 2', from).state).toMatchObject({ row: 1, withdrawals: { [HOME_ROW]: { input: '1' }, cig: { input: '2' } } })
    expect(run('ArrowDown ArrowDown ArrowDown', from).state).toMatchObject({ row: 1, step: 'withdrawals' })
    expect(run('Enter -', from).state.row).toBe(0)
    expect(run('Enter ArrowUp ArrowUp', from).state.row).toBe(0)
    expect(run('Enter Enter', from).state.step).toBe('remaining')
  })

  it('+ usa el sugerido solo donde hay uno', () => {
    expect(run('+', at('withdrawals')).state.withdrawals).toEqual({})
    expect(run('Enter + Backspace', at('withdrawals')).state.withdrawals.cig).toMatchObject({ input: '2000', suggested: 20000 })
    expect(run('x', at('withdrawals')).state.withdrawals).toEqual({})
  })

  it('un importe inválido no avanza', () => {
    const r = run(`${digits('7790001000019')} Enter`, at('withdrawals'))
    expect(r.errors).toEqual([WIZARD_ERRORS.invalidAmount])
    expect(r.state).toMatchObject({ row: 0, withdrawals: { [HOME_ROW]: { input: '' } } })
  })

  it('un apartado cargado que ya no viene en el resumen sigue en la lista', () => {
    const state = at('withdrawals', { withdrawals: { viejo: { id: 'x', input: '5', name: 'Gas', suggested: 7 }, otro: { id: 'y', input: '1' } } })
    expect(withdrawalRows(null, state, 'Hogar')).toEqual([
      { key: HOME_ROW, kind: 'HOME', name: 'Hogar', suggested: null },
      { key: 'viejo', kind: 'SET_ASIDE', name: 'Gas', suggested: 7 },
      { key: 'otro', kind: 'SET_ASIDE', name: 'Apartado', suggested: null },
    ])
  })
})

describe('restante negativo', () => {
  const negative = at('remaining', { counted: '10', purchases: [{ id: 'p', amount: 11, description: 'x', paymentMethodId: null }] })
  it('no deja avanzar ni confirmar', () => {
    expect(run('Enter', negative).errors).toEqual([WIZARD_ERRORS.negative])
    expect(run('Enter', negative).state.step).toBe('remaining')
    const confirm = run('Enter', { ...negative, step: 'confirm' })
    expect(confirm.errors).toEqual([WIZARD_ERRORS.negative])
    expect(confirm.effects).not.toContain('submit')
  })
})

describe('pantalla de diferencia', () => {
  const counted = at('confirm', { counted: '55500' }) // faltante 1.500
  const control = { ...DEFAULT_CASH_CONFIG, differenceCheckEnabled: true, shortageThreshold: 1000 }

  it('con el control activo y el umbral superado: aparece, * comenta, Enter envía', () => {
    const first = run('Enter', counted, {}, control)
    expect(first.state.step).toBe('difference')
    expect(first.effects).toEqual([])
    expect(run('*', first.state, {}, control).effects).toEqual(['focus-text'])
    expect(run('Enter', first.state, {}, control).effects).toEqual(['submit'])
  })

  it.each([
    ['control apagado', { ...control, differenceCheckEnabled: false }, '55500'],
    ['sin umbral de faltante', { ...control, shortageThreshold: null }, '55500'],
    ['bajo el umbral', control, '56500'],
    ['sobrante sin umbral de sobrante', control, '62000'],
  ])('no aparece: %s', (_n, config, amount) => {
    const r = run('Enter', at('confirm', { counted: amount }), {}, config)
    expect(r.state.step).toBe('confirm')
    expect(r.effects).toEqual(['submit'])
  })

  it('sin fondo definido no hay diferencia que controlar', () => {
    const open = { ...summary, openingAmount: null }
    const p = closingPreview(open, counted, withdrawalRows(open, counted, 'Casa'), control, METHODS)
    expect(p).toMatchObject({ expected: null, reviewTrigger: null })
  })
})

describe('confirmación: protecciones', () => {
  const ready = at('confirm', { counted: '57000' })

  it('un código escaneado no confirma: el Enter siguiente se descarta', () => {
    const r = run('7 7 9 Enter', ready)
    expect(r.errors).toEqual([WIZARD_ERRORS.stray])
    expect(r.effects).not.toContain('submit')
    expect(run('Enter', r.state).effects).toEqual(['submit'])
    expect(run('.', ready).state.stray).toBe(false)
  })

  it('con el resumen cargando espera; si falló pide confirmar dos veces', () => {
    expect(run('Enter', ready, { summaryStatus: 'loading' }).errors).toEqual([WIZARD_ERRORS.loading])
    const first = run('Enter', ready, { summaryStatus: 'failed' })
    expect(first.errors).toEqual([WIZARD_ERRORS.noSummary])
    expect(run('Enter', first.state, { summaryStatus: 'failed' }).effects).toEqual(['submit'])
  })

  it('sin el contado vuelve a ese paso', () => {
    const r = run('Enter', at('confirm'))
    expect(r.state.step).toBe('count')
    expect(r.errors).toEqual([WIZARD_ERRORS.countRequired])
  })
})

describe('cierre a ciegas', () => {
  const blind = { blind: true }
  /** Hasta la confirmación: contado 56500, sin gastos, compras ni retiros. */
  const toConfirm = () => run(`${digits('56500')} Enter Enter Enter Enter Enter Enter`, at('count'), blind).state

  it('antes de la confirmación el conteo se puede corregir', () => {
    const state = run(`${digits('100')} Enter Escape Backspace 5`, at('count'), blind).state
    expect(state).toMatchObject({ step: 'count', counted: '105', countLocked: false })
  })

  it('al llegar a la confirmación se bloquea: se vuelve atrás pero el conteo no cambia', () => {
    const confirm = toConfirm()
    expect(confirm).toMatchObject({ step: 'confirm', countLocked: true })
    const back = run('Escape Escape Escape Escape Escape', confirm, blind)
    expect(back.state.step).toBe('count')
    const typing = run('Backspace 9 .', back.state, blind)
    expect(typing.state.counted).toBe('56500')
    expect(typing.errors).toEqual(Array(3).fill(WIZARD_ERRORS.countLocked))
    expect(run('x', back.state, blind).errors).toEqual([])
    expect(run('Enter', back.state, blind).state.step).toBe('expenses')
    expect(run('Escape', back.state, blind).state.step).toBe('summary')
  })

  it('gastos, compras y retiros sí se ajustan, y se puede confirmar', () => {
    const back = run('Escape Escape Escape Escape', toConfirm(), blind).state
    expect(back.step).toBe('expenses')
    const adjusted = run('1 0 0 + Enter 5 0 + Enter 2 0 Enter Enter Enter Enter', back, blind)
    expect(adjusted.state).toMatchObject({ step: 'confirm', counted: '56500', countLocked: true })
    expect(adjusted.state.expenses).toHaveLength(1)
    expect(adjusted.state.purchases).toHaveLength(1)
    expect(run('Enter', adjusted.state, blind).effects).toEqual(['submit'])
  })

  it('el bloqueo persiste en el borrador, aunque después se muestre el esperado', () => {
    const confirm = toConfirm()
    const draft = { sessionId: 's', clientId: 'c', updatedAt: 'x', ...draftFromState(confirm, withdrawalRows(summary, confirm, 'Casa')) }
    expect(draft.countLocked).toBe(true)
    const restored = stateFromDraft(draft)
    expect(restored.countLocked).toBe(true)
    expect(run('Escape Escape Escape Escape Escape 9', restored).state.counted).toBe('56500')
    // Sin el contado no hay nada que bloquear
    expect(stateFromDraft({ ...draft, countedCash: null }).countLocked).toBe(false)
  })

  it('retomar en la confirmación también bloquea; sin ser a ciegas nunca se bloquea', () => {
    const resumed = at('confirm', { counted: '10' })
    expect(lockSeenCount(resumed, true).countLocked).toBe(true)
    expect(lockSeenCount(resumed, false)).toBe(resumed)
    expect(lockSeenCount(at('remaining', { counted: '10' }), true).countLocked).toBe(false)
    expect(lockSeenCount(at('confirm'), true).countLocked).toBe(false)
    expect(run(`${digits('56500')} Enter Enter Enter Enter Enter Enter`, at('count')).state.countLocked).toBe(false)
  })
})

describe('borrador por paso', () => {
  it('ida y vuelta: paso, contado, líneas, retiros y comentario', () => {
    const state = run(`${digits('100')} Enter 1 0 / + Enter 5 Enter Enter 3 Enter 4`, at('count')).state
    const rows = withdrawalRows(summary, state, 'Casa')
    const draft = { sessionId: 's', clientId: 'c', updatedAt: 'x', ...draftFromState({ ...state, note: 'nota' }, rows) }
    expect(draft).toMatchObject({ step: 4, countedCash: 100, cashierNote: 'nota' })
    const restored = stateFromDraft(draft)
    expect(restored).toMatchObject({ step: 'withdrawals', counted: '100', note: 'nota', expenses: state.expenses, purchases: state.purchases })
    expect(movementsOf(restored, withdrawalRows(summary, restored, 'Casa'))).toEqual(draft.movements)
  })

  it('la pantalla de diferencia se guarda como confirmación', () => {
    expect(draftFromState(at('difference'), []).step).toBe(6)
  })

  it('sin borrador, vacío o inconsistente: empieza donde corresponde', () => {
    expect(stateFromDraft(null)).toEqual(initialWizardState())
    const base = { sessionId: 's', clientId: 'c', updatedAt: 'x', movements: [] }
    expect(stateFromDraft(base).step).toBe('summary')
    expect(stateFromDraft({ ...base, step: 5, countedCash: null }).step).toBe('count')
    expect(stateFromDraft({ ...base, step: 99 }).step).toBe('summary')
    expect(stateFromDraft({ ...base, movements: [{ id: 'a', type: 'EXPENSE', amount: 1 }, { id: 'b', type: 'WITHDRAWAL', amount: 2 }] }))
      .toMatchObject({ expenses: [{ id: 'a', description: '', paymentMethodId: null }], withdrawals: { [HOME_ROW]: { id: 'b', input: '2' } } })
  })
})
