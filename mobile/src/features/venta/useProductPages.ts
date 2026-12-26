import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { Product } from '../../domain/types'
import { useCatalog } from '../../state/catalog'
import { localPage, mergePage, pagePath, type RawPage } from './productPages'

interface PagesState {
  items: Product[]
  hasMore: boolean
  total: number | null
  /** server: páginas del backend; local: sin conexión, de los productos guardados en el celular. */
  source: 'server' | 'local'
  loading: boolean
  error: string | null
}

const EMPTY: PagesState = { items: [], hasMore: false, total: null, source: 'server', loading: true, error: null }

/**
 * Lista de productos de a 60: pide la primera página y la siguiente cuando el usuario llega abajo. Sin conexión
 * sigue igual, de a 60, con los productos guardados en el celular.
 */
export function useProductPages(query: string) {
  const [state, setState] = useState<PagesState>(EMPTY)
  const stateRef = useRef(state)
  stateRef.current = state
  const page = useRef(0)
  const seq = useRef(0)
  const busy = useRef(false)

  const loadLocal = useCallback((q: string, pages: number, error: string | null = null) => {
    const r = localPage(useCatalog.getState().products, q, pages)
    page.current = pages
    setState({ ...r, source: 'local', loading: false, error })
  }, [])

  const fetchPage = useCallback(
    async (q: string, n: number, mine: number) => {
      busy.current = true
      const r = await api<RawPage>(pagePath(q, n), { timeoutMs: 12_000 })
      busy.current = false
      if (mine !== seq.current) return
      if (r.ok) {
        const base = n === 0 ? [] : stateRef.current.items
        const merged = mergePage(base, r.data ?? {})
        page.current = n + 1
        setState({ ...merged, source: 'server', loading: false, error: null })
        return
      }
      if (n === 0) {
        // Sin servidor: se usa lo guardado en el celular.
        loadLocal(q, 1, r.offline ? null : r.error)
      } else {
        setState(s => ({ ...s, loading: false, error: r.offline ? 'Sin conexión: no se pudo traer más' : r.error }))
      }
    },
    [loadLocal],
  )

  // Búsqueda nueva: se empieza de cero.
  useEffect(() => {
    const mine = ++seq.current
    page.current = 0
    setState(s => ({ ...s, loading: true, error: null }))
    const t = setTimeout(() => void fetchPage(query, 0, mine), query ? 300 : 0)
    return () => clearTimeout(t)
  }, [query, fetchPage])

  const loadMore = useCallback(() => {
    const s = stateRef.current
    if (!s.hasMore || s.loading || busy.current) return
    if (s.source === 'local') {
      loadLocal(query, page.current + 1)
      return
    }
    setState(x => ({ ...x, loading: true, error: null }))
    void fetchPage(query, page.current, seq.current)
  }, [query, fetchPage, loadLocal])

  const reload = useCallback(() => {
    const mine = ++seq.current
    page.current = 0
    setState(s => ({ ...s, loading: true, error: null }))
    void fetchPage(query, 0, mine)
  }, [query, fetchPage])

  return { ...state, loadMore, reload }
}
