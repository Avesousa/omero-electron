/**
 * Copia de la caja de escritorio (`omero-electron/web`, rama `feature/caja-apertura-cierre`): mantener sincronizados.
 *
 * Resumen de caja calculado en el POS: suma al resumen del backend (o a uno vacío) lo que está guardado en la caja y el
 * backend todavía no reflejó. Replica las reglas del backend con lo que el POS tiene:
 *
 *   - Ventas: el vuelto sale primero del efectivo y después de los demás medios que entran plata (nunca del crédito).
 *   - Gastos sin medio = efectivo. Compras DURING solo las conoce el backend (se cargan desde el admin).
 *   - Efectivo esperado: `cashMath` (§3). Todo en centavos.
 *   - Apartados: venta total, costo (costo actual del catálogo × cantidad en la unidad del stock) o % de la venta.
 *
 * Es una ESTIMACIÓN: el backend recalcula todo al confirmar el cierre. Puro (renderer y servidor local).
 */
import type { PaymentMethodKind } from '../paymentMethods'
import { expectedCash, fromCents, toCents } from './cashMath'
import type { CashSession, CashSummary, MethodAmount, PaymentGroup, SetAsideRule, SetAsideSuggestion } from './types'

/** Operación guardada en la caja, tal como viaja al backend. */
export interface LocalMovement {
  type: 'SALE' | 'EXPENSE' | 'CREDIT_COLLECTION'
  clientId: string
  createdAt: string
  payload: Record<string, unknown>
}

export interface SummaryMethod {
  id: string
  name: string
  kind: PaymentMethodKind
  color: string | null
}

export interface SummaryProduct {
  categoryId: string | null
  businessId: string | null
  costPrice: number
}

/** Lo que el POS sabe sin conexión (caché del catálogo). */
export interface SummaryCatalog {
  methods: SummaryMethod[]
  product: (code: string) => SummaryProduct | null
  /** null = no se conocen las reglas de apartados (los sugeridos no se pueden actualizar). */
  rules: SetAsideRule[] | null
}

const GROUP: Record<PaymentMethodKind, PaymentGroup> = { CASH: 'CASH', MERCADOPAGO: 'TRANSFER', CREDIT: 'CREDIT', CUSTOM: 'OTHER' }
const GROUP_KEY = { CASH: 'cash', TRANSFER: 'transfer', CREDIT: 'credit', OTHER: 'other' } as const
const KIND_NAME: Record<PaymentMethodKind, string> = { CASH: 'Efectivo', MERCADOPAGO: 'Mercado Pago', CREDIT: 'Crédito', CUSTOM: 'Otro medio' }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const add = (a: number, cents: number): number => fromCents(toCents(a) + cents)
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v.filter(x => x !== null && typeof x === 'object') as Record<string, unknown>[]) : []

export function emptySummary(session: CashSession, showExpected: boolean): CashSummary {
  return {
    session,
    controlEnabled: true,
    showExpected,
    openingAmount: session.openingAmount,
    salesCount: 0,
    salesTotal: 0,
    salesByGroup: { cash: 0, transfer: 0, credit: 0, other: 0 },
    salesByMethod: [],
    creditCollections: { cash: 0, total: 0, byMethod: [] },
    expenses: { cash: 0, transfer: 0, credit: 0, other: 0, items: [] },
    purchasesCash: 0,
    purchases: [],
    priorCashOut: 0,
    expectedCash: null,
    setAsides: [],
  }
}

/** Efectivo que debería haber en el cajón según el resumen; null con el fondo "a definir". */
export function expectedFromSummary(s: CashSummary): number | null {
  if (s.openingAmount === null) return null
  return expectedCash({
    opening: s.openingAmount,
    salesCash: s.salesByGroup.cash,
    creditCollectionsCash: s.creditCollections.cash,
    duringExpensesCash: s.expenses.cash,
    duringPurchasesCash: s.purchasesCash,
  })
}

interface Part {
  methodId: string | null
  kind: PaymentMethodKind
  cents: number
}

/** Pagos de una venta encolada, ya sin el vuelto. */
export function salePayments(payload: Record<string, unknown>, methods: SummaryMethod[]): Part[] {
  const byId = new Map(methods.map(m => [m.id.toLowerCase(), m]))
  const systemId = (kind: PaymentMethodKind) => methods.find(m => m.kind === kind)?.id ?? null
  const lines = list(payload.payments)
  let parts: Part[]
  if (lines.length > 0) {
    // Lo que no se reconoce en el catálogo se deduce de los totales efectivo / Mercado Pago que viajan en la venta.
    const left = { CASH: toCents(num(payload.cashAmount)), MERCADOPAGO: toCents(num(payload.mpAmount)) }
    const merged = new Map<string, Part & { known: boolean }>()
    for (const line of lines) {
      const id = String(line.paymentMethodId ?? '').toLowerCase()
      const cents = toCents(num(line.amount))
      const kind = byId.get(id)?.kind
      const previous = merged.get(id)
      if (previous) previous.cents += cents
      else merged.set(id, { methodId: id, kind: kind ?? 'CUSTOM', cents, known: !!kind })
    }
    for (const p of merged.values()) {
      if (p.known && (p.kind === 'CASH' || p.kind === 'MERCADOPAGO')) left[p.kind] -= p.cents
    }
    for (const p of merged.values()) {
      if (p.known) continue
      const match = (['CASH', 'MERCADOPAGO'] as const).find(k => p.cents > 0 && left[k] >= p.cents)
      if (match) {
        p.kind = match
        left[match] -= p.cents
      } else p.kind = payload.customerId ? 'CREDIT' : 'CUSTOM'
    }
    parts = [...merged.values()].map(({ methodId, kind, cents }) => ({ methodId, kind, cents }))
  } else {
    parts = [
      { methodId: systemId('CASH'), kind: 'CASH' as const, cents: toCents(num(payload.cashAmount)) },
      { methodId: systemId('MERCADOPAGO'), kind: 'MERCADOPAGO' as const, cents: toCents(num(payload.mpAmount)) },
    ].filter(p => p.cents > 0)
  }

  let change = toCents(num(payload.change))
  const takers = parts.filter(p => p.kind !== 'CREDIT').sort((a, b) => Number(a.kind !== 'CASH') - Number(b.kind !== 'CASH'))
  for (const p of takers) {
    if (change <= 0) break
    const take = Math.min(p.cents, change)
    p.cents -= take
    change -= take
  }
  return parts.filter(p => p.cents > 0)
}

