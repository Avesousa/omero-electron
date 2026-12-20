import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney } from '@/lib/money'
import * as session from '@/lib/sessionManager'
import type { SalePayload } from '../hooks/useSales'
import POSPage from '../page'

vi.mock('../hooks/useMercadoPagoEvents', () => ({
  useMercadoPagoEvents: () => ({ sseConnected: false, mpConnected: false, lastPayment: null, clearLastPayment: vi.fn() }),
}))
vi.mock('../hooks/useMercadoPagoPolling', () => ({ useMercadoPagoPolling: () => ({ triggerPollingIfNeeded: vi.fn() }) }))
vi.mock('../hooks/useConnectionStatus', () => ({
  useConnectionStatus: () => ({ runtime: 'web', online: true, cache: null, check: vi.fn() }),
}))
vi.mock('../hooks/useOutboxStatus', () => ({
  useOutboxStatus: () => ({ counts: { pending: 0, review: 0, failed: 0 }, items: [], refresh: vi.fn() }),
}))
vi.mock('../hooks/useOfflineQueue', () => ({ useOfflineQueue: () => ({ legacyPending: 0 }) }))
vi.mock('../hooks/useUpdateAvailable', () => ({ useUpdateAvailable: () => null }))
vi.mock('@/lib/useEntitlement', () => ({ useEntitlement: () => ({ blocked: false, refresh: vi.fn() }) }))
vi.mock('@/shared/contexts/auth', () => ({
  useAuth: () => ({ user: { permissions: ['DESCUENTOS_VER'] }, logout: vi.fn() }),
}))
vi.mock('../components/ConnectionStatus', () => ({ ConnectionStatus: () => null }))
vi.mock('../../components/ThemeToggle', () => ({ ThemeToggle: () => null }))
vi.mock('../../components/OmeroLogo', () => ({ OmeroLogo: () => null }))

const products = [
  { id: '1', code: '001', name: 'Pancho', sellingPrice: 2000, stock: 20, saleFormat: 'UNIT', categoryId: 'comidas' },
  { id: '2', code: '002', name: 'Queso cremoso', sellingPrice: 10000, stock: 12.5, saleFormat: 'GRAMS', categoryId: 'quesos' },
]
const combo = {
  id: 'promo-panchos',
  name: 'Combo panchos',
  status: 'ACTIVE',
  type: 'VOLUME',
  applyMode: 'FULL_SETS',
  products: [{ productCode: '001', productName: 'Pancho', promotionalPrice: 1500, minQuantity: 2 }],
}
const cheeseDiscount = {
  id: 'discount-queso',
  name: '10% Fiambrería',
  status: 'ACTIVE',
  sortOrder: 0,
  percent: 10,
  effectiveCategoryIds: ['quesos'],
  businessIds: ['fiambreria'],
  categoryIds: [],
  combinableWithPromotions: false,
  combinableWithDiscounts: false,
  appliesToCredit: true,
}

let sales: SalePayload[]
let discounts: Array<typeof cheeseDiscount>

