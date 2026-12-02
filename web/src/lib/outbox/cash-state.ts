import type { CashSession, CurrentSessions, TerminalKind } from '../cash/types'
import type { OutboxStore } from './outbox-store'
import type { OutboxRow } from './types'

/**
 * Estado de las cajas en el POS de escritorio, también sin conexión (por usuario y terminal):
 *
 *     estado = lo último que informó el backend (+ lo ya enviado después, "plegado" acá) + lo PENDIENTE del outbox
 *
 * **Lo encolado manda** sobre lo que diga el servidor: todavía no lo conoce. Aplicar una operación es idempotente
 * (repetirla o aplicarla sobre un estado que ya la refleja no cambia nada). Lo enviado se pliega en el estado guardado
 * para que no se pierda cuando el outbox purga las filas `SENT`.
 *
 * El backend puede aceptar el corte o el cierre de una caja ANTES que su apertura (§6 octies). Por eso cada final
 * aceptado queda anotado (`AcceptedEnd`) y una apertura aplicada después nunca devuelve la caja a un estado anterior.
 */

/** Clave de `outbox_meta` del último resumen que el backend informó de una caja. */
export const summaryKey = (sessionId: string): string => `cash_summary:${sessionId}`

export const NO_SESSIONS: CurrentSessions = { open: null, pendingClosing: null, suggestedOpeningAmount: null }

/** Final de una caja que el backend ya aceptó: cortada (falta confirmar su cierre) o cerrada. */
export type AcceptedEnd =
  | { status: 'CLOSING'; cutAt: string }
  | { status: 'CLOSED'; remaining: number | null }

export type EndLookup = (sessionId: string) => AcceptedEnd | null

/** Clave de `outbox_meta` (no se purga: la apertura puede seguir pendiente cuando ya se borraron las filas enviadas). */
const endKey = (sessionId: string): string => `cash_end:${sessionId}`

/** Datos locales del cierre que se guardan en `local_meta`. */
export interface CloseLocalMeta {
  /** Restante calculado en la caja: fondo de la caja siguiente. */
  remaining: number
  /** La caja tal como queda cerrada (respuesta idempotente de reintentos). */
  session: CashSession
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const isSession = (v: unknown): v is CashSession =>
  v !== null && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' && typeof (v as { status?: unknown }).status === 'string'

/** `data` de `GET /api/cash-sessions/current` si tiene la forma del contrato; si no, null (no se toca lo guardado). */
export function asCurrentSessions(value: unknown): CurrentSessions | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (!('open' in v) || !('pendingClosing' in v)) return null
  const open = v.open ?? null
  const pending = v.pendingClosing ?? null
  if ((open !== null && !isSession(open)) || (pending !== null && !isSession(pending))) return null
  const suggested = typeof v.suggestedOpeningAmount === 'number' ? v.suggestedOpeningAmount : null
  return { open, pendingClosing: pending, suggestedOpeningAmount: suggested }
}

/** Id de la caja a la que se refiere una fila del ciclo de vida, o null si la fila no es de caja. */
export function cashSessionOf(row: Pick<OutboxRow, 'type' | 'payload'>): string | null {
  if (!row.type.startsWith('CASH_SESSION_')) return null
  const p = parseObject(row.payload)
  const id = row.type === 'CASH_SESSION_OPEN' ? p?.id : p?.sessionId
  return typeof id === 'string' ? id : null
}

/** Caja que una apertura venía a cortar, o null. */
export function cutSessionOf(row: Pick<OutboxRow, 'type' | 'payload'>): string | null {
  if (row.type !== 'CASH_SESSION_OPEN') return null
  const id = parseObject(row.payload)?.cutSessionId
  return typeof id === 'string' ? id : null
}

export function acceptedEnd(store: OutboxStore, sessionId: string): AcceptedEnd | null {
  const end = parseObject(store.getMeta(endKey(sessionId)))
  return end?.status === 'CLOSING' || end?.status === 'CLOSED' ? (end as unknown as AcceptedEnd) : null
}

