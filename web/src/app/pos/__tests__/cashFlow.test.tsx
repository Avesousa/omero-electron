/**
 * Control de caja en la pantalla del POS, con teclas reales: tecla I, apertura automática al escanear (sin frenar la
 * venta), la venta y el gasto llevan la caja, y con el control apagado todo se comporta como siempre. Solo se simula el
 * backend (fetch) y lo que no es de este flujo.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTerminalCache } from '@/lib/cash/terminal'
import * as session from '@/lib/sessionManager'
import { cashSession, error, FakeCash } from '../hooks/__tests__/cashFake'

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
let blocked = false
vi.mock('@/lib/useEntitlement', () => ({ useEntitlement: () => ({ blocked, refresh: vi.fn() }) }))
let permissions: string[]
const logout = vi.fn()
vi.mock('@/shared/contexts/auth', () => ({ useAuth: () => ({ logout, user: { id: 'u', tenantId: 't', permissions } }) }))
vi.mock('../components/ConnectionStatus', () => ({ ConnectionStatus: () => null }))
vi.mock('../components/UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../components/SubscriptionBlockedScreen', () => ({
  SubscriptionBlockedScreen: ({ isOpen, onLogout }: { isOpen: boolean; onLogout: () => void }) =>
    isOpen ? <button onClick={onLogout}>salir</button> : null,
}))
vi.mock('../../components/ThemeToggle', () => ({ ThemeToggle: () => null }))
vi.mock('../../components/OmeroLogo', () => ({ OmeroLogo: () => null }))

import POSPage from '../page'

const METHODS = [{ id: '00000000-0000-4000-8000-000000000901', kind: 'CASH', name: 'Efectivo', shortcutKey: 2, color: 'green', sortOrder: 1, active: true, isDefault: true }]
const PRODUCTS = [{ id: '1', code: '001', name: 'Coca 2L', sellingPrice: 1000, costPrice: 600, stock: 20, barcode: '7790001000019', saleFormat: 'UNIT' }]

let fake: FakeCash

beforeEach(() => {
  localStorage.clear()
  resetTerminalCache()
  blocked = false
  logout.mockClear()
  permissions = ['POS_CAJA_ABRIR', 'POS_CAJA_CERRAR']
  fake = new FakeCash()
  const cash = fake.handle.bind(fake)
  fake.handle = async (method, url, body) => {
    const ok = (data: unknown, status = 200) => ({ status, body: { success: true, data } })
    if (url === '/api/sales' && method === 'POST') return fake.forced.get('POST /api/sales')?.() ?? ok({ id: 1 }, 201)
    if (url === '/api/expenses' && method === 'POST') return ok({ id: 'e' }, 201)
    if (url === '/api/payment-methods/active') return ok(METHODS)
    if (url === '/api/products') return ok(PRODUCTS)
    if (url === '/api/promotions') return ok([])
    return cash(method, url, body)
  }
  fake.stubFetch()
  vi.spyOn(session, 'authHeaders').mockReturnValue({})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const CODES: Record<string, string> = { '+': 'NumpadAdd', '.': 'NumpadDecimal', i: 'KeyI' }
function press(keys: string) {
  for (const key of keys.split(' ')) {
    act(() => {
      fireEvent.keyDown(window, /^\d$/.test(key) ? { key, code: `Numpad${key}` } : { key, code: CODES[key] ?? key })
    })
  }
}
const flush = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)) })
async function openPos() {
  render(<POSPage />)
  await waitFor(() => expect(screen.getByTestId('pos-cart')).toBeInTheDocument())
  await flush()
}
const cart = () => screen.getByTestId('pos-cart')
const cashCalls = () => fake.calls.filter(c => c.path.includes('cash-') || c.path.includes('_local/terminal'))
const waitPost = (path: string) => waitFor(() => expect(fake.posts(path)).toHaveLength(1), { timeout: 4000 })

describe('tecla I', () => {
  it('muestra el fondo propuesto; Enter confirma sin mandar monto y avisa "Caja iniciada"', async () => {
    await openPos()
    expect(screen.getByText('Iniciar caja')).toBeInTheDocument() // en la guía de teclas
    press('i')
    await flush()
    expect(screen.getByRole('dialog')).toHaveTextContent('Iniciar caja')
    expect(screen.getByTestId('cash-opening-amount')).toHaveTextContent('250,00')
    press('Enter')
    await flush()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fake.posts('/api/cash-sessions')[0].body).toMatchObject({ kind: 'MANUAL' })
    expect(fake.posts('/api/cash-sessions')[0].body).not.toHaveProperty('openingAmount')
    expect(screen.getByText('Caja iniciada')).toBeInTheDocument()
  })

  it('se puede escribir otro monto; mientras el modal está abierto las teclas son suyas', async () => {
    await openPos()
    press('i')
    press('5 0 0 . 5 Backspace 7 Tab - c')
    expect(screen.getByTestId('cash-opening-amount')).toHaveTextContent('500,70')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    press('Enter')
    await flush()
    expect(fake.posts('/api/cash-sessions')[0].body.openingAmount).toBe(500.7)
  })

  it('un código escaneado dentro del modal no se acepta como fondo', async () => {
    await openPos()
    press('i 7 7 9 0 0 0 1 0 0 0 0 1 9 Enter')
    await flush()
    expect(screen.getByText(/Revisá el fondo inicial/)).toBeInTheDocument()
    expect(fake.posts('/api/cash-sessions')).toHaveLength(0)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    press('Escape')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('con cierre pendiente el fondo queda "a definir"', async () => {
    fake.state = { open: null, pendingClosing: cashSession({ status: 'CLOSING' }), suggestedOpeningAmount: null }
    await openPos()
    press('i')
    await flush()
    expect(screen.getByTestId('cash-opening-amount')).toHaveTextContent('A definir')
    expect(screen.getByRole('dialog')).toHaveTextContent('cierre pendiente de la caja del 21/11 08:12')
  })

  it('con la caja abierta solo avisa', async () => {
    fake.state.open = cashSession()
    await openPos()
    press('i')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('La caja ya está abierta')).toBeInTheDocument()
  })

  it('con algo escrito en el campo o con otro modal abierto no hace nada', async () => {
    await openPos()
    press('1 2 i')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    press('Backspace Backspace . i') // modal de gastos
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog')).toHaveTextContent('Registrar gasto')
  })

  it('sin permiso lo dice en español y no abre nada', async () => {
    permissions = []
    await openPos()
    press('i')
    expect(screen.getByText('No tenés permiso para iniciar la caja.')).toBeInTheDocument()
    press('0 0 1 +')
    await flush()
    expect(cashCalls()).toEqual([])
  })
})

describe('apertura automática', () => {
  it('al tipear un código se inicia la caja y el producto entra; la venta lleva la caja', async () => {
    await openPos()
    press('0 0 1 +')
    await flush()
    expect(cart()).toHaveTextContent('Coca 2L')
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
    expect(fake.posts('/api/cash-sessions')[0].body.kind).toBe('AUTO')
    expect(screen.getByText('Se inició la caja')).toBeInTheDocument()
    press('Enter 2 1 0 0 0 Enter')
    await waitPost('/api/sales')
    expect(fake.posts('/api/sales')[0].body.cashSessionId).toBe(fake.state.open!.id)
    expect(fake.posts('/api/sales')[0].body).not.toHaveProperty('cashTerminalKey') // web
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
  })

  it('al escanear un código de barras también', async () => {
    await openPos()
    press('7 7 9 0 0 0 1 0 0 0 0 1 9')
    await flush()
    expect(cart()).toHaveTextContent('Coca 2L')
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
  })

  it('con la apertura colgada el producto entra igual', async () => {
    fake.forced.set('POST /api/cash-sessions', () => new Promise(() => {}))
    await openPos()
    press('0 0 1 +')
    await flush()
    expect(cart()).toHaveTextContent('Coca 2L')
  })

  it('con la apertura fallida la venta sale sin caja', async () => {
    fake.forced.set('POST /api/cash-sessions', () => error(500, 'X'))
    await openPos()
    press('0 0 1 +')
    await flush()
    expect(screen.getByText('No se pudo iniciar la caja. Podés seguir vendiendo.')).toBeInTheDocument()
    press('Enter 2 1 0 0 0 Enter')
    await waitPost('/api/sales')
    expect(fake.posts('/api/sales')[0].body).not.toHaveProperty('cashSessionId')
  })

  it('escritorio: venta y gasto llevan caja y terminal', async () => {
    fake.desktop = true
    await openPos()
    press('. 5 0 Enter') // gasto sin caja abierta: la inicia
    await waitPost('/api/expenses')
    expect(fake.posts('/api/expenses')[0].body).toMatchObject({ amount: 50, cashSessionId: fake.state.open!.id, cashTerminalKey: expect.any(String) })
  })
})

describe('cerrar sesión con un cierre pendiente', () => {
  beforeEach(() => {
    blocked = true
    fake.state = { open: null, pendingClosing: cashSession({ status: 'CLOSING' }), suggestedOpeningAmount: null }
  })

  it.each([[false, 0], [true, 1]])('pregunta antes (respuesta %s)', async (answer, times) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(answer)
    await openPos()
    fireEvent.click(screen.getByText('salir'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('cierre de caja pendiente'))
    expect(logout).toHaveBeenCalledTimes(times)
  })
})

describe('control apagado: igual que siempre', () => {
  beforeEach(() => { fake.config = { cash_control_enabled: 'false' } })

  it('sin tecla I, sin requests de caja y la venta con el cuerpo de siempre', async () => {
    await openPos()
    expect(screen.queryByText('Iniciar caja')).not.toBeInTheDocument()
    press('i')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    press('0 0 1 + Enter 2 1 0 0 0 Enter')
    await waitPost('/api/sales')
    expect(Object.keys(fake.posts('/api/sales')[0].body).sort()).toEqual(['cashAmount', 'change', 'items', 'mpAmount', 'payments'])
    expect(cashCalls()).toEqual([])
    expect(fake.calls.filter(c => c.path.includes('/config/cash_')).map(c => c.path)).toEqual(['/api/business/config/cash_control_enabled'])
  })
})
