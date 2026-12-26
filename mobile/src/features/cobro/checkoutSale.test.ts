import { describe, expect, it } from 'vitest'
import { FALLBACK_PAYMENT_METHODS, type PaymentMethod } from '../../domain/paymentMethods'
import { addPaymentLine, type PaymentLine } from '../../domain/payments'
import type { CartItem } from '../../domain/types'
import {
  amountToKeypad,
  buildSaleItems,
  buildSaleOutboxItem,
  buildSalePayload,
  computeChange,
  isCovered,
  keypadAmount,
  pressKey,
  quickCashAmounts,
  remainingAmount,
  type KeypadKey,
} from './checkoutSale'

const method = (over: Partial<PaymentMethod>): PaymentMethod => ({
  id: 'x',
  kind: 'CUSTOM',
  name: 'Otro',
  shortcutKey: 3,
  color: 'violet',
  sortOrder: 3,
  active: true,
  isDefault: false,
  generatesExpense: false,
  expenseRate: 0,
  expenseCategory: null,
  expenseDescription: null,
  deletable: true,
  ...over,
})

const CASH = method({ id: 'cash-1', kind: 'CASH', name: 'Efectivo', color: 'green' })
const MP = method({ id: 'mp-1', kind: 'MERCADOPAGO', name: 'MercadoPago', color: 'sky' })
const CARD = method({ id: 'card-1', kind: 'CUSTOM', name: 'Débito' })

const item = (over: Partial<CartItem>): CartItem => ({
  id: 'l1',
  code: '001',
  name: 'Yerba',
  price: 1000,
  quantity: 2,
  total: 2000,
  saleUnit: 'UNIT',
  ...over,
})

const pay = (...ps: Array<[PaymentMethod, number]>): PaymentLine[] =>
  ps.reduce<PaymentLine[]>((ls, [m, a]) => addPaymentLine(ls, m, a), [])

describe('vuelto y saldo', () => {
  it('efectivo justo: sin vuelto, cubierto', () => {
    const lines = pay([CASH, 2500])
    expect(computeChange(2500, lines)).toBe(0)
    expect(remainingAmount(2500, lines)).toBe(0)
    expect(isCovered(2500, lines)).toBe(true)
  })

  it('efectivo de más: vuelto = recibido − total', () => {
    const lines = pay([CASH, 5000])
    expect(computeChange(3210.5, lines)).toBe(1789.5)
    expect(remainingAmount(3210.5, lines)).toBe(0)
  })

  it('pago parcial: falta lo que resta y no está cubierto', () => {
    const lines = pay([CASH, 1000])
    expect(remainingAmount(2500, lines)).toBe(1500)
    expect(isCovered(2500, lines)).toBe(false)
    expect(computeChange(2500, lines)).toBe(0)
  })

  it('combinado: parte efectivo y el resto con otro medio', () => {
    const lines = pay([CASH, 1000], [CARD, 1500])
    expect(isCovered(2500, lines)).toBe(true)
    expect(computeChange(2500, lines)).toBe(0)
  })

  it('combinado con vuelto: el vuelto nunca supera el efectivo recibido', () => {
    // 2000 con débito + 2000 en efectivo para 3000 → vuelto 1000 (sale del efectivo).
    expect(computeChange(3000, pay([CARD, 2000], [CASH, 2000]))).toBe(1000)
    // Sin efectivo no hay vuelto aunque sobre.
    expect(computeChange(3000, pay([CARD, 3500]))).toBe(0)
  })

  it('redondea a centavos (sin errores de coma flotante)', () => {
    const lines = pay([CASH, 0.1], [CASH, 0.2])
    expect(remainingAmount(0.3, lines)).toBe(0)
    expect(isCovered(0.3, lines)).toBe(true)
  })
})

describe('buildSaleItems', () => {
  it('mapea código, nombre, unidad, promociones', () => {
    const items = buildSaleItems([
      item({}),
      item({ id: 'l2', code: '777', name: 'Queso', price: 8000, quantity: 0.35, total: 2800, saleUnit: 'KG' }),
      item({ id: 'l3', code: '002', name: 'Galletitas', price: 900, quantity: 3, total: 2400, promotionId: 'p1', promotionName: '3x2' }),
    ])
    expect(items).toEqual([
      { productId: '001', productName: 'Yerba', quantity: 2, unitPrice: 1000, total: 2000, promotionId: null, promotionName: null, saleUnit: 'UNIT' },
      { productId: '777', productName: 'Queso', quantity: 0.35, unitPrice: 8000, total: 2800, promotionId: null, promotionName: null, saleUnit: 'KG' },
      { productId: '002', productName: 'Galletitas', quantity: 3, unitPrice: 900, total: 2400, promotionId: 'p1', promotionName: '3x2', saleUnit: 'UNIT' },
    ])
  })

  it('agrupa los ítems de precio libre en un único 000', () => {
    const items = buildSaleItems([
      item({ id: 'a', code: '000-1', name: 'Varios', price: 150, quantity: 1, total: 150 }),
      item({}),
      item({ id: 'b', code: '000-2', name: 'Varios', price: 250.5, quantity: 1, total: 250.5 }),
    ])
    expect(items).toHaveLength(2)
    expect(items[1]).toMatchObject({ productId: '000', quantity: 2, unitPrice: 400.5, total: 400.5, saleUnit: 'UNIT' })
  })
})