/** Anota el final que implica una operación aceptada: corte, cierre, o apertura que cortó otra caja. */
export function recordAcceptedEnd(store: OutboxStore, row: OutboxRow): void {
  const p = parseObject(row.payload)
  const sessionId = row.type === 'CASH_SESSION_OPEN' ? cutSessionOf(row) : cashSessionOf(row)
  if (!p || !sessionId) return
  let end: AcceptedEnd
  if (row.type === 'CASH_SESSION_CLOSE') {
    const remaining = parseObject(row.localMeta)?.remaining
    end = { status: 'CLOSED', remaining: typeof remaining === 'number' ? remaining : null }
  } else {
    if (acceptedEnd(store, sessionId)) return // ya estaba cortada o cerrada: un corte no la hace retroceder
    end = { status: 'CLOSING', cutAt: String(row.type === 'CASH_SESSION_OPEN' ? p.openedAt : p.cutAt) }
  }
  store.setMeta(endKey(sessionId), JSON.stringify(end))
}

/** La caja `sessionId` (abierta o en cierre) quedó cerrada: su restante es el fondo que sigue. */
function closeIn(state: CurrentSessions, sessionId: string, remaining: number | null): CurrentSessions {
  const wasPending = state.pendingClosing?.id === sessionId
  const wasOpen = state.open?.id === sessionId
  let open = wasOpen ? null : state.open
  if (open && open.openingSource === 'PREVIOUS' && open.openingAmount === null) {
    open = { ...open, openingAmount: remaining, previousSessionId: sessionId }
  }
  return { open, pendingClosing: wasPending ? null : state.pendingClosing, suggestedOpeningAmount: remaining }
}

/**
 * Aplica una operación de caja sobre el estado de la terminal. Pura. `endOf` informa lo que el backend ya aceptó sobre
 * el final de una caja: solo afecta a las aperturas.
 */
export function applyCashRow(
  state: CurrentSessions,
  row: OutboxRow,
  terminalKey: string,
  endOf: EndLookup = () => null,
): CurrentSessions {
  const p = parseObject(row.payload)
  if (!p) return state

  if (row.type === 'CASH_SESSION_OPEN') {
    if (p.terminalKey !== terminalKey) return state
    // Apertura posterior a un corte: si esa caja sigue abierta (el corte no entró), primero queda en cierre.
    let base = state
    if (state.open && state.open.id === p.cutSessionId && !state.pendingClosing) {
      base = {
        open: null,
        pendingClosing: { ...state.open, status: 'CLOSING', cutAt: String(p.openedAt) },
        suggestedOpeningAmount: null,
      }
    }
    // Ya enviada: el backend puede haber devuelto otra caja (había una abierta para este equipo y usuario).
    const id = row.status !== 'PENDING' && row.serverId ? row.serverId : String(p.id)
    const end = endOf(id)
    if (end?.status === 'CLOSED') {
      if (base.open?.id === id || base.pendingClosing?.id === id) return closeIn(base, id, end.remaining)
      // Con otra caja a la vista no se toca nada; sin ninguna, lo que dejó esta es el fondo propuesto.
      return base.open || base.pendingClosing ? base : { ...base, suggestedOpeningAmount: end.remaining }
    }
    if (base.pendingClosing?.id === id) return base
    const known = base.open?.id === id ? base.open : null
    if (known && !end) return base
    const manual = typeof p.openingAmount === 'number'
    const session: CashSession = known ?? {
      id,
      terminalKey,
      terminalKind: p.terminalKind as TerminalKind,
      terminalLabel: String(p.terminalLabel ?? ''),
      userId: row.sourceUserId ?? '',
      userName: '',
      kind: p.kind === 'MANUAL' ? 'MANUAL' : 'AUTO',
      status: 'OPEN',
      openedAt: String(p.openedAt),
      // Con un cierre pendiente el fondo queda "a definir": se completa al confirmarlo.
      openingAmount: manual ? (p.openingAmount as number) : base.pendingClosing ? null : base.suggestedOpeningAmount,
      openingSource: manual ? 'MANUAL' : 'PREVIOUS',
      previousSessionId: base.pendingClosing?.id ?? null,
      cutAt: null,
      closedAt: null,
      accountingDate: null,
    }
    if (!end) return { ...base, open: session }
    // Ya cortada: nunca vuelve a figurar abierta; queda pendiente de confirmar (hay lugar para un solo cierre, R3).
    const open = known ? null : base.open
    if (base.pendingClosing) return known ? { ...base, open } : base
    return { open, pendingClosing: { ...session, status: 'CLOSING', cutAt: end.cutAt }, suggestedOpeningAmount: null }
  }

  const sessionId = p.sessionId
  if (row.type === 'CASH_SESSION_CLOSING_START') {
    if (!state.open || state.open.id !== sessionId) return state
    // Un solo cierre pendiente (R3): mientras no entre, un corte encolado no tapa al cierre anterior que sigue abierto.
    if (row.status === 'PENDING' && state.pendingClosing) return state
    return {
      open: null,
      pendingClosing: { ...state.open, status: 'CLOSING', cutAt: String(p.cutAt) },
      suggestedOpeningAmount: null,
    }
  }

  if (row.type === 'CASH_SESSION_CLOSE') {
    if (state.pendingClosing?.id !== sessionId && state.open?.id !== sessionId) return state
    const remaining = parseObject(row.localMeta)?.remaining
    return closeIn(state, String(sessionId), typeof remaining === 'number' ? remaining : null)
  }

  return state
}

