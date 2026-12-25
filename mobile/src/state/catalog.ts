import { create } from 'zustand'
import { api } from '../api/client'
import { transformProduct } from '../domain/catalog'
import type { Product } from '../domain/types'
import { prefGet, prefSet } from '../native/prefs'

/** Catálogo de la caja: se guarda en el celular para vender sin conexión y se refresca contra el backend. */
const CACHE_KEY = 'catalog.products'

interface CatalogState {
  products: Product[]
  loadedAt: number | null
  refreshing: boolean
  error: string | null
}

export const useCatalog = create<CatalogState>(() => ({ products: [], loadedAt: null, refreshing: false, error: null }))

export async function loadCatalogFromCache(): Promise<void> {
  const cached = await prefGet<{ products: Product[]; at: number }>(CACHE_KEY)
  if (cached?.products?.length) useCatalog.setState({ products: cached.products, loadedAt: cached.at })
}

export async function refreshCatalog(): Promise<boolean> {
  useCatalog.setState({ refreshing: true })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await api<any[]>('/api/products', { timeoutMs: 30_000 })
  if (!r.ok) {
    useCatalog.setState({ refreshing: false, error: r.error })
    return false
  }
  const products = (r.data ?? []).map(transformProduct)
  const at = Date.now()
  useCatalog.setState({ products, loadedAt: at, refreshing: false, error: null })
  await prefSet(CACHE_KEY, { products, at })
  return true
}

/** Pone o reemplaza un producto en el catálogo del celular (por id) y guarda el caché. */
export async function upsertProduct(product: Product): Promise<void> {
  const current = useCatalog.getState().products
  const i = current.findIndex(p => p.id === product.id)
  const products = i >= 0 ? current.map((p, j) => (j === i ? product : p)) : [...current, product]
  const at = useCatalog.getState().loadedAt ?? Date.now()
  useCatalog.setState({ products })
  await prefSet(CACHE_KEY, { products, at })
}

/**
 * Busca en el servidor un código que no está en el celular (por ejemplo, un producto cargado recién en la web).
 * Si existe, lo suma al catálogo del celular. Devuelve el producto, o null si no existe o no hay conexión.
 */
export async function fetchProductByCode(code: string): Promise<Product | null> {
  const c = code.trim()
  if (!c) return null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await api<any>(`/api/products/${encodeURIComponent(c)}`, { timeoutMs: 8_000 })
  if (!r.ok || !r.data) return null
  const product = transformProduct(r.data)
  await upsertProduct(product)
  return product
}
