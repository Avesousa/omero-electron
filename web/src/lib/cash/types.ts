/**
 * Tipos del contrato de caja (`AiBuild/feature/caja-apertura-cierre/WIP/api-contract.md` §2 y §4). Solo lo que usa el
 * POS: lo del admin (asientos, terminales, correcciones) no vive acá. Sin código ejecutable.
 */

export type TerminalKind = 'DESKTOP' | 'WEB'
export type SessionKind = 'MANUAL' | 'AUTO' | 'AUTO_DAILY' | 'LEGACY_DAILY'
export type SessionStatus = 'OPEN' | 'CLOSING' | 'CLOSED'
export type OpeningSource = 'PREVIOUS' | 'MANUAL'
export type PaymentGroup = 'CASH' | 'TRANSFER' | 'CREDIT' | 'OTHER'
export type MovementType = 'EXPENSE' | 'PURCHASE' | 'WITHDRAWAL'
export type MovementPhase = 'DURING' | 'CLOSING'
export type ReviewStatus = 'NONE' | 'PENDING' | 'REVIEWED'
export type ReviewTrigger = 'SHORTAGE' | 'SURPLUS'
export type FundKind = 'EXPENSE' | 'SAVINGS'
/** Fondos de sistema: General recibe el retiro sin dividir; Casa es un fondo de dinero guardado. */
export type FundSystemKey = 'GENERAL' | 'HOME'
export type FundCostNature = 'FIXED' | 'VARIABLE'
export type FundScope = 'GLOBAL' | 'BUSINESS' | 'CATEGORY'
export type FundBase = 'SALE_TOTAL' | 'COST' | 'PERCENT_OF_SALE' | 'FIXED_AMOUNT' | 'FREE'
/** ALL = todo lo vendido en efectivo · CASH_ONLY = solo lo cobrado en efectivo · BY_METHOD = efectivo y Mercado Pago por separado. */
export type FundCollectedBasis = 'ALL' | 'CASH_ONLY' | 'BY_METHOD'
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
  /** Solo WITHDRAWAL: fondo al que va el retiro en efectivo. Ausente = General (retiro sin dividir). */
  fundId?: string
  suggestedAmount?: number
  /** Solo EXPENSE. */
  businessId?: string
  /** Solo PURCHASE: vincula una compra existente. */
  purchaseId?: string
}

/**
 * Reserva en Mercado Pago de un fondo con `reserveMp`: no mueve el cajón ni es un movimiento de caja. `id` lo genera el
 * POS (idempotencia, igual que los movimientos).
 */
export interface MpReserveInput {
  id: string
  fundId: string
  amount: number
  suggestedAmount?: number
}

export interface CloseSessionRequest {
  clientId: string
  countedCash: number
  posExpectedCash: number | null
  closedAt: string
  movements: MovementInput[]
  /** Reservas en Mercado Pago de fondos con `reserveMp`; ausente = ninguna. */
  mpReserves?: MpReserveInput[]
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
  fundId: string | null
  fundName: string | null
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

/**
 * Fondo que se aparta en el cierre y lo que sugiere para la caja. `cashSuggested` sale del cajón; `mpSuggested` (solo con
 * `reserveMp`) se reserva en Mercado Pago sin mover el efectivo. `fundNature` solo la llevan los fondos de gasto.
 */
export interface FundSuggestion {
  fundId: string
  name: string
  kind: FundKind
  /** GENERAL = el retiro sin dividir (el POS no lo muestra como fondo); HOME = Casa. Un backend anterior no lo informa. */
  systemKey?: FundSystemKey | null
  fundNature: FundCostNature | null
  reserveMp: boolean
  base: FundBase
  collectedBasis: FundCollectedBasis
  cashSuggested: number
  mpSuggested: number
  showInSummary: boolean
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
  /** Con los fondos apagados `funds` viene vacío y el cierre usa solo el retiro General. */
  fundsEnabled: boolean
  funds: FundSuggestion[]
  /** Solo POS de escritorio (lo agrega el servidor local): de dónde salen las cifras. Ausente en web. */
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
  mpReserves: { id: string; fundId: string; fundName: string; amount: number }[]
}

/** Saldo de un fondo que quedó en negativo tras una operación (`overspent` = lo gastado de más, positivo). */
export interface FundWarning {
  fundId: string
  name: string
  medium: 'CASH' | 'MP'
  balanceAfter: number
  overspent: number
}

export interface CloseSessionResponse {
  session: CashSession
  /**
   * null solo en el POS de escritorio: el cierre quedó guardado en el outbox local (`queued`) y el asiento lo genera el
   * backend al recibirlo; hasta entonces el POS muestra su propio cálculo (`cashMath`).
   */
  closing: CashClosing | null
  duplicate: boolean
  queued?: boolean
  fundWarnings?: FundWarning[]
}

/** Fondo de caja (`GET /api/cash-funds`). Lo cacheado sirve para calcular los sugeridos sin conexión. */
export interface CashFund {
  id: string
  name: string
  kind: FundKind
  systemKey: FundSystemKey | null
  costNature: FundCostNature | null
  expenseType: string | null
  scope: FundScope
  businessId: string | null
  categoryId: string | null
  targetName: string | null
  base: FundBase
  percent: number | null
  fixedAmount: number | null
  collectedBasis: FundCollectedBasis
  reserveMp: boolean
  atClosing: boolean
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
