/**
 * Resumen de una caja en el celular: lo último que informó el backend (o uno vacío) + lo que sigue en la cola del
 * celular para esa caja (ventas, gastos y cobros todavía sin subir). Mismo criterio que el servidor local del POS de
 * escritorio (`web/src/lib/outbox/cash-summary.ts`). Es una ESTIMACIÓN: el backend recalcula todo al cerrar. Puro.
 */
import { applyMovements, emptySummary, expectedFromSummary, type LocalMovement, type SummaryCatalog, type SummaryMethod, type SummaryProduct } from './summary'
import type { CashSession, CashSummary, SetAsideRule } from './types'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Ítem de la cola (forma mínima). */
export interface QueuedItem {
  type: string
  clientId: string
  createdAt: string
  sale?: unknown
  expense?: unknown
  creditCollection?: unknown
}

const PAYLOAD_OF = { SALE: 'sale', EXPENSE: 'expense', CREDIT_COLLECTION: 'creditCollection' } as const

/** Ventas, gastos y cobros encolados que nombran a la caja `sessionId`. */
export function queuedMovements(items: readonly QueuedItem[], sessionId: string): LocalMovement[] {
  const id = sessionId.toLowerCase()
  return items.flatMap(item => {
    if (!(item.type in PAYLOAD_OF)) return []
    const type = item.type as keyof typeof PAYLOAD_OF
    const payload = item[PAYLOAD_OF[type]]
    if (!isObj(payload) || typeof payload.cashSessionId !== 'string' || payload.cashSessionId.toLowerCase() !== id) return []
    return [{ type, clientId: item.clientId, createdAt: item.createdAt, payload }]
  })
}

/** Producto del catálogo del celular, tal como lo usa el cálculo de apartados. */
export interface CatalogProductLike {
  code: string
  costPrice?: number
  category?: unknown
  categoryId?: unknown
}

export function summaryCatalog(
  methods: readonly SummaryMethod[],
  products: readonly CatalogProductLike[],
  rules: SetAsideRule[] | null,
): SummaryCatalog {
  const byCode = new Map(products.map(p => [p.code, p]))
  return {
    methods: [...methods],
    rules,
    product: (code): SummaryProduct | null => {
      const p = byCode.get(code)
      if (!p) return null
      const category = isObj(p.category) ? p.category : null
      const categoryId = typeof p.categoryId === 'string' ? p.categoryId : typeof category?.id === 'string' ? category.id : null
      return {
        categoryId,
        businessId: typeof category?.businessId === 'string' ? category.businessId : null,
        costPrice: typeof p.costPrice === 'number' ? p.costPrice : 0,
      }
    },
  }
}

export interface MergeInput {
  /** Último resumen del backend para esta caja; null = no hay (se parte de cero). */
  base: CashSummary | null
  /** La caja según el estado local (lo encolado manda). */
  session: CashSession
  movements: LocalMovement[]
  catalog: SummaryCatalog
  /** El resumen del backend no se pudo pedir ahora. */
  offline: boolean
  /** Cuándo se pidió `base`. */
  snapshotAt: string | null
  /** `cash_show_expected` (para un resumen armado de cero). */
  showExpected: boolean
  /** El usuario tiene `CAJAS_VER`: ve el esperado aunque el cierre sea a ciegas. */
  canSeeAll: boolean
}

export function mergeLocalSummary(m: MergeInput): CashSummary {
  const base = m.base ?? { ...emptySummary(m.session, m.showExpected), controlEnabled: true }
  const summary = m.movements.length ? applyMovements(base, m.movements, m.catalog) : (JSON.parse(JSON.stringify(base)) as CashSummary)
  let recompute = m.movements.length > 0 || m.offline || !m.base
  summary.session = { ...summary.session, status: m.session.status, cutAt: m.session.cutAt ?? summary.session.cutAt }
  // El fondo "a definir" se completa acá cuando se confirma sin conexión el cierre anterior.
  if (m.session.openingAmount !== null && summary.openingAmount === null) {
    summary.openingAmount = m.session.openingAmount
    summary.session.openingAmount = m.session.openingAmount
    recompute = true
  }
  if (recompute) {
    // Cierre a ciegas: el esperado solo se muestra si el backend lo mandó, o con CAJAS_VER.
    const visible = summary.showExpected || (m.base?.expectedCash !== null && m.base?.expectedCash !== undefined) || m.canSeeAll
    summary.expectedCash = visible ? expectedFromSummary(summary) : null
  }
  summary.local = {
    offline: m.offline,
    pendingCount: m.movements.length,
    snapshotAt: m.snapshotAt,
    // Sin resumen del backend puede faltar lo que se cargó desde otro lado.
    incomplete: !m.base,
  }
  return summary
}

/** «Sin conexión: cifras estimadas…» o null si las cifras son las del backend sin nada pendiente. */
export function localNotice(summary: CashSummary): string | null {
  const local = summary.local
  if (!local) return null
  const parts: string[] = []
  if (local.offline) parts.push('Sin conexión: cifras estimadas en este celular.')
  if (local.pendingCount > 0) parts.push(`Incluye ${local.pendingCount} ${local.pendingCount === 1 ? 'operación' : 'operaciones'} sin subir.`)
  if (local.incomplete && local.offline) parts.push('Puede faltar lo registrado fuera de este celular.')
  return parts.length ? parts.join(' ') : null
}
