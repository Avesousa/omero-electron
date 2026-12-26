/**
 * Qué hacer con un código escaneado o tipeado, y los controles de stock. Lógica pura (sin React ni tiendas), con las
 * mismas reglas que el POS de escritorio.
 */
import { needsWeightEntry, stockInCart, toQuantityProduct } from '../../domain/cartLines'
import { findByCode } from '../../domain/catalog'
import { formatStock, roundKg } from '../../domain/quantity'
import { looksLikeScaleBarcode, type ScaleConfig } from '../../domain/scale'
import { resolveScaleScan } from '../../domain/scaleScan'
import type { CartItem, Product } from '../../domain/types'
import { FREE_PRICE_CODE } from './keypad'

export type CodeResolution =
  /** Código 000: producto de precio libre (hay que pedir el importe). */
  | { kind: 'free-price' }
  /** Producto por unidad: se agrega 1. */
  | { kind: 'product'; product: Product }
  /** Producto con peso: hay que pedir los kg (o las unidades). */
  | { kind: 'weight'; product: Product }
  /** Etiqueta de balanza lista para cobrar. */
  | { kind: 'scale-line'; product: Product; weightKg: number; labelTotal?: number }
  /** El producto existe pero no tiene stock (conviene refrescar el catálogo y reintentar). */
  | { kind: 'no-stock'; product: Product }
  | { kind: 'not-found'; code: string }
  | { kind: 'error'; message: string }

export const findByScalePlu = (products: Product[], plu: number): Product | null =>
  products.find(p => p.scalePlu != null && Number(p.scalePlu) === plu) ?? null

export function resolveCode(code: string, products: Product[], scale: ScaleConfig, cart: CartItem[]): CodeResolution {
  const c = code.trim()
  if (c === FREE_PRICE_CODE) return { kind: 'free-price' }
  const product = findByCode(products, c)
  if (product) {
    if (product.stock <= 0) return { kind: 'no-stock', product }
    return needsWeightEntry(product) ? { kind: 'weight', product } : { kind: 'product', product }
  }
  if (scale.enabled && looksLikeScaleBarcode(c)) {
    const scan = resolveScaleScan(c, scale, plu => findByScalePlu(products, plu), cart)
    if (scan.kind === 'error') return { kind: 'error', message: scan.message }
    if (scan.kind === 'line') return { kind: 'scale-line', product: scan.product, weightKg: scan.weightKg, labelTotal: scan.labelTotal }
  }
  return { kind: 'not-found', code: c }
}

/** Stock del producto que todavía no está en el carrito, en su unidad base (kg si lleva peso). */
export function availableStock(product: Product, cart: CartItem[], exceptLineId?: string): number {
  return roundKg(product.stock - stockInCart(cart, product.code, exceptLineId))
}

/** Lo que descuentan `units` unidades: en un producto por unidad y peso, sus kilos. */
export function stockForUnits(product: Product, units: number): number {
  return needsWeightEntry(product) ? roundKg(units * (product.unitWeightKg || 0)) : units
}

export function stockLabel(product: Product, quantity: number): string {
  return formatStock(toQuantityProduct(product), Math.max(0, quantity))
}

/**
 * Por qué no se pueden sumar `units` unidades (o dejar la línea en `units` si se pasa `exceptLineId`), o `null`.
 */
export function unitStockProblem(product: Product, cart: CartItem[], units: number, exceptLineId?: string): string | null {
  const available = availableStock(product, cart, exceptLineId)
  if (available >= stockForUnits(product, units)) return null
  return `Stock insuficiente de ${product.name}. Disponible: ${stockLabel(product, available)}`
}

/** Producto de precio libre (código 000): una línea propia por cada importe, como en el escritorio. */
export function freePriceProduct(price: number, now = Date.now()): Product {
  return {
    id: '0',
    code: `${FREE_PRICE_CODE}-${now}`,
    name: 'Precio libre',
    price,
    costPrice: price,
    stock: 9999,
    saleFormat: 'UNIT',
  }
}

/** Línea de precio libre (no está en el catálogo). */
export const isFreePriceLine = (item: CartItem): boolean => item.code.startsWith(`${FREE_PRICE_CODE}-`)