beforeEach(() => {
  localStorage.clear()
  sales = []
  discounts = [cheeseDiscount]
  vi.spyOn(session, 'authHeaders').mockReturnValue({})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input)
    const result = (data: unknown, status = 200) => Response.json({ success: true, data }, { status })
    if (url.endsWith('/api/products')) return result(products)
    if (url.endsWith('/api/promotions')) return result([combo])
    if (url.endsWith('/api/discounts')) return result(discounts)
    if (url.endsWith('/api/sales') && init?.method === 'POST') {
      sales.push(JSON.parse(String(init.body)))
      return result({ id: 1 }, 201)
    }
    return Response.json({ success: false, error: 'no existe' }, { status: 404 })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const keypad: Record<string, string> = { '+': 'NumpadAdd', '*': 'NumpadMultiply', '/': 'NumpadDivide', '-': 'NumpadSubtract', P: 'KeyP' }
function press(keys: string) {
  for (const key of keys.split(' ')) {
    fireEvent.keyDown(window, { key, code: /^\d$/.test(key) ? `Numpad${key}` : keypad[key] ?? key })
  }
}

async function openPos() {
  render(<POSPage />)
  await screen.findByTestId('pos-cart')
}

const cart = () => within(screen.getByTestId('pos-cart'))
const moneyText = (amount: number) => formatMoney(amount).replace(/\u00a0/g, ' ')
const expectTotal = (amount: number) => expect(screen.getByText(moneyText(amount))).toBeInTheDocument()

describe('POS: promos y descuentos en el cobro', () => {
  it('quita y restablece un combo, aplica el descuento por número y cobra los tramos exactos', async () => {
    await openPos()

    press('0 0 1 + * 4 +')
    expect(cart().getByText(/Combo panchos/)).toBeInTheDocument()
    expectTotal(6000)

    press('-')
    const removal = screen.getByRole('dialog')
    const promoRow = within(removal).getByText(/Combo panchos/).closest('.pos-line')
    const promoIndex = promoRow?.querySelector('.pos-line-idx')?.textContent?.trim()
    expect(promoIndex).toMatch(/^\d+$/)
    press(`${promoIndex} - Escape`)
    expect(cart().queryByText(/Combo panchos/)).not.toBeInTheDocument()
    expectTotal(8000)

    press('* 3 +')
    expect(cart().getByText(/Combo panchos/)).toBeInTheDocument()
    expectTotal(5000)

    press('0 0 2 + 1 Enter /')
    expect(screen.getByRole('dialog', { name: 'Descuentos' })).toBeInTheDocument()
    press('1 Enter')
    expect(cart().getByText(/10% Fiambrería/)).toBeInTheDocument()
    expectTotal(14000)

    press('Enter 2 1 4 0 0 0 Enter')
    await waitFor(() => expect(sales).toHaveLength(1))
    const { items, cashAmount } = sales[0]
    expect(cashAmount).toBe(14000)
    expect(items).toHaveLength(3)
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        productId: '001', quantity: 2, unitPrice: 1500, total: 3000,
        promotionId: 'promo-panchos', listPrice: 2000, stockQuantity: 2,
      }),
      expect.objectContaining({
        productId: '001', quantity: 1, unitPrice: 2000, total: 2000,
        promotionId: null, listPrice: 2000, stockQuantity: 1,
      }),
      expect.objectContaining({
        productId: '002', quantity: 1, saleUnit: 'KG', unitPrice: 9000, total: 9000,
        listPrice: 10000, stockQuantity: 1,
        discounts: [{ discountId: 'discount-queso', discountName: '10% Fiambrería', percent: 10, amount: 1000 }],
      }),
    ]))
    expect(items.reduce((total, item) => total + item.total, 0)).toBe(cashAmount)
  })

  it('reabre el buscador con P sin el texto anterior', async () => {
    await openPos()
    press('P')
    const search = screen.getByPlaceholderText(/Buscar por código/)
    fireEvent.change(search, { target: { value: 'pan' } })
    expect(screen.queryByText('Queso cremoso')).not.toBeInTheDocument()
    fireEvent.keyDown(search, { key: 'Escape' })
    press('P')
    expect(screen.getByPlaceholderText(/Buscar por código/)).toHaveValue('')
    expect(screen.getByText('Queso cremoso')).toBeInTheDocument()
  })

  it('elige un descuento de dos dígitos con el teclado', async () => {
    discounts = Array.from({ length: 12 }, (_, index) => ({
      ...cheeseDiscount,
      id: `discount-${index + 1}`,
      name: `Descuento ${index + 1}`,
      sortOrder: index,
    }))
    await openPos()
    press('0 0 2 + 1 Enter / 1 2 Enter')
    expect(cart().getByText('Descuento 12')).toBeInTheDocument()
    expectTotal(9000)
  })
})
