import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { formatMoney } from '../../domain/money'
import { paymentColor } from '../../domain/paymentMethods'
import { prefGet, prefSet } from '../../native/prefs'
import { useSession } from '../../state/session'
import { fetchDailySummary, type DailySummary } from './cashApi'
import { Card, Figure, Notice, Row } from './parts'

const cacheKey = (userId: string) => `caja.daily.${userId}`

interface Cached {
  at: number
  day: string
  summary: DailySummary
}

const today = () => new Date().toDateString()

/**
 * «Ventas de hoy»: resumen del día del usuario (`GET /api/dashboard/daily-summary?byUser=true`), como el TAB del POS
 * cuando no hay control de caja. Sin conexión muestra lo último de hoy que se pudo leer.
 */
export function DailySummaryCard({ refreshKey }: { refreshKey?: unknown }) {
  const userId = useSession(s => s.user?.id ?? null)
  const [data, setData] = useState<Cached | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    const r = await fetchDailySummary()
    if (r.ok && r.data) {
      const fresh: Cached = { at: Date.now(), day: today(), summary: r.data }
      setData(fresh)
      setError(null)
      await prefSet(cacheKey(userId), fresh)
    } else {
      const cached = await prefGet<Cached>(cacheKey(userId))
      if (cached?.day === today()) setData(cached)
      setError(!r.ok && r.offline ? 'Sin conexión: se muestra lo último que se pudo leer.' : r.ok ? null : r.error)
    }
    setLoading(false)
  }, [userId])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const s = data?.summary
  const methods = (s?.paymentsByMethod ?? []).filter(p => p.kind !== 'CREDIT')
  const credit = s?.credit
  const issued = credit?.issued ?? s?.paymentsByMethod?.find(p => p.kind === 'CREDIT')?.amount ?? 0
  const collected = credit?.collected ?? 0

  return (
    <Card
      title={
        <span className="flex items-center justify-between">
          Ventas de hoy
          <button type="button" aria-label="Actualizar" onClick={() => void load()} className="p-1 text-slate-400 active:text-slate-600">
            <RefreshCw size={18} className={loading ? 'animate-spin' : undefined} />
          </button>
        </span>
      }
    >
      {error && <Notice tone={data ? 'warning' : 'error'}>{error}</Notice>}
      {!s && loading && <p className="py-4 text-center text-slate-500">Cargando…</p>}
      {s && (
        <div className="mt-2 flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Figure label={`Total ventas (${s.salesCount})`} value={formatMoney(s.totalAmount)} />
            {methods.length > 0
              ? methods.map(p => (
                <Figure
                  key={p.paymentMethodId}
                  label={p.name}
                  value={formatMoney(p.amount)}
                  color={paymentColor(p.color).bg}
                  note={p.generatesExpense && p.expenseRate ? `Neto ${formatMoney(p.netAmount ?? p.amount - (p.expenseAmount ?? 0))}` : null}
                />
              ))
              : (
                <>
                  <Figure label="Efectivo" value={formatMoney(s.totalCash)} />
                  <Figure label="Mercado Pago" value={formatMoney(s.totalMP)} />
                </>
              )}
          </div>
          <Row label="Gastos del día" value={formatMoney(s.totalExpenses)} tone="danger" />
          {(issued > 0 || collected > 0) && (
            <div className="border-t border-slate-100 pt-2">
              <p className="text-xs text-slate-500">Crédito (referencia: no suma a lo cobrado)</p>
              <Row label="Fiado hoy" value={formatMoney(issued)} />
              <Row label="Cobros de crédito" value={collected > 0 ? `−${formatMoney(collected)}` : formatMoney(0)} />
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
