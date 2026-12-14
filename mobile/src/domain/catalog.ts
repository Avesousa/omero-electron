import { saleFormatOf, unitPriceOf } from './quantity'
import type { Product } from './types'

/** Producto del backend (GET /api/products) → producto de la caja. Misma regla que el POS de escritorio. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function transformProduct(p: any): Product {
  const saleFormat = saleFormatOf(p)
  return {
    id: String(p.id),
    name: p.name,
    code: p.code,
    barcode: p.barcode ?? undefined,
    price: Number(p.sellingPrice ?? 0),
    stock: Number(p.stock ?? 0),
    costPrice: p.costPrice,
    category: p.category,
    saleFormat,
    unitWeightKg: p.unitWeightKg ?? null,
    unitPrice: saleFormat === 'MIXED' ? (p.effectiveUnitPrice ?? unitPriceOf(p)) : null,
    scalePlu: p.scalePlu ?? null,
  }
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

/** Busca por código exacto, código de barras o id (lo que escanea o tipea el cajero). */
export function findByCode(products: Product[], code: string): Product | null {
  const c = code.trim()
  if (!c) return null
  return (
    products.find(p => p.code === c) ??
    products.find(p => p.barcode != null && String(p.barcode) === c) ??
    products.find(p => p.id === c) ??
    null
  )
}

/**
 * Búsqueda de la lista: todas las palabras tienen que aparecer en el nombre o el código (sin tildes ni mayúsculas).
 * Primero los que empiezan con el texto, después el resto, en orden alfabético.
 */
export function searchProducts(products: Product[], query: string, limit = 60): Product[] {
  const q = norm(query.trim())
  if (!q) return products.slice().sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
  const words = q.split(/\s+/)
  const hits = products.filter(p => {
    const hay = `${norm(p.name)} ${norm(p.code ?? '')} ${p.barcode ?? ''}`
    return words.every(w => hay.includes(w))
  })
  const starts = (p: Product) => norm(p.name).startsWith(q) || (p.code ?? '').startsWith(q)
  return hits.sort((a, b) => Number(starts(b)) - Number(starts(a)) || a.name.localeCompare(b.name)).slice(0, limit)
}
