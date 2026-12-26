import { searchProducts, transformProduct } from '../../domain/catalog'
import type { Product } from '../../domain/types'

/** Cuántos productos trae cada página de la lista. */
export const PAGE_SIZE = 60

/** Ruta de una página de GET /api/products/page. Sin búsqueda, por nombre; con búsqueda, por relevancia. */
export function pagePath(query: string, page: number): string {
  const p = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE) })
  const q = query.trim()
  if (q) p.set('q', q)
  else p.set('sort', 'name,asc')
  return `/api/products/page?${p}`
}

export interface RawPage {
  content?: unknown[]
  page?: number
  totalPages?: number
  totalElements?: number
}

/** Suma una página a lo ya mostrado, sin repetir productos (si alguien cargó uno nuevo en el medio, se corre la lista). */
export function mergePage(shown: Product[], raw: RawPage): { items: Product[]; hasMore: boolean; total: number | null } {
  const seen = new Set(shown.map(p => p.id))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const incoming = (raw.content ?? []).map(p => transformProduct(p as any)).filter(p => !seen.has(p.id))
  const page = raw.page ?? 0
  const totalPages = raw.totalPages ?? 0
  return {
    items: [...shown, ...incoming],
    hasMore: page + 1 < totalPages,
    total: typeof raw.totalElements === 'number' ? raw.totalElements : null,
  }
}

/** Sin conexión: la misma búsqueda sobre los productos guardados en el celular, de a una página. */
export function localPage(all: Product[], query: string, pages: number): { items: Product[]; hasMore: boolean; total: number } {
  const hits = searchProducts(all, query, Number.POSITIVE_INFINITY)
  const n = pages * PAGE_SIZE
  return { items: hits.slice(0, n), hasMore: hits.length > n, total: hits.length }
}
