/**
 * Estado de las cajas de este celular, también sin conexión (por usuario y terminal). Versión para el celular de
 * `omero-electron/web/src/lib/outbox/cash-state.ts` (rama `feature/caja-apertura-cierre`):
 *
 *     estado = lo último que informó el backend + las operaciones de caja que siguen en la cola del celular
 *
 * **Lo encolado manda** sobre lo que diga el servidor: todavía no lo conoce. Aplicar una operación es idempotente
 * (repetirla o aplicarla sobre un estado que ya la refleja no cambia nada). Puro: sin React ni plugins.
 */
import { closingTotals, remainingCash } from './cashMath'
import type { CashSession, CurrentSessions, MovementInput, OpenSessionRequest, TerminalKind } from './types'

export const NO_SESSIONS: CurrentSessions = { open: null, pendingClosing: null, suggestedOpeningAmount: null }

/** Operación del ciclo de vida de una caja, tal como viaja (REST o cola). */
export type CashOp =
  | { type: 'OPEN'; userId: string; request: OpenSessionRequest }
  | { type: 'CLOSING_START'; sessionId: string; cutAt: string }
  /** `remaining` = restante calculado en el celular: fondo de la caja siguiente. */
  | { type: 'CLOSE'; sessionId: string; closedAt: string; remaining: number | null }

/** La caja `sessionId` (abierta o en cierre) quedó cerrada: su restante es el fondo que sigue. */
function closeIn(state: CurrentSessions, sessionId: string, remaining: number | null): CurrentSessions {
  const wasPending = state.pendingClosing?.id === sessionId
  let open = state.open?.id === sessionId ? null : state.open
  if (open && open.openingSource === 'PREVIOUS' && open.openingAmount === null) {
    open = { ...open, openingAmount: remaining, previousSessionId: sessionId }
  }
  return { open, pendingClosing: wasPending ? null : state.pendingClosing, suggestedOpeningAmount: remaining }
}

/** Aplica una operación de caja sobre el estado de la terminal `terminalKey`. Pura. */
export function applyCashOp(state: CurrentSessions, op: CashOp, terminalKey: string): CurrentSessions {
  if (op.type === 'OPEN') {
    const r = op.request
    if (r.terminalKey !== terminalKey) return state
    // Apertura posterior a un corte: si esa caja sigue abierta (el corte no entró), primero queda en cierre.
    let base = state
    if (state.open && state.open.id === r.cutSessionId && !state.pendingClosing) {
      base = { open: null, pendingClosing: { ...state.open, status: 'CLOSING', cutAt: r.openedAt }, suggestedOpeningAmount: null }
    }
    if (base.open) return base // ya hay una abierta (la misma u otra): el backend devolvería esa
    if (base.pendingClosing?.id === r.id) return base
    const manual = typeof r.openingAmount === 'number'
    const session: CashSession = {
      id: r.id,
      terminalKey,
      terminalKind: r.terminalKind as TerminalKind,
      terminalLabel: r.terminalLabel,
      userId: op.userId,
      userName: '',
      kind: r.kind,
      status: 'OPEN',
      openedAt: r.openedAt,
      // Con un cierre pendiente el fondo queda "a definir": se completa al confirmarlo.
      openingAmount: manual ? (r.openingAmount as number) : base.pendingClosing ? null : base.suggestedOpeningAmount,
      openingSource: manual ? 'MANUAL' : 'PREVIOUS',
      previousSessionId: base.pendingClosing?.id ?? null,
      cutAt: null,
      closedAt: null,
      accountingDate: null,
    }
    return { ...base, open: session }
  }

  if (op.type === 'CLOSING_START') {
    if (!state.open || state.open.id !== op.sessionId) return state
    // Un solo cierre pendiente (R3).
    if (state.pendingClosing) return state
    return { open: null, pendingClosing: { ...state.open, status: 'CLOSING', cutAt: op.cutAt }, suggestedOpeningAmount: null }
  }

  if (state.pendingClosing?.id !== op.sessionId && state.open?.id !== op.sessionId) return state
  return closeIn(state, op.sessionId, op.remaining)
}

