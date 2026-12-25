import { isWeightLine } from '../../domain/cartLines'
import { buildSalePayments, sumPayments, type PaymentLine, type SalePaymentsPayload } from '../../domain/payments'
import { roundMoney } from '../../domain/quantity'
import type { CartItem } from '../../domain/types'
import type { OutboxItem } from '../../outbox/outbox'

/**
 * Lógica pura del cobro: checkout (ítems con promociones ya aplicadas) + pagos → venta de la cola (`SALE`).
 * Contrato: omero-backend `SyncBatchRequest.SalePayload` / `SaleItemPayload`. Mismo armado que el POS de escritorio
 * (`web/src/app/pos/hooks/useSales.ts` → `buildSalePayload`).
 */

export interface SalePayloadItem {
  /** Código del producto (así lo cargó el cajero). */
  productId: string
  /** Nombre que vio el cajero (snapshot). */
  productName: string
  /** Unidades enteras, o kg con hasta 3 decimales si `saleUnit` es KG. */
  quantity: number
  unitPrice: number
  total: number
  promotionId: string | null
  promotionName: string | null
  saleUnit: 'UNIT' | 'KG'
}

export interface SalePayload extends SalePaymentsPayload {
  items: SalePayloadItem[]
  change: number
  /** Caja abierta en este celular (ausente = venta sin caja; el backend la acepta). */
  cashSessionId?: string
  cashTerminalKey?: string
}

export interface CashSessionRef {
  id: string
  terminalKey: string
}

/** Lo que falta cobrar (nunca negativo). */
export function remainingAmount(total: number, lines: PaymentLine[]): number {
  return Math.max(0, roundMoney(total - sumPayments(lines)))
}

/**
 * Vuelto: lo que se recibió de más. Solo el efectivo da vuelto; si el excedente supera lo pagado en efectivo
 * (no debería pasar: los otros medios se topean a lo que falta) el vuelto se limita a ese efectivo.
 */
export function computeChange(total: number, lines: PaymentLine[]): number {
  const over = roundMoney(sumPayments(lines) - total)
  if (over <= 0) return 0
  const cash = lines.filter(l => l.kind === 'CASH').reduce((s, l) => s + l.amount, 0)
  return roundMoney(Math.min(over, cash))
}

/** La venta está cubierta (se puede cobrar). */
export const isCovered = (total: number, lines: PaymentLine[]): boolean => roundMoney(sumPayments(lines)) >= roundMoney(total)

/**
 * Ítems de la venta. Los de precio libre (código que empieza con '000') se agrupan en un único ítem '000', igual que
 * en el POS de escritorio.
 */
export function buildSaleItems(items: CartItem[]): SalePayloadItem[] {
  const free = items.filter(i => i.code.startsWith('000'))
  const regular = items.filter(i => !i.code.startsWith('000'))
  const aggregated: CartItem[] = [...regular]
  if (free.length > 0) {
    const amount = roundMoney(free.reduce((s, i) => s + (i.total || 0), 0))
    aggregated.push({ ...free[0], code: '000', quantity: free.length, price: amount, total: amount, saleUnit: 'UNIT' })
  }
  return aggregated.map(item => ({
    productId: item.code,
    productName: item.name,
    quantity: item.quantity,
    unitPrice: item.price,
    total: item.total,
    promotionId: item.promotionId || null,
    promotionName: item.promotionName || null,
    saleUnit: isWeightLine(item) ? 'KG' : 'UNIT',
  }))
}

/** Cuerpo `sale` del ítem de la cola. */
export function buildSalePayload(
  items: CartItem[],
  total: number,
  lines: PaymentLine[],
  cashSession?: CashSessionRef | null,
): SalePayload {
  return {
    items: buildSaleItems(items),
    ...buildSalePayments(lines),
    change: computeChange(total, lines),
    ...(cashSession ? { cashSessionId: cashSession.id, cashTerminalKey: cashSession.terminalKey } : {}),
  }
}

export interface SaleOutboxInput {
  clientId: string
  createdAt: Date
  sourceUserId?: string | null
  items: CartItem[]
  total: number
  lines: PaymentLine[]
  cashSession?: CashSessionRef | null
}

/** Ítem `SALE` para `outbox.enqueue` (idempotente por `clientId`). */
export function buildSaleOutboxItem(input: SaleOutboxInput): OutboxItem & { sale: SalePayload } {
  return {
    type: 'SALE',
    clientId: input.clientId,
    createdAt: input.createdAt.toISOString(),
    ...(input.sourceUserId ? { sourceUserId: input.sourceUserId } : {}),
    sale: buildSalePayload(input.items, input.total, input.lines, input.cashSession),
  }
}

// ── Efectivo ─────────────────────────────────────────────────────────────────

/** Billetes / montos redondos para los botones rápidos del efectivo. */
const ROUND_STEPS = [100, 500, 1000, 2000, 5000, 10_000, 20_000]

/** Botones rápidos: el importe justo y los siguientes montos redondos por encima (hasta `max` en total). */
export function quickCashAmounts(due: number, max = 4): number[] {
  const exact = roundMoney(due)
  if (exact <= 0) return []
  const rounds = new Set<number>()
  for (const step of ROUND_STEPS) {
    const r = Math.ceil(exact / step) * step
    if (r > exact) rounds.add(r)
  }
  return [exact, ...[...rounds].sort((a, b) => a - b)].slice(0, max)
}

// ── Teclado numérico ─────────────────────────────────────────────────────────

export type KeypadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '00' | ',' | 'back' | 'clear'

const MAX_INT_DIGITS = 9

/** Aplica una tecla al texto del importe ("1500", "1500,5"): hasta 2 decimales y 9 dígitos enteros. */
export function pressKey(text: string, key: KeypadKey): string {
  if (key === 'clear') return ''
  if (key === 'back') return text.slice(0, -1)
  const [int, dec] = text.split(',')
  if (key === ',') {
    if (dec !== undefined) return text
    return (int === '' ? '0' : int) + ','
  }
  if (dec !== undefined) {
    const next = (dec + key).slice(0, 2)
    return `${int},${next}`
  }
  if (int === '0' || int === '') {
    if (key === '00' || key === '0') return int === '' && key === '0' ? '0' : int
    return key
  }
  const next = int + key
  return next.length > MAX_INT_DIGITS ? text : next
}

/** Importe del texto del teclado (0 si está vacío). */
export function keypadAmount(text: string): number {
  if (!text) return 0
  const n = Number(text.replace(',', '.'))
  return Number.isFinite(n) ? roundMoney(n) : 0
}

/** Texto del teclado para un importe (para precargar "lo que falta"). */
export function amountToKeypad(amount: number): string {
  const r = roundMoney(amount)
  if (r <= 0) return ''
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace('.', ',')
}