function storedState(store: OutboxStore, userId: string, terminalKey: string): CurrentSessions {
  return asCurrentSessions(parseObject(store.getCashState(userId, terminalKey))) ?? NO_SESSIONS
}

const ownedBy = (row: OutboxRow, userId: string): boolean => (row.sourceUserId ?? '') === userId

const endsIn = (store: OutboxStore): EndLookup => (sessionId) => acceptedEnd(store, sessionId)

/** Estado actual de las cajas del usuario en la terminal. */
export function deriveCurrent(store: OutboxStore, userId: string, terminalKey: string): CurrentSessions {
  return store
    .pendingCashRows()
    .filter((row) => ownedBy(row, userId))
    .reduce((state, row) => applyCashRow(state, row, terminalKey, endsIn(store)), storedState(store, userId, terminalKey))
}

/**
 * Guarda lo que informó el backend. `since` = momento en que se hizo la consulta: lo enviado desde entonces puede no
 * estar en esa respuesta, así que se vuelve a aplicar encima.
 */
export function saveServerState(store: OutboxStore, userId: string, terminalKey: string, server: CurrentSessions, since: string): void {
  const rows = store.cashRowsSentSince(since).filter((row) => ownedBy(row, userId))
  // Un final cuya propia operación se repite acá lo aplica ella, en su orden; la anotación cubre los que quedaron fuera.
  const replayed = new Set(rows.map((row) => `${row.type}:${cashSessionOf(row)}`))
  const endOf: EndLookup = (sessionId) => {
    const end = acceptedEnd(store, sessionId)
    const type = end?.status === 'CLOSED' ? 'CASH_SESSION_CLOSE' : 'CASH_SESSION_CLOSING_START'
    return replayed.has(`${type}:${sessionId}`) ? null : end
  }
  const state = rows.reduce((acc, row) => applyCashRow(acc, row, terminalKey, endOf), server)
  store.setCashState(userId, terminalKey, JSON.stringify(state))
}

/** El backend aceptó la operación: se incorpora al estado guardado. */
export function foldSentRow(store: OutboxStore, row: OutboxRow): void {
  const userId = row.sourceUserId ?? ''
  const opening = row.type === 'CASH_SESSION_OPEN' ? parseObject(row.payload)?.terminalKey : null
  const terminals = typeof opening === 'string' ? [opening] : store.cashStateTerminals(userId)
  for (const terminalKey of terminals) {
    const before = storedState(store, userId, terminalKey)
    const after = applyCashRow(before, row, terminalKey, endsIn(store))
    if (after !== before) store.setCashState(userId, terminalKey, JSON.stringify(after))
  }
}

/** Caja abierta o en cierre del usuario con ese id, en cualquiera de sus terminales. */
export function findCashSession(
  store: OutboxStore,
  userId: string,
  sessionId: string,
): { session: CashSession; state: CurrentSessions; terminalKey: string } | null {
  const terminals = new Set(store.cashStateTerminals(userId))
  for (const row of store.pendingCashRows()) {
    if (row.type !== 'CASH_SESSION_OPEN' || !ownedBy(row, userId)) continue
    const key = parseObject(row.payload)?.terminalKey
    if (typeof key === 'string') terminals.add(key)
  }
  for (const terminalKey of terminals) {
    const state = deriveCurrent(store, userId, terminalKey)
    const session = [state.open, state.pendingClosing].find((s) => s?.id === sessionId)
    if (session) return { session, state, terminalKey }
  }
  return null
}
