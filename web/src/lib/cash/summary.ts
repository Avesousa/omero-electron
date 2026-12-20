/**
 * Resumen de caja calculado en el POS: suma al resumen del backend (o a uno vacío) lo que está guardado en la caja y el
 * backend todavía no reflejó. Replica las reglas del backend con lo que el POS tiene:
 *
 *   - Ventas: el vuelto sale primero del efectivo y después de los demás medios que entran plata (nunca del crédito).
 *   - Gastos sin medio = efectivo. Compras DURING solo las conoce el backend (se cargan desde el admin).
 *   - Efectivo esperado: `cashMath` (§3). Todo en centavos.
 *   - Fondos: el sugerido del backend más lo de las ventas pendientes, con la misma fórmula (`fundSuggestion`, fixture
 *     compartido). La línea se reparte entre los medios de su venta en proporción a lo que pagó cada uno; el crédito
 *     pendiente no cuenta como vendido ni como cobrado. Costo = costo actual del catálogo × cantidad en la unidad del stock.
 *
 * Es una ESTIMACIÓN: el backend recalcula todo al confirmar el cierre. Puro (renderer y servidor local).
 */
import type { PaymentMethodKind } from '@/shared/constants/paymentMethods'
import { expectedCash, fromCents, toCents } from './cashMath'
import { suggestForFund, type FundRow } from './fundSuggestion'
import type { CashFund, CashSession, CashSummary, FundSuggestion, MethodAmount, PaymentGroup } from './types'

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
  /** null = no se conocen los fondos (los sugeridos del backend no se pueden actualizar con lo pendiente). */
  funds: CashFund[] | null
}

const GROUP: Record<PaymentMethodKind, PaymentGroup> = { CASH: 'CASH', MERCADOPAGO: 'TRANSFER', CREDIT: 'CREDIT', CUSTOM: 'OTHER' }
const GROUP_KEY = { CASH: 'cash', TRANSFER: 'transfer', CREDIT: 'credit', OTHER: 'other' } as const
const KIND_NAME: Record<PaymentMethodKind, string> = { CASH: 'Efectivo', MERCADOPAGO: 'Mercado Pago', CREDIT: 'Crédito', CUSTOM: 'Otro medio' }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const add = (a: number, cents: number): number => fromCents(toCents(a) + cents)
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v.filter(x => x !== null && typeof x === 'object') as Record<string, unknown>[]) : []

export function emptySummary(session: CashSession, showExpected: boolean, fundsEnabled = false): CashSummary {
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
    fundsEnabled,
    funds: [],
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

/** Filas por (negocio, categoría, grupo de medio) que aporta una venta pendiente (ver `fundSuggestion`). */
export function fundRowsOfSale(payload: Record<string, unknown>, catalog: SummaryCatalog): FundRow[] {
  const items = list(payload.items)
  const totals = items.map(i => Math.max(toCents(num(i.total)), 0))
  const saleTotal = totals.reduce((a, b) => a + b, 0)
  if (saleTotal <= 0) return []

  const parts = salePayments(payload, catalog.methods)
  // Sin pagos conocidos la venta cuenta entera en "otros medios" (como una venta sin pago en el backend).
  const weights: { group: PaymentGroup; weight: number }[] = parts.length
    ? parts.map(p => ({ group: GROUP[p.kind], weight: p.cents / saleTotal }))
    : [{ group: 'OTHER', weight: 1 }]

  // El crédito se reparte entre las líneas por orden de carga (`SaleService.applyCredit`).
  let credit = Math.min(parts.filter(p => p.kind === 'CREDIT').reduce((sum, p) => sum + p.cents, 0), saleTotal)
  const rows = new Map<string, FundRow>()
  items.forEach((item, index) => {
    const total = totals[index]
    const code = String(item.productId ?? '')
    const product = catalog.product(code)
    // Precio libre: el costo es el precio cobrado. Un producto que no se conoce entra sin negocio ni categoría (huérfano).
    const cost = !product ? 0 : code === '000' ? total : toCents(product.costPrice * num(item.stockQuantity ?? item.quantity))
    const fiado = total > 0 ? Math.min(credit, total) : 0
    credit -= fiado
    const netTotal = total - fiado
    const netCost = cost - (total > 0 ? Math.round((cost * fiado) / total) : 0)
    for (const { group, weight } of weights) {
      const key = `${product?.businessId ?? ''}|${product?.categoryId ?? ''}|${group}`
      const row = rows.get(key) ?? {
        businessId: product?.businessId ?? null, categoryId: product?.categoryId ?? null, group,
        total: 0, cost: 0, grossTotal: 0, grossCost: 0,
      }
      row.total += (netTotal * weight) / 100
      row.cost += (netCost * weight) / 100
      row.grossTotal += (total * weight) / 100
      row.grossCost += (cost * weight) / 100
      rows.set(key, row)
    }
  })
  return [...rows.values()]
}

/** Suma `delta` centavos a un importe. */
const plus = (amount: number, delta: number): number => add(amount, toCents(delta))

/**
 * Asegura que figuren los fondos activos que se apartan en el cierre (aunque todavía no tengan ventas) y suma a cada uno
 * lo que sugiere una venta pendiente. El monto fijo no cambia con las ventas (lo que falta del día lo sabe el backend).
 */
function addFunds(summary: CashSummary, rows: FundRow[], catalog: SummaryCatalog, ensure: boolean): void {
  for (const fund of catalog.funds ?? []) {
    if (!fund.active || !fund.atClosing) continue
    let entry = summary.funds.find(f => f.fundId === fund.id)
    // Con el resumen del backend la lista es la suya (la caché de fondos puede estar vieja): solo se completa sin conexión.
    if (!entry && !ensure) continue
    if (!entry) {
      const base = suggestForFund(fund, [])
      entry = {
        fundId: fund.id, name: fund.name, kind: fund.kind, systemKey: fund.systemKey, fundNature: fund.costNature, reserveMp: fund.reserveMp, base: fund.base,
        collectedBasis: fund.collectedBasis, cashSuggested: base.cashSuggested, mpSuggested: base.mpSuggested,
        showInSummary: fund.showInSummary,
      } satisfies FundSuggestion
      summary.funds.push(entry)
    }
    if (fund.base === 'FIXED_AMOUNT' || rows.length === 0) continue
    const delta = suggestForFund(fund, rows)
    entry.cashSuggested = plus(entry.cashSuggested, delta.cashSuggested)
    entry.mpSuggested = plus(entry.mpSuggested, delta.mpSuggested)
  }
}

/**
 * Suma las operaciones al resumen (no modifica el original). El efectivo esperado lo fija quien llama.
 * `ensureFunds` (sin conexión): todos los fondos activos del catálogo figuran, aunque todavía no tengan ventas.
 */
export function applyMovements(
  base: CashSummary, movements: readonly LocalMovement[], catalog: SummaryCatalog, ensureFunds = false,
): CashSummary {
  const s = JSON.parse(JSON.stringify(base)) as CashSummary
  if (!s.fundsEnabled) s.funds = []
  else if (ensureFunds) addFunds(s, [], catalog, true)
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
      if (s.fundsEnabled) addFunds(s, fundRowsOfSale(p, catalog), catalog, ensureFunds)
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
