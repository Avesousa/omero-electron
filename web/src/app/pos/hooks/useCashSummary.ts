import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCashSummary } from '@/lib/cash/cashApi'
import type { CashSummary } from '@/lib/cash/types'

export interface CashSummaryState {
  /** Último resumen cargado de ESTA caja (se conserva mientras se recarga o si la recarga falla). */
  summary: CashSummary | null
  loading: boolean
  /** Error en español de la última carga, o null. */
  error: string | null
  reload: () => void
}

/** Resumen de una caja (`GET /api/cash-sessions/{id}/summary`). Con `sessionId` null no hace nada. */
export function useCashSummary(sessionId: string | null): CashSummaryState {
  const [data, setData] = useState<{ id: string; summary: CashSummary | null; error: string | null } | null>(null)
  const [loading, setLoading] = useState(false)
  const [version, setVersion] = useState(0)
  const sequence = useRef(0)

  const reload = useCallback(() => setVersion(v => v + 1), [])

  useEffect(() => {
    const mine = ++sequence.current
    if (!sessionId) {
      setData(null)
      setLoading(false)
      return
    }
    setLoading(true)
    void fetchCashSummary(sessionId).then(r => {
      if (mine !== sequence.current) return
      const valid = r.success && !!r.data?.session
      setData(previous => ({
        id: sessionId,
        summary: valid && r.success ? r.data : previous?.id === sessionId ? previous.summary : null,
        error: valid ? null : r.success ? 'No se pudo cargar el resumen de la caja.' : r.error,
      }))
      setLoading(false)
    })
    return () => {
      sequence.current++
    }
  }, [sessionId, version])

  const current = data && data.id === sessionId ? data : null
  return {
    summary: current?.summary ?? null,
    // Antes de que corra el efecto de una caja nueva ya se está "cargando".
    loading: !!sessionId && (loading || !current),
    error: current?.error ?? null,
    reload,
  }
}
