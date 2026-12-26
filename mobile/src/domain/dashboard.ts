/** Panel del celular: períodos, comparación con el anterior y lectura de GET /api/dashboard/overview. */

export type PeriodKey = 'hoy' | '7d' | '30d' | 'otro'

export interface Period {
  key: PeriodKey
  start: string // YYYY-MM-DD, inclusive
  end: string
  previousStart: string
  previousEnd: string
}

const pad = (n: number) => String(n).padStart(2, '0')
/** Fecha local (la del celular) en YYYY-MM-DD. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseDay = (s: string): Date => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
const addDays = (s: string, n: number): string => {
  const d = parseDay(s)
  d.setDate(d.getDate() + n)
  return dayKey(d)
}
/** Días entre dos fechas, contando las dos puntas. */
export const daysBetween = (start: string, end: string): number =>
  Math.round((parseDay(end).getTime() - parseDay(start).getTime()) / 86_400_000) + 1

/** El período anterior tiene la misma cantidad de días y termina el día antes de que empiece este. */
export function makePeriod(key: PeriodKey, start: string, end: string): Period {
  const len = daysBetween(start, end)
  const previousEnd = addDays(start, -1)
  return { key, start, end, previousStart: addDays(previousEnd, -(len - 1)), previousEnd }
}

export function presetPeriod(key: Exclude<PeriodKey, 'otro'>, today: Date = new Date()): Period {
  const end = dayKey(today)
  const len = key === 'hoy' ? 1 : key === '7d' ? 7 : 30
  return makePeriod(key, addDays(end, -(len - 1)), end)
}

/** Cambio porcentual contra el período anterior; null si no hay con qué comparar. */
export function percentChange(now: number, before: number | null | undefined): number | null {
  if (before === null || before === undefined) return null
  if (before === 0) return now === 0 ? 0 : null
  return Math.round(((now - before) / Math.abs(before)) * 100)
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : 0
}
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

export interface PanelTotals {
  sales: number
  transactions: number
  averageTicket: number
  profit: number
}
export interface PanelDay {
  date: string
  sales: number
}
export interface PanelMethod {
  name: string
  color: string | null
  amount: number
}
export interface PanelSale {
  id: number
  total: number
  createdAt: string
  credit: boolean
  methods: string
  items: number
}
export interface PanelData {
  totals: PanelTotals
  previous: PanelTotals | null
  days: PanelDay[]
  methods: PanelMethod[]
  /** null si el usuario no tiene permiso de ver ventas. */
  recentSales: PanelSale[] | null
}

function totals(stats: unknown): PanelTotals {
  const s = obj(obj(stats).sales)
  return {
    sales: num(s.total),
    transactions: num(s.transactions),
    averageTicket: num(s.averageTicket),
    profit: num(obj(obj(stats).profit).total),
  }
}

/** Convierte la respuesta del backend en lo que pinta la pantalla. Tolera secciones que faltan. */
export function parseOverview(raw: unknown): PanelData {
  const r = obj(raw)
  const salesSection = obj(obj(r.stats).sales)
  const methods = (Array.isArray(salesSection.byPaymentMethod) ? salesSection.byPaymentMethod : [])
    .map(m => {
      const o = obj(m)
      return { name: String(o.name ?? 'Otro'), color: typeof o.color === 'string' ? o.color : null, amount: num(o.amount) }
    })
    .filter(m => m.amount > 0)
    .sort((a, b) => b.amount - a.amount)
  const days = (Array.isArray(r.dailySeries) ? r.dailySeries : []).map(d => {
    const o = obj(d)
    return { date: String(o.date ?? ''), sales: num(o.sales) }
  })
  const recentSales = Array.isArray(r.recentSales)
    ? r.recentSales.map(x => {
        const o = obj(x)
        const pays = Array.isArray(o.payments) ? o.payments.map(p => String(obj(p).name ?? '')).filter(Boolean) : []
        const credit = num(o.creditAmount) > 0
        return {
          id: num(o.id),
          total: num(o.total),
          createdAt: String(o.createdAt ?? ''),
          credit,
          methods: [...new Set(pays)].join(' + ') || (credit ? 'Fiado' : ''),
          items: Array.isArray(o.items) ? o.items.length : 0,
        }
      })
    : null
  return {
    totals: totals(r.stats),
    previous: r.previousStats ? totals(r.previousStats) : null,
    days,
    methods,
    recentSales,
  }
}