function addByMethod(rows: MethodAmount[], part: Part, methods: SummaryMethod[]): void {
  const method = methods.find(m => m.id.toLowerCase() === part.methodId?.toLowerCase())
  const found = rows.find(r => (part.methodId
    ? r.paymentMethodId?.toLowerCase() === part.methodId.toLowerCase()
    : r.paymentMethodId === null && r.group === GROUP[part.kind]))
  if (found) found.amount = add(found.amount, part.cents)
  else {
    rows.push({
      paymentMethodId: part.methodId,
      name: method?.name ?? KIND_NAME[part.kind],
      group: GROUP[part.kind],
      color: method?.color ?? null,
      amount: fromCents(part.cents),
    })
  }
}

export function suggestedFor(s: Pick<SetAsideSuggestion, 'base' | 'percent' | 'saleTotal' | 'costTotal'>): number {
  if (s.base === 'SALE_TOTAL') return s.saleTotal
  if (s.base === 'COST') return s.costTotal
  return fromCents(toCents((s.saleTotal * (s.percent ?? 0)) / 100))
}

function addSetAsides(summary: CashSummary, item: Record<string, unknown>, catalog: SummaryCatalog): void {
  if (!catalog.rules) return
  const code = String(item.productId ?? '')
  const product = catalog.product(code)
  if (!product) return
  const total = num(item.total)
  // Precio libre: el costo es el precio cobrado (mismo criterio que el backend).
  const cost = code === '000' ? total : product.costPrice * num(item.stockQuantity ?? item.quantity)
  for (const rule of catalog.rules) {
    const matches = rule.scope === 'BUSINESS'
      ? !!rule.businessId && product.businessId === rule.businessId
      : !!rule.categoryId && product.categoryId === rule.categoryId
    const suggestion = matches ? summary.setAsides.find(s => s.ruleId === rule.id) : undefined
    if (!suggestion) continue
    suggestion.saleTotal = add(suggestion.saleTotal, toCents(total))
    suggestion.costTotal = add(suggestion.costTotal, toCents(cost))
    suggestion.suggestedAmount = suggestedFor(suggestion)
  }
}

/** Suma las operaciones al resumen (no modifica el original). El efectivo esperado lo fija quien llama. */
export function applyMovements(base: CashSummary, movements: readonly LocalMovement[], catalog: SummaryCatalog): CashSummary {
  const s = JSON.parse(JSON.stringify(base)) as CashSummary
  // Todas las reglas activas figuran, aunque todavía no tengan ventas.
  for (const rule of catalog.rules ?? []) {
    if (!rule.active || s.setAsides.some(x => x.ruleId === rule.id)) continue
    s.setAsides.push({
      ruleId: rule.id, name: rule.name, scope: rule.scope, base: rule.base, percent: rule.percent,
      showInSummary: rule.showInSummary, saleTotal: 0, costTotal: 0, suggestedAmount: 0,
    })
  }
  const kindOf = (id: unknown): PaymentMethodKind | undefined =>
    catalog.methods.find(m => m.id.toLowerCase() === String(id).toLowerCase())?.kind

  for (const m of movements) {
    const p = m.payload
    if (m.type === 'SALE') {
      const items = list(p.items)
      s.salesCount += 1
      s.salesTotal = add(s.salesTotal, items.reduce((sum, i) => sum + toCents(num(i.total)), 0))
      for (const part of salePayments(p, catalog.methods)) {
        const key = GROUP_KEY[GROUP[part.kind]]
        s.salesByGroup[key] = add(s.salesByGroup[key], part.cents)
        addByMethod(s.salesByMethod, part, catalog.methods)
      }
      for (const item of items) addSetAsides(s, item, catalog)
    } else if (m.type === 'EXPENSE') {
      const methodId = typeof p.paymentMethodId === 'string' ? p.paymentMethodId : null
      // Sin medio = efectivo. Un medio que no se conoce no se da por sacado del cajón.
      const group: PaymentGroup = methodId ? GROUP[kindOf(methodId) ?? 'CUSTOM'] : 'CASH'
      const cents = toCents(num(p.amount))
      const key = GROUP_KEY[group]
      s.expenses[key] = add(s.expenses[key], cents)
      if (group === 'CASH') s.priorCashOut = add(s.priorCashOut, cents)
      s.expenses.items.push({
        id: m.clientId, description: String(p.description ?? 'Gasto'), amount: fromCents(cents), paymentMethodId: methodId,
        group, createdAt: m.createdAt,
      })
    } else {
      for (const line of list(p.payments)) {
        const part: Part = {
          methodId: String(line.paymentMethodId ?? ''), kind: kindOf(line.paymentMethodId) ?? 'CUSTOM', cents: toCents(num(line.amount)),
        }
        s.creditCollections.total = add(s.creditCollections.total, part.cents)
        if (part.kind === 'CASH') s.creditCollections.cash = add(s.creditCollections.cash, part.cents)
        addByMethod(s.creditCollections.byMethod, part, catalog.methods)
      }
    }
  }
  return s
}