describe('buildSalePayload / buildSaleOutboxItem', () => {
  const cart = [item({}), item({ id: 'l2', code: '002', name: 'Pan', price: 500, quantity: 1, total: 500 })]

  it('efectivo con vuelto: cashAmount = recibido, payments por medio y change', () => {
    const p = buildSalePayload(cart, 2500, pay([CASH, 3000]))
    expect(p.cashAmount).toBe(3000)
    expect(p.mpAmount).toBe(0)
    expect(p.payments).toEqual([{ paymentMethodId: 'cash-1', amount: 3000 }])
    expect(p.change).toBe(500)
    expect(p.cashSessionId).toBeUndefined()
  })

  it('combinado efectivo + MP', () => {
    const p = buildSalePayload(cart, 2500, pay([CASH, 1000], [MP, 1500]))
    expect(p.cashAmount).toBe(1000)
    expect(p.mpAmount).toBe(1500)
    expect(p.payments).toEqual([
      { paymentMethodId: 'cash-1', amount: 1000 },
      { paymentMethodId: 'mp-1', amount: 1500 },
    ])
    expect(p.change).toBe(0)
  })

  it('medios de respaldo (sin id real): solo viaja el formato viejo', () => {
    const [fbMp, fbCash] = FALLBACK_PAYMENT_METHODS
    const p = buildSalePayload(cart, 2500, pay([fbCash, 2000], [fbMp, 500]))
    expect(p.payments).toBeUndefined()
    expect(p.cashAmount).toBe(2000)
    expect(p.mpAmount).toBe(500)
  })

  it('sella la caja abierta', () => {
    const p = buildSalePayload(cart, 2500, pay([CASH, 2500]), { id: 'sess-1', terminalKey: 'term-1' })
    expect(p.cashSessionId).toBe('sess-1')
    expect(p.cashTerminalKey).toBe('term-1')
  })

  it('arma el ítem SALE de la cola', () => {
    const it = buildSaleOutboxItem({
      clientId: 'c-1',
      createdAt: new Date('2026-12-14T15:00:00.000Z'),
      sourceUserId: 'u-1',
      items: cart,
      total: 2500,
      lines: pay([CASH, 5000]),
      cashSession: { id: 's', terminalKey: 't' },
    })
    expect(it.type).toBe('SALE')
    expect(it.clientId).toBe('c-1')
    expect(it.createdAt).toBe('2026-12-14T15:00:00.000Z')
    expect(it.sourceUserId).toBe('u-1')
    expect(it.sale.items).toHaveLength(2)
    expect(it.sale.change).toBe(2500)
    expect(it.sale.cashSessionId).toBe('s')
  })

  it('sin usuario no manda sourceUserId', () => {
    const it = buildSaleOutboxItem({ clientId: 'c', createdAt: new Date(), items: cart, total: 2500, lines: pay([CASH, 2500]) })
    expect('sourceUserId' in it).toBe(false)
    expect('cashSessionId' in it.sale).toBe(false)
  })
})

describe('botones rápidos de efectivo', () => {
  it('justo y los siguientes montos redondos', () => {
    expect(quickCashAmounts(3210)).toEqual([3210, 3300, 3500, 4000])
    expect(quickCashAmounts(1500)).toEqual([1500, 2000, 5000, 10_000])
  })
  it('importe ya redondo: no repite el justo', () => {
    expect(quickCashAmounts(10_000)).toEqual([10_000, 20_000])
  })
  it('nada que cobrar: sin botones', () => {
    expect(quickCashAmounts(0)).toEqual([])
  })
})

describe('teclado', () => {
  const type = (keys: KeypadKey[], start = '') => keys.reduce((t, k) => pressKey(t, k), start)

  it('escribe enteros y decimales con coma (máx. 2)', () => {
    expect(type(['1', '5', '0', '0'])).toBe('1500')
    expect(type(['1', '2', ',', '5', '0', '9'])).toBe('12,50')
    expect(type([',', '5'])).toBe('0,5')
  })
  it('sin ceros a la izquierda y una sola coma', () => {
    expect(type(['0', '0', '7'])).toBe('7')
    expect(type(['1', ',', ','])).toBe('1,')
  })
  it('borra y limpia', () => {
    expect(type(['1', '2', 'back'])).toBe('1')
    expect(type(['1', '2', 'clear'])).toBe('')
  })
  it('limita a 9 dígitos enteros', () => {
    expect(type(['9', '9', '9', '9', '9', '9', '9', '9', '9', '9'])).toBe('999999999')
  })
  it('importe del texto y texto de un importe', () => {
    expect(keypadAmount('')).toBe(0)
    expect(keypadAmount('12,5')).toBe(12.5)
    expect(keypadAmount('1500')).toBe(1500)
    expect(amountToKeypad(1500)).toBe('1500')
    expect(amountToKeypad(12.5)).toBe('12,50')
    expect(amountToKeypad(0)).toBe('')
  })
})