export function applyCashOps(state: CurrentSessions, ops: readonly CashOp[], terminalKey: string): CurrentSessions {
  return ops.reduce((acc, op) => applyCashOp(acc, op, terminalKey), state)
}

/* ── Lectura de lo que viaja / se guarda ─────────────────────────────────── */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

const isSession = (v: unknown): v is CashSession => isObj(v) && typeof v.id === 'string' && typeof v.status === 'string'

/** `data` de `GET /api/cash-sessions/current` si tiene la forma del contrato; si no, null. */
export function asCurrentSessions(value: unknown): CurrentSessions | null {
  if (!isObj(value) || !('open' in value) || !('pendingClosing' in value)) return null
  const open = value.open ?? null
  const pending = value.pendingClosing ?? null
  if ((open !== null && !isSession(open)) || (pending !== null && !isSession(pending))) return null
  const suggested = typeof value.suggestedOpeningAmount === 'number' ? value.suggestedOpeningAmount : null
  return { open, pendingClosing: pending, suggestedOpeningAmount: suggested }
}

/** Ítem de la cola del celular (forma mínima: el dominio no depende de `outbox`). */
export interface QueuedCashItem {
  type: string
  sourceUserId?: string
  cashSessionOpen?: unknown
  cashClosingStart?: unknown
  cashClose?: unknown
}

/**
 * Operación de caja de un ítem de la cola, o null si no es de caja. El restante de un cierre se recalcula con lo que
 * viaja; `isCashMethod` dice si el medio de un gasto es efectivo (sin medio = efectivo).
 */
export function opFromQueued(item: QueuedCashItem, isCashMethod: (id: string) => boolean = () => false): CashOp | null {
  if (item.type === 'CASH_SESSION_OPEN' && isObj(item.cashSessionOpen)) {
    const r = item.cashSessionOpen
    if (typeof r.id !== 'string' || typeof r.terminalKey !== 'string' || typeof r.openedAt !== 'string') return null
    return { type: 'OPEN', userId: item.sourceUserId ?? '', request: r as unknown as OpenSessionRequest }
  }
  if (item.type === 'CASH_SESSION_CLOSING_START' && isObj(item.cashClosingStart)) {
    const { sessionId, cutAt } = item.cashClosingStart
    return typeof sessionId === 'string' && typeof cutAt === 'string' ? { type: 'CLOSING_START', sessionId, cutAt } : null
  }
  if (item.type === 'CASH_SESSION_CLOSE' && isObj(item.cashClose)) {
    const c = item.cashClose
    if (typeof c.sessionId !== 'string') return null
    const movements = Array.isArray(c.movements) ? (c.movements as MovementInput[]) : []
    const counted = typeof c.countedCash === 'number' ? c.countedCash : null
    const remaining = counted === null ? null : remainingCash({ countedCash: counted, ...closingTotals(movements, isCashMethod) })
    return { type: 'CLOSE', sessionId: c.sessionId, closedAt: String(c.closedAt ?? ''), remaining }
  }
  return null
}

/* ── Lo que lee el resto de la app ───────────────────────────────────────── */

/** Estados de la caja como los muestra el celular. */
export type CashStatusLabel = 'ABIERTA' | 'EN_CIERRE' | 'CERRADA'

export function statusLabel(session: Pick<CashSession, 'status'>): CashStatusLabel {
  return session.status === 'OPEN' ? 'ABIERTA' : session.status === 'CLOSING' ? 'EN_CIERRE' : 'CERRADA'
}

/**
 * La caja a la que van las ventas: la abierta; si no hay, la que está en cierre (para que se vea su estado). Con las dos,
 * la abierta (lo nuevo ya no es de la que se está cerrando).
 */
export function visibleSession(state: CurrentSessions): CashSession | null {
  return state.open ?? state.pendingClosing ?? null
}
