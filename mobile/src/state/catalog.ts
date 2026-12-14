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
