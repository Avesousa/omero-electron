/**
 * Tipos del contrato de caja (`AiBuild/feature/caja-apertura-cierre/WIP/api-contract.md` §2 y §4). Copia de
 * `omero-electron/web/src/lib/cash/types.ts` (rama `feature/caja-apertura-cierre`): mantener sincronizados.
 * Solo lo que usa la caja: lo del admin (asientos, terminales, correcciones) no vive acá. Sin código ejecutable.
 */

export type TerminalKind = 'DESKTOP' | 'WEB'
export type SessionKind = 'MANUAL' | 'AUTO' | 'AUTO_DAILY' | 'LEGACY_DAILY'
export type SessionStatus = 'OPEN' | 'CLOSING' | 'CLOSED'
export type OpeningSource = 'PREVIOUS' | 'MANUAL'
export type PaymentGroup = 'CASH' | 'TRANSFER' | 'CREDIT' | 'OTHER'
export type MovementType = 'EXPENSE' | 'PURCHASE' | 'WITHDRAWAL'
export type MovementPhase = 'DURING' | 'CLOSING'
export type WithdrawalKind = 'HOME' | 'SET_ASIDE'
export type ReviewStatus = 'NONE' | 'PENDING' | 'REVIEWED'
export type ReviewTrigger = 'SHORTAGE' | 'SURPLUS'
export type SetAsideScope = 'BUSINESS' | 'CATEGORY'
export type SetAsideBase = 'SALE_TOTAL' | 'COST' | 'PERCENT_OF_SALE'
export type BreakdownConcept = 'SALE' | 'EXPENSE' | 'CREDIT_COLLECTION'

export interface CashSession {
  id: string
  terminalKey: string
  terminalKind: TerminalKind
  terminalLabel: string
  userId: string
  userName: string
  kind: SessionKind
  status: SessionStatus
  openedAt: string
  openingAmount: number | null
  openingSource: OpeningSource
  previousSessionId: string | null
  cutAt: string | null
  closedAt: string | null
  accountingDate: string | null
}

export interface CurrentSessions {
  open: CashSession | null
  pendingClosing: CashSession | null
  /** null = "a definir" (hay cierre pendiente; en el POS de escritorio sin conexión, también si aún no se conoce). */
  suggestedOpeningAmount: number | null
}

export interface OpenSessionRequest {
  id: string
  terminalKey: string
  terminalKind: TerminalKind
  terminalLabel: string
  openedAt: string
  /** Presente → `openingSource` MANUAL; ausente → PREVIOUS (lo calcula el backend). */
  openingAmount?: number
  kind: 'MANUAL' | 'AUTO'
  /**
   * Caja que el POS acaba de cortar en esta terminal (apertura posterior a un corte). Si el backend la ve todavía
   * abierta, primero la pasa a cierre: nunca la devuelve como "ya abierta".
   */
  cutSessionId?: string
}

export interface StartClosingRequest {
  cutAt: string
}

export interface MovementInput {
  /** uuid del cliente. */
  id: string
  type: MovementType
  amount: number
  description?: string
  paymentMethodId?: string | null
  withdrawalKind?: WithdrawalKind
  setAsideRuleId?: string
  suggestedAmount?: number
  /** Solo EXPENSE. */
  businessId?: string
  /** Solo PURCHASE: vincula una compra existente. */
  purchaseId?: string
}

export interface CloseSessionRequest {
  clientId: string
  countedCash: number
  posExpectedCash: number | null
  closedAt: string
  movements: MovementInput[]
  cashierNote?: string
}

export interface Movement {
  id: string
  type: MovementType
  phase: MovementPhase
  amount: number
  description: string
  paymentMethodId: string | null
  paymentMethodName: string | null
  group: PaymentGroup
  withdrawalKind: WithdrawalKind | null
  setAsideRuleId: string | null
  setAsideName: string | null
  suggestedAmount: number | null
  expenseId: string | null
  businessId: string | null
  purchaseId: string | null
  createdAt: string
}

export interface MethodAmount {
  paymentMethodId: string | null
  name: string
  group: PaymentGroup
  color: string | null
  amount: number
}

export interface SetAsideSuggestion {
  ruleId: string
  name: string
  scope: SetAsideScope
  base: SetAsideBase
  percent: number | null
  showInSummary: boolean
  saleTotal: number
  costTotal: number
  suggestedAmount: number
}

export interface CashSummary {
  session: CashSession
  controlEnabled: boolean
  showExpected: boolean
  openingAmount: number | null
  salesCount: number
  salesTotal: number
  salesByGroup: { cash: number; transfer: number; credit: number; other: number }
  salesByMethod: MethodAmount[]
  creditCollections: { cash: number; total: number; byMethod: MethodAmount[] }
  expenses: {
    cash: number
    transfer: number
    credit: number
    other: number
    items: { id: string; description: string; amount: number; paymentMethodId: string | null; group: PaymentGroup; createdAt: string }[]
  }
  purchasesCash: number
  purchases: { movementId: string; description: string; amount: number; createdAt: string }[]
  /** Gastos en efectivo + compras con caja registrados DURANTE la caja. */
  priorCashOut: number
  expectedCash: number | null
  setAsides: SetAsideSuggestion[]
  /** Lo agrega la caja (no el backend): de dónde salen las cifras. */
  local?: LocalSummaryInfo
}

export interface LocalSummaryInfo {
  /** Sin conexión: cifras calculadas en este equipo. */
  offline: boolean
  /** Operaciones de la caja guardadas acá y todavía sin subir (ya sumadas). */
  pendingCount: number
  /** Cuándo informó el backend la base del cálculo; null = no hay ninguna. */
  snapshotAt: string | null
  /** Puede faltar lo registrado fuera de este equipo o ya purgado. */
  incomplete: boolean
}

export interface BreakdownLine {
  concept: BreakdownConcept
  paymentMethodId: string | null
  group: PaymentGroup
  name: string
  amount: number
}

export interface CashClosing {
  sessionId: string
  countedCash: number | null
  expectedCash: number | null
  posExpectedCash: number | null
  difference: number | null
  cashierNote: string | null
  openingAmount: number
  salesTotal: number
  salesCash: number
  salesTransfer: number
  salesCredit: number
  salesOther: number
  expensesCash: number
  expensesTransfer: number
  expensesCredit: number
  expensesOther: number
  creditCollectionsCash: number
  creditCollectionsTotal: number
  purchasesCash: number
  withdrawalsTotal: number
  remaining: number | null
  blindCount: boolean
  reviewStatus: ReviewStatus
  reviewTrigger: ReviewTrigger | null
  thresholdApplied: number | null
  reviewNote: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  closedByName: string | null
  breakdown: BreakdownLine[]
  movements: Movement[]
}

export interface CloseSessionResponse {
  session: CashSession
  /**
   * null si el cierre quedó guardado en la cola del celular (`queued`): el asiento lo genera el backend al recibirlo;
   * hasta entonces la caja muestra su propio cálculo (`cashMath`).
   */
  closing: CashClosing | null
  duplicate: boolean
  queued?: boolean
}

export interface SetAsideRule {
  id: string
  name: string
  scope: SetAsideScope
  businessId: string | null
  categoryId: string | null
  targetName: string
  base: SetAsideBase
  percent: number | null
  showInSummary: boolean
  active: boolean
  sortOrder: number
}

/** Campos de caja que se suman a una venta, un gasto o un cobro de crédito (contrato §5 y §6). */
export interface CashMovementFields {
  cashSessionId?: string
  /** Solo POS de escritorio: viaja por el outbox (`/api/sync/batch`). */
  cashTerminalKey?: string
}
