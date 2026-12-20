/**
 * Resumen de la caja (TAB), corte y asistente de cierre en la pantalla del POS, con las teclas del teclado numérico.
 * Solo se simula el backend (fetch) y lo que no es de este flujo.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTerminalCache } from '@/lib/cash/terminal'
import * as session from '@/lib/sessionManager'
import { cashSession, DEVICE, error, FakeCash } from '../hooks/__tests__/cashFake'

vi.mock('../hooks/useMercadoPagoEvents', () => ({
  useMercadoPagoEvents: () => ({ isConnected: false, sseConnected: false, mpConnected: false, lastPayment: null, lastPaymentTime: null, clearLastPayment: vi.fn() }),
}))
vi.mock('../hooks/useMercadoPagoPolling', () => ({ useMercadoPagoPolling: () => ({ triggerPollingIfNeeded: vi.fn() }) }))
vi.mock('../hooks/useConnectionStatus', () => ({
  useConnectionStatus: () => ({ runtime: 'web', online: true, cache: null, checking: false, lastCheckedAt: null, check: vi.fn() }),
}))
vi.mock('../hooks/useOutboxStatus', () => ({
  useOutboxStatus: () => ({ counts: { pending: 0, review: 0, failed: 0 }, backend: null, items: [], refresh: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('../hooks/useOfflineQueue', () => ({ useOfflineQueue: () => ({ legacyPending: 0 }) }))
vi.mock('../hooks/useUpdateAvailable', () => ({ useUpdateAvailable: () => null }))
vi.mock('@/lib/useEntitlement', () => ({ useEntitlement: () => ({ blocked: false, refresh: vi.fn() }) }))
let permissions: string[]
vi.mock('@/shared/contexts/auth', () => ({ useAuth: () => ({ logout: vi.fn(), user: { id: 'u', tenantId: 't', permissions } }) }))
vi.mock('../components/ConnectionStatus', () => ({ ConnectionStatus: () => null }))
vi.mock('../components/UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../../components/ThemeToggle', () => ({ ThemeToggle: () => null }))
vi.mock('../../components/OmeroLogo', () => ({ OmeroLogo: () => null }))

import POSPage from '../page'

const MP = '00000000-0000-4000-8000-000000000902'
const METHODS = [
  { id: '00000000-0000-4000-8000-000000000901', kind: 'CASH', name: 'Efectivo', shortcutKey: 2, color: 'green', sortOrder: 1, active: true, isDefault: true },
  { id: MP, kind: 'MERCADOPAGO', name: 'Mercado Pago', shortcutKey: 1, color: 'sky', sortOrder: 2, active: true, isDefault: false },
]
const PRODUCTS = [{ id: '1', code: '001', name: 'Coca 2L', sellingPrice: 1000, costPrice: 600, stock: 20, barcode: '7790001000019', saleFormat: 'UNIT' }]
const GENERAL_ID = '22222222-2222-4222-8222-222222222222'
const RULE = {
  fundId: '11111111-1111-4111-8111-111111111111', name: 'Cigarrillos', kind: 'SAVINGS' as const, fundNature: null, reserveMp: false,
  base: 'SALE_TOTAL' as const, collectedBasis: 'ALL' as const, cashSuggested: 20000, mpSuggested: 0, showInSummary: true,
}
const GENERAL = { ...RULE, fundId: GENERAL_ID, name: 'Retiro', systemKey: 'GENERAL' as const, base: 'FREE' as const, cashSuggested: 0, showInSummary: false }

let fake: FakeCash
let now: () => number

beforeEach(() => {
  localStorage.clear()
  resetTerminalCache()
  permissions = ['POS_CAJA_ABRIR', 'POS_CAJA_CERRAR']
  fake = new FakeCash()
  fake.state = { open: cashSession(), pendingClosing: null, suggestedOpeningAmount: 0 }
  fake.funds = [{ id: GENERAL_ID, name: 'Retiro', systemKey: 'GENERAL' }]
  fake.figures.fundsEnabled = true
  fake.figures.funds = [GENERAL, RULE, { ...RULE, fundId: 'oculto', name: 'Oculto', showInSummary: false, cashSuggested: 0 }]
  const cash = fake.handle.bind(fake)
  fake.handle = async (method, url, body) => {
    const ok = (data: unknown, status = 200) => ({ status, body: { success: true, data } })
    if (url === '/api/sales' && method === 'POST') return ok({ id: 1 }, 201)
    if (url === '/api/payment-methods/active') return ok(METHODS)
    if (url === '/api/products') return ok(PRODUCTS)
    if (url === '/api/promotions') return ok([])
    if (url.startsWith('/api/dashboard/daily-summary')) {
      return ok({ totalAmount: 10, totalCash: 10, totalMP: 0, totalExpenses: 0, salesByBusiness: [{ business: 'Cigarrillos', amount: 7, profit: 0 }] })
    }
    return cash(method, url, body)
  }
  fake.stubFetch()
  vi.spyOn(session, 'authHeaders').mockReturnValue({})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  now = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => now())
  now = () => Date.parse('2026-11-21T12:00:00Z')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const CODES: Record<string, string> = { '+': 'NumpadAdd', '-': 'NumpadSubtract', '/': 'NumpadDivide', '*': 'NumpadMultiply', '.': 'NumpadDecimal', f: 'KeyF', i: 'KeyI' }
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) })
async function press(keys: string) {
  for (const key of keys.split(' ').filter(Boolean)) {
    act(() => {
      fireEvent.keyDown(window, /^\d$/.test(key) ? { key, code: `Numpad${key}` } : { key, code: CODES[key] ?? key })
    })
    await flush()
  }
}
const digits = (n: number) => String(n).split('').join(' ')
async function openPos() {
  render(<POSPage />)
  await waitFor(() => expect(screen.getByTestId('pos-cart')).toBeInTheDocument())
  await flush()
}
const dialog = () => screen.getByRole('dialog')
const title = () => within(dialog()).getByRole('heading').textContent
const pendingState = () => ({ open: cashSession({ id: 'nueva', openingAmount: null }), pendingClosing: cashSession({ status: 'CLOSING' as const }), suggestedOpeningAmount: null })
const closeBody = () => fake.calls.find(c => c.method === 'POST' && c.path.endsWith('/closing'))!.body

describe('marca de la caja', () => {
  it('abierta desde, fondo y aviso de más de 24 h', async () => {
    await openPos()
    expect(screen.getByTestId('cash-badge')).toHaveTextContent(/Caja abierta · desde .*08:12 · Fondo .*100,00/)
    expect(screen.queryByTestId('cash-open-too-long')).not.toBeInTheDocument()
  })

  it('más horas que las configuradas', async () => {
    now = () => Date.parse('2026-11-23T12:00:00Z')
    await openPos()
    expect(screen.getByTestId('cash-open-too-long')).toHaveTextContent('Abierta hace más de 24 h')
    expect(screen.getByTestId('cash-badge')).toHaveTextContent('desde 21/11 08:12')
  })

  it('con el aviso vacío no avisa', async () => {
    now = () => Date.parse('2026-11-23T12:00:00Z')
    fake.config.cash_open_warning_hours = ''
    await openPos()
    expect(screen.queryByTestId('cash-open-too-long')).not.toBeInTheDocument()
  })

  it('cierre pendiente: se ve y se retoma tocándolo', async () => {
    fake.state = pendingState()
    await openPos()
    expect(screen.getByTestId('cash-badge')).toHaveTextContent('Fondo a definir')
    fireEvent.click(screen.getByText('Cierre pendiente de la caja del 21/11'))
    await flush()
    expect(title()).toContain('Resumen del sistema')
  })
})

describe('resumen de la caja (TAB)', () => {
  it('muestra la caja actual, los apartados elegidos y el esperado; Tab cierra', async () => {
    await openPos()
    await press('Tab')
    expect(title()).toBe('Resumen de la caja')
    expect(dialog()).toHaveTextContent('Total ventas (3)')
    expect(screen.getByTestId('cash-expected')).toHaveTextContent('57.000,00')
    expect(screen.getByTestId('cash-funds')).toHaveTextContent('Cigarrillos')
    expect(screen.getByTestId('cash-funds')).toHaveTextContent('A apartar')
    expect(dialog()).not.toHaveTextContent('Oculto')
    await press('8 2 Tab')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a ciegas no muestra el esperado', async () => {
    fake.figures.expectedCash = null
    fake.figures.showExpected = false
    await openPos()
    await press('Tab')
    expect(screen.queryByTestId('cash-expected')).not.toBeInTheDocument()
    expect(screen.getByTestId('cash-expected-hidden')).toHaveTextContent('Cierre a ciegas')
  })

  it('finalizar pide Enter dos veces: un código escaneado con el resumen abierto no corta la caja', async () => {
    await openPos()
    await press('Tab Enter')
    expect(dialog()).toHaveTextContent('Presioná Enter otra vez')
    await press(`${digits(7790001000019)} Enter`)
    await press('7 7 9 Enter Escape')
    expect(fake.posts('/closing/start')).toHaveLength(0)
    expect(title()).toBe('Resumen de la caja')
    await press('Escape')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('con un cierre pendiente no deja finalizar la nueva y explica por qué (R3)', async () => {
    fake.state = pendingState()
    await openPos()
    await press('Tab')
    expect(screen.getByTestId('cash-pending-notice')).toHaveTextContent('Cierre pendiente de la caja del 21/11 08:12')
    await press('f f')
    expect(screen.getByText('Primero terminá el cierre de la caja del 21/11 08:12')).toBeInTheDocument()
    expect(fake.posts('/closing/start')).toHaveLength(0)
    await press('Enter')
    expect(title()).toContain('Resumen del sistema')
  })

  it('sin caja abierta y error de carga', async () => {
    fake.state = { open: null, pendingClosing: null, suggestedOpeningAmount: 0 }
    await openPos()
    await press('Tab')
    expect(dialog()).toHaveTextContent('No hay una caja abierta')
    await press('Enter')
    expect(screen.getByText('No hay una caja abierta para cerrar.')).toBeInTheDocument()
  })

  it('si el resumen no carga se puede reintentar con +', async () => {
    fake.forced.set(`GET /api/cash-sessions/${cashSession().id}/summary`, () => error(500, 'X', 'Error 500'))
    await openPos()
    await press('Tab')
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('No se pudo cargar el resumen de la caja.')
    fake.forced.clear()
    await press('+')
    expect(screen.getByTestId('cash-summary')).toBeInTheDocument()
  })

  it('sin permiso de cierre no ofrece finalizar', async () => {
    permissions = ['POS_CAJA_ABRIR']
    await openPos()
    await press('Tab')
    expect(dialog()).not.toHaveTextContent('Finalizar caja')
    await press('f')
    expect(screen.getByText('No tenés permiso para cerrar la caja.')).toBeInTheDocument()
  })
})

describe('asistente de cierre', () => {
  async function cut() {
    await openPos()
    await press('Tab f Enter')
  }

  it('flujo completo del ejemplo R5 con el teclado numérico', async () => {
    await cut()
    expect(fake.posts('/closing/start')).toHaveLength(1)
    expect(title()).toContain('Resumen del sistema')
    await press(`Enter ${digits(56500)} Enter`)
    expect(title()).toContain('Gastos al cierre')
    await press(`${digits(1500)} Enter ${digits(100)} / + Enter`)
    expect(title()).toContain('Compras')
    await press(`${digits(4000)} + Enter`)
    expect(title()).toContain('Retiros')
    await press(`${digits(21000)} Enter + Enter Enter`)
    expect(screen.getByTestId('cash-remaining')).toHaveTextContent('10.000,00')
    await press('Enter')
    expect(screen.getByTestId('cash-difference')).toHaveTextContent(/Faltante .*500,00/)
    expect(screen.getByTestId('cash-confirm-expected')).toHaveTextContent('57.000,00')
    expect(screen.getByTestId('cash-entry-preview')).toHaveTextContent('Retiro Cigarrillos')
    await press('Enter') // control de diferencias apagado: confirma directo
    expect(screen.getByTestId('cash-closed')).toHaveTextContent('10.000,00')
    expect(closeBody()).toMatchObject({
      countedCash: 56500, posExpectedCash: 57000,
      movements: [
        { type: 'EXPENSE', amount: 1500 },
        { type: 'EXPENSE', amount: 100, paymentMethodId: MP },
        { type: 'PURCHASE', amount: 4000 },
        { type: 'WITHDRAWAL', amount: 21000, description: 'Retiro' },
        { type: 'WITHDRAWAL', amount: 20000, fundId: RULE.fundId, suggestedAmount: 20000 },
      ],
    })
    expect(closeBody()).not.toHaveProperty('cashierNote')
    await press('Enter')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText(/Cierre pendiente de la caja/)).not.toBeInTheDocument()
    expect(localStorage.getItem('omero_cash_draft:t:u')).toBeNull()
  })

  it('fondo con reserva en Mercado Pago: una fila por medio, la reserva viaja aparte y no baja el restante', async () => {
    const rent = { ...RULE, fundId: '33333333-3333-4333-8333-333333333333', name: 'Alquiler', reserveMp: true, cashSuggested: 5000, mpSuggested: 3000 }
    fake.figures.funds = [GENERAL, rent]
    await cut()
    await press(`Enter ${digits(56500)} Enter Enter Enter`)
    expect(title()).toContain('Retiros')
    const rows = screen.getAllByTestId('cash-withdrawal')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('Alquiler · Efectivo')
    expect(rows[2]).toHaveTextContent('Alquiler · Mercado Pago')
    expect(rows[2]).toHaveTextContent('no sale del cajón')
    await press('Enter + Enter +')
    expect(rows[1]).toHaveTextContent(/5\.000/)
    expect(rows[2]).toHaveTextContent(/3\.000/)
    await press('Enter')
    expect(screen.getByTestId('cash-remaining')).toHaveTextContent('51.500,00') // 56.500 − 5.000: la reserva no sale del cajón
    await press('Enter')
    expect(screen.getByTestId('cash-entry-preview')).toHaveTextContent('Reserva en Mercado Pago Alquiler')
    await press('Enter')
    expect(closeBody().movements).toEqual([expect.objectContaining({ type: 'WITHDRAWAL', amount: 5000, fundId: rent.fundId, suggestedAmount: 5000 })])
    expect(closeBody().mpReserves).toEqual([{ id: expect.any(String), fundId: rent.fundId, amount: 3000, suggestedAmount: 3000 }])
  })

  it('con los fondos apagados solo hay el retiro General, sin fondos en el cuerpo', async () => {
    fake.figures.fundsEnabled = false
    fake.figures.funds = []
    await cut()
    await press(`Enter ${digits(56500)} Enter Enter Enter`)
    expect(screen.getAllByTestId('cash-withdrawal')).toHaveLength(1)
    await press(`${digits(100)} Enter Enter Enter`)
    expect(closeBody().movements).toEqual([expect.objectContaining({ type: 'WITHDRAWAL', amount: 100, description: 'Retiro' })])
    expect(closeBody().movements[0]).not.toHaveProperty('fundId')
    expect(closeBody()).not.toHaveProperty('mpReserves')
  })

  it('con control de diferencias: pantalla "Hay una diferencia" con comentario opcional', async () => {
    fake.config = { cash_control_enabled: 'true', cash_difference_check_enabled: 'true', cash_shortage_threshold: '100' }
    fake.figures.funds = [{ ...GENERAL, name: 'Hogar' }, ...fake.figures.funds!.slice(1)]
    await cut()
    await press(`Enter ${digits(56500)} Enter Enter Enter`)
    expect(dialog()).toHaveTextContent('Hogar')
    await press('Enter Enter Enter Enter Enter')
    expect(screen.getByTestId('cash-difference-screen')).toHaveTextContent(/Hay una diferencia de .*500,00/)
    expect(fake.posts('/closing')).toHaveLength(0)
    const note = screen.getByLabelText('Comentario (opcional)')
    await press('*')
    expect(note).toHaveFocus()
    fireEvent.change(note, { target: { value: 'vuelto mal dado' } })
    fireEvent.keyDown(note, { key: 'Enter' })
    await flush()
    expect(closeBody().cashierNote).toBe('vuelto mal dado')
    expect(screen.getByTestId('cash-closed')).toBeInTheDocument()
  })

  it.each([
    ['el backend oculta el esperado', null],
    ['el backend lo manda igual (usuario con permiso de cajas)', 57000],
  ])('a ciegas (%s): el esperado no aparece en ningún paso previo, ni en TAB', async (_n, expectedCash) => {
    fake.config.cash_show_expected = 'false'
    fake.figures.expectedCash = expectedCash
    fake.figures.showExpected = false
    const unseen = () => {
      expect(document.body).not.toHaveTextContent('57.000')
      expect(document.body).not.toHaveTextContent(/efectivo en (la )?caja/i)
      expect(screen.queryByTestId('cash-expected')).not.toBeInTheDocument()
      expect(screen.queryByTestId('cash-confirm-expected')).not.toBeInTheDocument()
      expect(screen.queryByTestId('cash-difference')).not.toBeInTheDocument()
    }
    await openPos()
    unseen()
    await press('Tab')
    expect(screen.getByTestId('cash-expected-hidden')).toHaveTextContent('Cierre a ciegas')
    unseen()
    await press('f Enter')
    expect(title()).toContain('Resumen del sistema')
    unseen()
    for (const keys of ['Enter', `${digits(56500)}`, 'Enter', 'Enter', 'Enter', 'Enter', 'Enter', 'Enter']) {
      await press(keys)
      unseen()
    }
    expect(title()).toContain('Restante')
    await press('Enter')
    expect(screen.getByTestId('cash-confirm-expected')).toHaveTextContent('57.000,00')
    expect(screen.getByTestId('cash-difference')).toHaveTextContent(/Faltante .*500,00/)
  })

  it('a ciegas el config solo alcanza para ocultarlo aunque el resumen diga que se muestra', async () => {
    fake.config.cash_show_expected = 'false'
    await openPos()
    await press('Tab')
    expect(screen.queryByTestId('cash-expected')).not.toBeInTheDocument()
  })

  it('a ciegas: tras la confirmación el conteo queda bloqueado, también al salir y retomar', async () => {
    fake.config.cash_show_expected = 'false'
    fake.figures.showExpected = false
    fake.figures.expectedCash = null
    await cut()
    await press(`Enter ${digits(56500)} Enter Enter Enter Enter Enter Enter Enter`)
    expect(screen.getByTestId('cash-confirm-expected')).toBeInTheDocument()
    await press('Tab')
    expect(JSON.parse(localStorage.getItem('omero_cash_draft:t:u')!)).toMatchObject({ countLocked: true, countedCash: 56500, step: 6 })

    await press('Tab Enter')
    expect(title()).toContain('Confirmación')
    await press('Escape Escape Escape Escape Escape')
    expect(title()).toContain('Efectivo contado')
    expect(screen.getByTestId('cash-count-locked')).toHaveTextContent('lo corrige un administrador')
    await press('Backspace 9 9')
    expect(screen.getByTestId('cash-counted')).toHaveTextContent('56500')
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('ya no se puede cambiar')
    // Los demás importes sí se ajustan
    await press(`Enter ${digits(500)} + Enter Enter Enter Enter Enter Enter`)
    expect(screen.getByTestId('cash-difference')).toHaveTextContent('Faltante')
    await press('Enter')
    expect(closeBody()).toMatchObject({ countedCash: 56500, movements: [{ type: 'EXPENSE', amount: 500 }] })
  })

  it('restante negativo: no deja seguir', async () => {
    await cut()
    await press(`Enter 1 0 Enter Enter Enter ${digits(50)} Enter Enter Enter`)
    expect(title()).toContain('Restante')
    await press('Enter')
    expect(within(dialog()).getAllByText(/El restante no puede quedar negativo/).length).toBeGreaterThan(0)
    expect(title()).toContain('Restante')
    expect(fake.posts('/closing')).toHaveLength(0)
  })

  it('salir y retomar: el borrador conserva el paso y lo cargado; vender sigue en la caja nueva', async () => {
    await cut()
    await press(`Enter ${digits(300)} Enter 2 5 + Tab`)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('El cierre queda pendiente: retomalo desde TAB.')).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem('omero_cash_draft:t:u')!)).toMatchObject({ step: 2, countedCash: 300, movements: [{ type: 'EXPENSE', amount: 25 }] })

    await press('0 0 1 + Enter 2 1 0 0 0 Enter')
    await waitFor(() => expect(fake.posts('/api/sales')).toHaveLength(1), { timeout: 4000 })
    expect(fake.posts('/api/sales')[0].body.cashSessionId).toBe(fake.state.open!.id)
    expect(fake.posts('/api/sales')[0].body.cashSessionId).not.toBe(cashSession().id)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 4000 })

    await press('Tab Enter')
    expect(title()).toContain('Gastos al cierre')
    expect(screen.getByTestId('cash-lines')).toHaveTextContent('25,00')
    await press('Escape')
    expect(screen.getByTestId('cash-counted')).toHaveTextContent('300')
  })

  it('si la confirmación falla se queda en el asistente con el error en español', async () => {
    fake.state = pendingState()
    fake.forced.set(`POST /api/cash-sessions/${cashSession().id}/closing`, () => error(400, 'CASH_REMAINING_NEGATIVE'))
    await openPos()
    await press('Tab Enter Enter 0 Enter Enter Enter Enter Enter Enter Enter Enter')
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('El restante no puede quedar negativo')
    fake.forced.clear()
    await press('Enter')
    expect(screen.getByTestId('cash-closed')).toBeInTheDocument()
    expect(new Set(fake.posts('/closing').map(p => p.body.clientId)).size).toBe(1)
  })

  it('escritorio sin conexión: queda encolado y lo dice', async () => {
    fake.desktop = true
    fake.queued = true
    fake.state = { ...pendingState(), pendingClosing: cashSession({ status: 'CLOSING', terminalKey: DEVICE, terminalKind: 'DESKTOP' }) }
    fake.figures.local = { offline: true, pendingCount: 2, snapshotAt: null, incomplete: true }
    await openPos()
    await press('Tab Enter')
    expect(dialog()).toHaveTextContent('Sin conexión: cifras estimadas en este equipo. Incluye 2 operaciones sin subir. Puede faltar')
    await press(`Enter ${digits(57000)} Enter Enter Enter Enter Enter Enter Enter Enter`)
    expect(screen.getByTestId('cash-closed')).toHaveTextContent('Quedó guardado en este equipo')
    expect(screen.getByTestId('cash-closed')).toHaveTextContent('Diferencia estimada')
    expect(fake.drafts.size).toBe(1) // lo borra el servidor local cuando el backend confirma
  })

  it('sin resumen se puede confirmar igual con un segundo Enter (el asiento lo calcula el servidor)', async () => {
    fake.state = pendingState()
    fake.forced.set(`GET /api/cash-sessions/${cashSession().id}/summary`, () => error(403, 'X', 'Error 403'))
    await openPos()
    await press('Tab Enter Enter 5 Enter Enter Enter Enter Enter')
    expect(dialog()).toHaveTextContent('La diferencia la calcula el servidor')
    await press('Enter')
    expect(fake.posts('/closing')).toHaveLength(0)
    await press('Enter')
    expect(closeBody()).toMatchObject({ countedCash: 5, posExpectedCash: null })
  })

  it('si el cierre deja de estar pendiente el asistente se cierra', async () => {
    fake.state = pendingState()
    await openPos()
    await press('Tab Enter')
    fake.state = { ...fake.state, pendingClosing: null }
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await flush()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Ese cierre ya no está pendiente.')).toBeInTheDocument()
  })
})

describe('control apagado', () => {
  it('TAB sigue abriendo el resumen del día de siempre, sin marca de caja', async () => {
    fake.config = { cash_control_enabled: 'false' }
    await openPos()
    expect(screen.queryByTestId('cash-badge')).not.toBeInTheDocument()
    await press('Tab')
    expect(title()).toBe('Resumen del día')
    expect(dialog()).toHaveTextContent('Ventas Cigarrillos')
    await press('Escape')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fake.calls.some(c => c.path.includes('cash-'))).toBe(false)
  })
})

describe('cierre a ciegas: el resumen no deja reconstruir el efectivo', () => {
  const FIGURES = {
    openingAmount: 12345, salesCount: 4, salesTotal: 87654,
    salesByGroup: { cash: 54321, transfer: 33333, credit: 0, other: 0 },
    salesByMethod: [
      { paymentMethodId: null, name: 'Efectivo', group: 'CASH' as const, color: 'green', amount: 54321 },
      { paymentMethodId: MP, name: 'Mercado Pago', group: 'TRANSFER' as const, color: 'sky', amount: 33333 },
      { paymentMethodId: 'fiado', name: 'Fiado', group: 'CREDIT' as const, color: null, amount: 777 },
    ],
    creditCollections: {
      cash: 1111, total: 3111,
      byMethod: [
        { paymentMethodId: null, name: 'Efectivo', group: 'CASH' as const, color: null, amount: 1111 },
        { paymentMethodId: MP, name: 'Mercado Pago', group: 'TRANSFER' as const, color: null, amount: 2000 },
      ],
    },
    expenses: {
      cash: 4444, transfer: 0, credit: 0, other: 0,
      items: [{ id: 'g1', description: 'Hielo', amount: 4444, paymentMethodId: null, group: 'CASH' as const, createdAt: '2026-11-21T12:00:00Z' }],
    },
    purchasesCash: 5555,
    purchases: [{ movementId: 'm1', description: 'Verdura', amount: 5555, createdAt: '2026-11-21T12:00:00Z' }],
  }
  const blindOn = () => {
    fake.figures = { ...fake.figures, ...FIGURES, showExpected: false, expectedCash: null }
    fake.config.cash_show_expected = 'false'
  }
  const text = () => dialog().textContent ?? ''
  const LEAKS = [/12\.345/, /87\.654/, /54\.321/, /3\.111/, /1\.111/, /4\.444/, /5\.555/, /20\.000/]

  it('TAB: oculta fondo, total, efectivo, cobros en efectivo, gastos, compras y apartados; deja medios que no son efectivo y avisa', async () => {
    blindOn()
    await openPos()
    expect(screen.getByTestId('cash-badge')).not.toHaveTextContent('Fondo')
    expect(screen.getByTestId('cash-badge')).toHaveTextContent('Caja abierta · desde')
    await press('Tab')
    const summary = screen.getByTestId('cash-summary')
    expect(summary).toHaveTextContent('Abierta desde')
    for (const leak of LEAKS) expect(text()).not.toMatch(leak)
    expect(summary).not.toHaveTextContent('Fondo')
    expect(summary).not.toHaveTextContent('Total ventas')
    expect(summary).not.toHaveTextContent('Ventas Efectivo')
    expect(screen.queryByTestId('cash-summary-expenses')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cash-funds')).not.toBeInTheDocument()
    expect(summary).not.toHaveTextContent('Compras con plata')
    expect(summary).not.toHaveTextContent('Hielo')
    expect(summary).not.toHaveTextContent('Verdura')
    expect(summary).toHaveTextContent('Ventas Mercado Pago')
    expect(summary).toHaveTextContent(/33\.333/)
    expect(summary).toHaveTextContent('Fiado (fiado)')
    expect(summary).toHaveTextContent('Cobros de crédito')
    expect(summary).toHaveTextContent(/2\.000/)
    expect(screen.getByTestId('cash-expected-hidden')).toHaveTextContent(
      'Cierre a ciegas: contá el efectivo del cajón. El resto se muestra después de contar.',
    )
  })

  it('TAB con el esperado visible: se muestra todo como siempre', async () => {
    fake.figures = { ...fake.figures, ...FIGURES, expectedCash: 57000 }
    await openPos()
    expect(screen.getByTestId('cash-badge')).toHaveTextContent('Fondo')
    await press('Tab')
    const summary = screen.getByTestId('cash-summary')
    expect(summary).toHaveTextContent(/Fondo .*12\.345,00/)
    for (const re of [/Total ventas \(4\)/, /87\.654/, /Ventas Efectivo/, /54\.321/, /3\.111/, /4\.444/, /Hielo/, /5\.555/, /Verdura/]) {
      expect(summary).toHaveTextContent(re)
    }
    expect(screen.getByTestId('cash-funds')).toBeInTheDocument()
    expect(screen.getByTestId('cash-expected')).toHaveTextContent('57.000,00')
    expect(screen.queryByTestId('cash-expected-hidden')).not.toBeInTheDocument()
  })

  it('asistente: el primer paso, gastos, compras y retiros no filtran nada hasta ver la confirmación', async () => {
    blindOn()
    await openPos()
    await press('Tab f Enter')
    expect(title()).toContain('Resumen del sistema')
    for (const leak of LEAKS) expect(text()).not.toMatch(leak)
    expect(screen.getByTestId('cash-expected-hidden')).toHaveTextContent('contá el efectivo del cajón')
    expect(screen.getByTestId('cash-summary')).not.toHaveTextContent('Fondo')

    await press(`Enter ${digits(56500)} Enter`)
    expect(title()).toContain('Gastos al cierre')
    expect(screen.queryByTestId('cash-recorded')).not.toBeInTheDocument()
    expect(screen.getByTestId('cash-recorded-hidden')).toBeInTheDocument()
    for (const leak of LEAKS) expect(text()).not.toMatch(leak)

    await press('Enter')
    expect(title()).toContain('Compras')
    expect(screen.queryByTestId('cash-recorded')).not.toBeInTheDocument()
    expect(text()).not.toMatch(/Verdura|5\.555/)

    await press('Enter')
    expect(title()).toContain('Retiros')
    expect(text()).not.toContain('Sugerido')
    expect(text()).not.toMatch(/20\.000/)
    expect(text()).not.toContain('usar el sugerido')
    await press('Enter +') // fila de Cigarrillos: el sugerido no se puede usar a ciegas
    expect(screen.getAllByTestId('cash-withdrawal')[1]).toHaveTextContent('$ —')
  })

  it('tras ver la confirmación se ve todo: el resumen, lo ya registrado y lo sugerido', async () => {
    blindOn()
    await openPos()
    await press('Tab f Enter')
    await press(`Enter ${digits(56500)} Enter`)
    for (let i = 0; i < 20 && !screen.queryByTestId('cash-entry-preview'); i++) await press('Enter')
    expect(screen.getByTestId('cash-entry-preview')).toHaveTextContent(/12\.345/)
    expect(screen.getByTestId('cash-entry-preview')).toHaveTextContent(/87\.654/)
    await press('Escape Escape Escape Escape Escape Escape')
    expect(title()).toContain('Resumen del sistema')
    const summary = screen.getByTestId('cash-summary')
    expect(summary).toHaveTextContent(/Fondo .*12\.345/)
    for (const re of [/Total ventas \(4\)/, /87\.654/, /Ventas Efectivo/, /54\.321/, /3\.111/, /4\.444/, /Hielo/, /5\.555/, /Verdura/]) {
      expect(summary).toHaveTextContent(re)
    }
    expect(screen.getByTestId('cash-funds')).toBeInTheDocument()
    await press('Enter Enter')
    expect(title()).toContain('Gastos al cierre')
    expect(screen.getByTestId('cash-recorded')).toHaveTextContent('Hielo')
    await press('Enter Enter')
    expect(title()).toContain('Retiros')
    expect(text()).toContain('Sugerido')
    await press('Enter +')
    expect(screen.getAllByTestId('cash-withdrawal')[1]).toHaveTextContent(/20\.000/)
  })
})
