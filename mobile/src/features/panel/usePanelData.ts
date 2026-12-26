import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import { parseOverview, type PanelData, type Period } from '../../domain/dashboard'
import { prefGet, prefSet } from '../../native/prefs'
import { useSession } from '../../state/session'

interface Cached {
  data: PanelData
  at: string // ISO
}

const cacheKey = (tenantId: string, p: Period) => `panel.cache.${tenantId}.${p.start}.${p.end}`

/**
 * Datos del panel para un período. Muestra primero lo último guardado en el celular y después lo que trae el
 * servidor. Sin conexión se queda con lo guardado y dice de cuándo es.
 */
export function usePanelData(period: Period) {
  const tenantId = useSession(s => s.user?.tenantId ?? '')
  const [data, setData] = useState<PanelData | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    setError(null)
    const key = cacheKey(tenantId, period)
    const cached = await prefGet<Cached>(key)
    if (mine !== seq.current) return
    if (cached) {
      setData(cached.data)
      setAt(cached.at)
    } else {
      setData(null)
      setAt(null)
    }
    const q = new URLSearchParams({
      startDate: period.start,
      endDate: period.end,
      previousStartDate: period.previousStart,
      previousEndDate: period.previousEnd,
    })
    const r = await api<unknown>(`/api/dashboard/overview?${q}`)
    if (mine !== seq.current) return
    setLoading(false)
    if (r.ok) {
      const fresh = parseOverview(r.data)
      const now = new Date().toISOString()
      setData(fresh)
      setAt(now)
      setOffline(false)
      await prefSet(key, { data: fresh, at: now } satisfies Cached)
    } else {
      setOffline(!!r.offline)
      setError(r.offline ? null : r.error)
    }
  }, [tenantId, period])

  useEffect(() => {
    void load()
  }, [load])

  return { data, at, loading, error, offline, reload: load }
}
