/**
 * useSales.ts
 *
 * Crea la venta con UN solo intento contra `POST /api/sales`.
 *
 *   desktop → el Next local la guarda primero en el outbox SQLite y responde 201 `{ queued: true }` al instante;
 *             el envío al backend (con reintentos 30 s → 90 s → 270 s → 810 s) lo hace el sender del servidor local.
 *             Por eso acá NO hay reintentos ni cola en localStorage.
 *   web     → va directo al backend: si falla se muestra el error (no se encola nada).
 *
 * El costo NO se envía nunca: el backend lo resuelve al recibir la venta.
 */

import { useState } from 'react'
import type { Segment } from '@/lib/pricing'
import type { CartItem } from '../types'
import { apiFetch } from '@/lib/apiClient'
import { creditError } from '@/lib/creditErrors'
import type { QuantityUnit } from '@/lib/quantity'
import { isWeightLine, lineStockQuantity } from '../lib/cartLines'
import { buildSalePayments, type PaymentLine, type SalePaymentsPayload } from '../utils/payments'

export interface SalePayloadItem {
  productId: string
  productName: string
  /** Unidades, o kg (hasta 3 decimales) si `saleUnit` es KG. */
  quantity: number
  unitPrice: number
  total: number
  promotionId: string | null
  promotionName: string | null
  /** Unidad de `quantity` y `unitPrice`. */
  saleUnit: QuantityUnit
  /**
   * Lo que la línea descuenta del stock en la unidad base del producto (kg si lleva peso). Lo usa el POS de
   * escritorio para mostrar el stock con las ventas todavía sin sincronizar; el backend lo recalcula por su cuenta.
   */
  stockQuantity: number
  listPrice?: number
  discounts?: Segment['discounts']
  promotionUnitPrice?: number
  preDiscountTotal?: number
}

/**
 * `cashAmount`/`mpAmount` (formato viejo) y `payments` (por medio, formato nuevo) viajan juntos: el backend nuevo usa
 * `payments`; un backend anterior sigue leyendo efectivo/MP. Ver `buildSalePayments`.
 */
export interface SalePayload extends SalePaymentsPayload {
  items: SalePayloadItem[]
  change: number
  /** Cliente al que se le fía: solo viaja si algún pago es del medio Crédito. */
  customerId?: string
}

export type SaleResult =
  | { success: true; sale: unknown; queued: boolean }
  | { success: false; error: string }

/**
 * Arma el cuerpo de la venta. Los ítems de precio libre (código '000-xxx') se agrupan en un único ítem '000'.
 * Cada ítem lleva `productName` (snapshot: la venta sigue siendo legible aunque el producto se elimine después).
 */
export function buildSalePayload(items: CartItem[], payments: PaymentLine[], change: number, customerId?: string): SalePayload {
  const isFreePrice = (i: CartItem) => i.code === '000' || i.code.startsWith('000-')
  const freePriceItems = items.filter(isFreePrice)
  const regularItems = items.filter(i => !isFreePrice(i))

  const aggregated = [...regularItems]
  if (freePriceItems.length > 0) {
    const totalFreePriceAmount = freePriceItems.reduce((sum, i) => sum + (i.total || 0), 0)
    aggregated.push({
      ...freePriceItems[0],
      code: '000',
      quantity: freePriceItems.length,
      price: totalFreePriceAmount,
      total: totalFreePriceAmount,
    })
  }

  return {
    items: aggregated.map(item => ({
      productId: item.code,
      productName: item.name,
      quantity: item.quantity,
      unitPrice: item.price,
      total: item.total,
      promotionId: item.promotionId || null,
      promotionName: item.promotionName || null,
      saleUnit: isWeightLine(item) ? 'KG' : 'UNIT',
      stockQuantity: lineStockQuantity(item),
      ...('listPrice' in item && !isFreePrice(item) ? snapshotFields(item as Segment) : {}),
    })),
    ...buildSalePayments(payments),
    change,
    ...(customerId && payments.some(p => p.kind === 'CREDIT') ? { customerId } : {}),
  }
}

function snapshotFields(item: Segment) {
  return {
    listPrice: item.listPrice,
    discounts: item.discounts,
    ...(item.promotionUnitPrice != null ? { promotionUnitPrice: item.promotionUnitPrice } : {}),
    ...(item.preDiscountTotal != null ? { preDiscountTotal: item.preDiscountTotal } : {}),
  }
}

export const useSales = () => {
  const [isProcessing, setIsProcessing] = useState(false)

  const createSale = async (
    items: CartItem[],
    payments: PaymentLine[] = [],
    change: number = 0,
    /** Cliente de la venta: obligatorio si algún pago es del medio Crédito. */
    customerId?: string
  ): Promise<SaleResult> => {
    setIsProcessing(true)
    try {
      const result = await apiFetch<{ queued?: boolean } | null>('/api/sales', {
        method: 'POST',
        body: JSON.stringify(buildSalePayload(items, payments, change, customerId)),
      })
      if (result.success) {
        return { success: true, sale: result.data, queued: result.data?.queued === true }
      }
      // Los `code` estables del backend (crédito, medios de pago) se traducen a español; el resto pasa tal cual.
      return { success: false, error: creditError(result as { error?: string; code?: string }, result.error || 'Error al procesar la venta') }
    } catch {
      // fetch lanzó: el servidor (local o remoto) no respondió
      return { success: false, error: 'No se pudo conectar. La venta no se registró.' }
    } finally {
      setIsProcessing(false)
    }
  }

  return { createSale, isProcessing }
}
