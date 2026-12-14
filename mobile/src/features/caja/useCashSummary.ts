import { useCallback, useEffect, useRef, useState } from 'react'
import { mergeLocalSummary, queuedMovements, summaryCatalog } from '../../domain/cash/localSummary'
import type { CashSession, CashSummary } from '../../domain/cash/types'
import { prefGet, prefSet } from '../../native/prefs'
import { outbox } from '../../outbox'
import { useCatalog } from '../../state/catalog'
import { loadCashCatalog, summaryCacheKey, useCashSession } from '../../state/cashSession'
import { hasPermission } from '../../state/session'
import { cashError } from '../../domain/cash/cashErrors'
import { fetchCashSummary } from './cashApi'

interface Snapshot {
  requestedAt: string
  summary: CashSummary
}

const isSummary = (v: unknown): v is CashSummary => {
  const s = v as Partial<CashSummary> | null
  return !!s && typeof s === 'object' && !!s.session && !!s.salesByGroup && !!s.creditCollections && !!s.expenses
    && Array.isArray(s.setAsides) && Array.isArray(s.salesByMethod)
}

export type SummaryStatus = 'loading' | 'ready' | 'failed'

/**
 * Resumen de una caja: el del backend + lo que sigue en la cola del celular para esa caja. Sin conexión (o si el backend
 * todavía no conoce una caja abierta acá) se arma con el último resumen guardado —o desde cero— y la cola.
 */
export function useCashSummary(session: CashSession | null) {
  const [summary, setSummary] = useState<CashSummary | null>(null)
  const [status, setStatus] = useState<SummaryStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const sessionRef = useRef(session)
  sessionRef.current = session
  const seq = useRef(0)
  const sessionId = session?.id ?? null

  const load = useCallback(async () => {
    const current = sessionRef.current
    if (!current) {
      setSummary(null)
      return
    }
    const mine = ++seq.current
    setStatus(s => (s === 'ready' ? s : 'loading'))
    const requestedAt = new Date().toISOString()
    const r = await fetchCashSummary(current.id)
    const { methods, rules } = await loadCashCatalog(false)
    const items = (await outbox.items()).filter(s => !s.rejected).map(s => s.item)
    const catalog = summaryCatalog(
      methods.map(m => ({ id: m.id, name: m.name, kind: m.kind, color: m.color ?? null })),
      useCatalog.getState().products,
      rules,
    )
    const merge = (base: CashSummary | null, offline: boolean, snapshotAt: string | null) =>
      mergeLocalSummary({
        base, session: current, movements: queuedMovements(items, current.id), catalog, offline, snapshotAt,
        showExpected: useCashSession.getState().config.showExpected, canSeeAll: hasPermission('CAJAS_VER'),
      })
    if (mine !== seq.current) return

    if (r.ok && isSummary(r.data)) {
      await prefSet(summaryCacheKey(current.id), { requestedAt, summary: r.data } satisfies Snapshot)
      setSummary(merge(r.data, false, requestedAt))
      setStatus('ready')
      setError(null)
      return
    }
    // 404 de una caja que se abrió acá y todavía no subió, o sin conexión: cálculo local.
    if (!r.ok && (r.offline || r.status === 404 || r.status >= 500)) {
      const snapshot = await prefGet<Snapshot>(summaryCacheKey(current.id))
      const base = snapshot && isSummary(snapshot.summary) ? snapshot.summary : null
      if (mine !== seq.current) return
      setSummary(merge(base, true, snapshot?.requestedAt ?? null))
      setStatus('ready')
      setError(null)
      return
    }
    setStatus('failed')
    setError(r.ok ? 'No se pudo cargar el resumen de la caja.' : cashError(r, 'No se pudo cargar el resumen de la caja.'))
  }, [])

  useEffect(() => {
    setSummary(null)
    setStatus('loading')
    void load()
  }, [sessionId, load])

  // La cola cambió (una venta nueva o algo que se subió): se vuelve a calcular.
  useEffect(() => {
    if (!sessionId) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = outbox.subscribe(() => {
      clearTimeout(timer)
      timer = setTimeout(() => void load(), 800)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [sessionId, load])

  return { summary, status, error, reload: load }
}
