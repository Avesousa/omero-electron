import { create } from 'zustand'
import { cashConfigFromEntries, CASH_CONFIG_KEYS, CASH_ENABLED_KEY, DEFAULT_CASH_CONFIG, type CashConfig, type CashConfigKey } from '../domain/cash/config'
import { cashError } from '../domain/cash/cashErrors'
import { closingTotals, remainingCash } from '../domain/cash/cashMath'
import { applyCashOp, applyCashOps, asCurrentSessions, NO_SESSIONS, opFromQueued, statusLabel, type CashOp } from '../domain/cash/cashState'
import type { CashClosingDraft } from '../domain/cash/closingWizard'
import { pendingClosingMessage } from '../domain/cash/format'
import type {
  CashSession, CloseSessionRequest, CloseSessionResponse, CurrentSessions, MovementInput, OpenSessionRequest, SetAsideRule,
  TerminalKind,
} from '../domain/cash/types'
import type { PaymentMethod } from '../domain/paymentMethods'
import {
  closeCashSession, fetchActivePaymentMethods, fetchConfigValue, fetchCurrentSessions, fetchSetAsideRules, openCashSession,
  startCashClosing,
} from '../features/caja/cashApi'
import { getDeviceId, getDeviceInfo } from '../native/device'
import { prefGet, prefRemove, prefSet } from '../native/prefs'
import { newClientId, outbox, type OutboxItem, type StoredItem } from '../outbox'
import { hasPermission, useSession } from './session'

/**
 * Caja abierta en este celular (frente "Caja"). Cobro la lee para mandar cashSessionId y cashTerminalKey con cada venta;
 * si es null, la venta viaja sin caja (el backend la acepta). `cashFieldsForSale()` arma esos campos (solo con una caja
 * ABIERTA: durante el cierre lo nuevo ya no es de la caja que se está cerrando).
 *
 * Cada celular es una terminal más (contrato de caja, D2): `terminalKey` = id estable del celular (`getDeviceId()`, el
 * mismo que se registra como caja al ingresar, igual que el escritorio usa el id de su caja), `terminalKind` DESKTOP.
 *
 * Con conexión, abrir / cortar / cerrar van por REST (`/api/cash-sessions…`); sin conexión, o si ya hay operaciones de
 * caja esperando en la cola, van a la cola (`CASH_SESSION_OPEN` / `_CLOSING_START` / `_CLOSE`) en orden, y el estado
 * local las aplica al instante (`domain/cash/cashState`). Lo último conocido se guarda en el celular.
 */
export interface OpenCashSession {
  id: string
  terminalKey: string
  status: 'ABIERTA' | 'EN_CIERRE'
  openedAt: string
  /** Fondo inicial; null = "a definir". */
  openingAmount?: number | null
}

/**
 * loading = todavía no se sabe · enabled = control de caja activo · disabled = el negocio no usa control de caja ·
 * unavailable = el backend no tiene cajas (404) o no se pudo identificar el celular · no-permission = sin permiso.
 */
export type CashAvailability = 'loading' | 'enabled' | 'disabled' | 'unavailable' | 'no-permission'

export interface CashTerminal {
  terminalKey: string
  terminalKind: TerminalKind
  terminalLabel: string
}

interface CashSessionState {
  /**
   * Caja ABIERTA de este celular: la que se manda con cada venta. Una caja en cierre (EN_CIERRE) no aparece acá, porque lo
   * que se vende después del corte ya no es de esa caja (si se mandara su id, el backend lo sumaría al cierre).
   */
  session: OpenCashSession | null
  /** Caja EN_CIERRE (cortada, falta confirmar el cierre), si hay. */
  closing: OpenCashSession | null
  /** Ya se conoce el estado (del backend o lo guardado en el celular). */
  ready: boolean
  availability: CashAvailability
  /** Caja abierta y cierre pendiente de este usuario en este celular. */
  current: CurrentSessions
  terminal: CashTerminal | null
  config: CashConfig
  /** La última consulta no llegó al backend: se muestra lo guardado. */
  offline: boolean
  /** Operaciones de caja esperando en la cola del celular. */
  queuedOps: number
  busy: boolean
}

export const useCashSession = create<CashSessionState>(() => ({
  session: null,
  closing: null,
  ready: false,
  availability: 'loading',
  current: NO_SESSIONS,
  terminal: null,
  config: DEFAULT_CASH_CONFIG,
  offline: false,
  queuedOps: 0,
  busy: false,
}))

const set = useCashSession.setState
const get = useCashSession.getState

export type CashResult<T> = { ok: true; data: T; queued?: boolean } | { ok: false; error: string; code?: string }

/* ── Guardado en el celular ──────────────────────────────────────────────── */

const CONFIG_KEY = 'caja.config'
const METHODS_KEY = 'caja.paymentMethods'
const RULES_KEY = 'caja.setAsideRules'
const stateKey = (userId: string, terminalKey: string) => `caja.state.${userId}.${terminalKey}`
const draftKey = (sessionId: string) => `caja.draft.${sessionId}`
export const summaryCacheKey = (sessionId: string) => `caja.summary.${sessionId}`

const userId = () => useSession.getState().user?.id ?? null

/* ── Terminal ────────────────────────────────────────────────────────────── */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function resolveTerminal(): Promise<CashTerminal | null> {
  const known = get().terminal
  if (known) return known
  try {
    const deviceId = (await getDeviceId()).toLowerCase()
    if (!UUID.test(deviceId)) return null
    const info = await getDeviceInfo()
    const terminal: CashTerminal = { terminalKey: deviceId, terminalKind: 'DESKTOP', terminalLabel: info.name.slice(0, 80) || 'Celular' }
    set({ terminal })
    return terminal
  } catch {
    return null
  }
}

/* ── Estado: backend + cola ──────────────────────────────────────────────── */

const CASH_TYPES = new Set(['CASH_SESSION_OPEN', 'CASH_SESSION_CLOSING_START', 'CASH_SESSION_CLOSE'])

let cashMethodIds = new Set<string>()
const isCashMethod = (id: string) => cashMethodIds.has(id.toLowerCase())
const rememberMethods = (methods: PaymentMethod[] | null) => {
  cashMethodIds = new Set((methods ?? []).filter(m => m.kind === 'CASH').map(m => m.id.toLowerCase()))
}

/** Operaciones de caja de este usuario que siguen en la cola (las rechazadas por validación no cuentan). */
function queuedCashItems(items: StoredItem[], user: string): OutboxItem[] {
  return items.filter(s => !s.rejected && CASH_TYPES.has(s.item.type) && (s.item.sourceUserId ?? '') === user).map(s => s.item)
}

async function queuedOps(user: string): Promise<{ ops: CashOp[]; count: number }> {
  const items = queuedCashItems(await outbox.items(), user)
  return { ops: items.flatMap(i => opFromQueued(i, isCashMethod) ?? []), count: items.length }
}

function toStore(s: CashSession | null): OpenCashSession | null {
  if (!s) return null
  const label = statusLabel(s)
  if (label === 'CERRADA') return null
  return { id: s.id, terminalKey: s.terminalKey, status: label, openedAt: s.openedAt, openingAmount: s.openingAmount }
}

async function commit(current: CurrentSessions, extra: Partial<CashSessionState> = {}): Promise<void> {
  const user = userId()
  const terminal = get().terminal
  const availability = extra.availability ?? get().availability
  const enabled = availability === 'enabled'
  set({ ...extra, current, session: enabled ? toStore(current.open) : null, closing: enabled ? toStore(current.pendingClosing) : null, ready: true })
  if (user && terminal) await prefSet(stateKey(user, terminal.terminalKey), current)
}

/* ── Carga ───────────────────────────────────────────────────────────────── */

async function loadConfig(): Promise<CashConfig> {
  const cached = (await prefGet<Partial<Record<CashConfigKey, string | null>>>(CONFIG_KEY)) ?? {}
  const entries = { ...cached }
  const read = async (key: CashConfigKey) => {
    const r = await fetchConfigValue(key)
    if (r.ok) entries[key] = r.data?.value ?? null
  }
  await read(CASH_ENABLED_KEY)
  if (cashConfigFromEntries(entries).enabled) await Promise.all(CASH_CONFIG_KEYS.filter(k => k !== CASH_ENABLED_KEY).map(read))
  await prefSet(CONFIG_KEY, entries)
  return cashConfigFromEntries(entries)
}

/** Medios de pago y apartados para el cierre y el resumen sin conexión (se guardan en el celular). */
export async function loadCashCatalog(refresh = true): Promise<{ methods: PaymentMethod[]; rules: SetAsideRule[] | null }> {
  if (refresh) {
    const canRules = hasPermission('POS_CAJA_CERRAR') || hasPermission('CAJAS_VER')
    const [m, r] = await Promise.all([fetchActivePaymentMethods(), canRules ? fetchSetAsideRules() : Promise.resolve(null)])
    if (m.ok && Array.isArray(m.data)) await prefSet(METHODS_KEY, m.data)
    if (r?.ok && Array.isArray(r.data)) await prefSet(RULES_KEY, r.data)
  }
  const methods = (await prefGet<PaymentMethod[]>(METHODS_KEY)) ?? []
  rememberMethods(methods)
  return { methods, rules: await prefGet<SetAsideRule[]>(RULES_KEY) }
}

let loading: Promise<void> | null = null

/** Lee la caja de este celular (al ingresar, al entrar a Caja, al volver la señal). Nunca lanza. */
export function loadCashSession(): Promise<void> {
  if (!loading) loading = doLoad().catch(() => {}).finally(() => (loading = null))
  return loading
}

let loadedFor: string | null = null

async function doLoad(): Promise<void> {
  const user = userId()
  if (!user) return
  if (loadedFor !== user) {
    // Otro usuario en el mismo celular: su caja es otra (R1). No queda nada del anterior en pantalla.
    set({ session: null, closing: null, ready: false, availability: 'loading', current: NO_SESSIONS, offline: false, queuedOps: 0 })
    loadedFor = user
  }
  const terminal = await resolveTerminal()
  if (!terminal) {
    set({ availability: 'unavailable', ready: true, session: null, closing: null })
    return
  }
  rememberMethods(await prefGet<PaymentMethod[]>(METHODS_KEY))

  // Primero lo guardado: la pantalla (y las ventas) arrancan aunque no haya señal.
  const cached = asCurrentSessions(await prefGet(stateKey(user, terminal.terminalKey)))
  if (!get().ready) {
    const cachedConfig = cashConfigFromEntries((await prefGet(CONFIG_KEY)) ?? {})
    set({ config: cachedConfig })
    if (cachedConfig.enabled && hasPermission('POS_CAJA_ABRIR')) await commit(cached ?? NO_SESSIONS, { availability: 'enabled', offline: true })
  }

  if (!hasPermission('POS_CAJA_ABRIR')) {
    set({ availability: 'no-permission', session: null, closing: null, ready: true })
    return
  }

  const config = await loadConfig()
  set({ config })
  if (!config.enabled) {
    set({ availability: 'disabled', session: null, closing: null, ready: true })
    return
  }

  const r = await fetchCurrentSessions(terminal.terminalKey)
  const { ops, count } = await queuedOps(user)
  if (r.ok) {
    const server = asCurrentSessions(r.data) ?? NO_SESSIONS
    await commit(applyCashOps(server, ops, terminal.terminalKey), { availability: 'enabled', offline: false, queuedOps: count })
    void loadCashCatalog()
    return
  }
  if (r.code === 'CASH_CONTROL_DISABLED') {
    set({ availability: 'disabled', session: null, closing: null, ready: true, config: { ...config, enabled: false } })
    return
  }
  if (r.status === 404) {
    set({ availability: 'unavailable', session: null, closing: null, ready: true })
    return
  }
  if (r.status === 403) {
    set({ availability: 'no-permission', session: null, closing: null, ready: true })
    return
  }
  // Sin conexión u otro error: lo guardado + lo encolado.
  await commit(applyCashOps(cached ?? get().current, ops, terminal.terminalKey), { availability: 'enabled', offline: true, queuedOps: count })
}

/* ── Envío: REST o cola ──────────────────────────────────────────────────── */

let lastOpAt = 0

/** Hora de una operación: siempre posterior a la anterior (un reloj que se atrasa no desordena la cola). */
async function orderedNow(user: string): Promise<string> {
  let ms = Math.max(Date.now(), lastOpAt + 1)
  for (const item of queuedCashItems(await outbox.items(), user)) ms = Math.max(ms, Date.parse(item.createdAt) + 1)
  lastOpAt = ms
  return new Date(ms).toISOString()
}

/** ¿Hay operaciones de caja esperando? Primero se intenta subirlas: si quedan, lo nuevo va detrás, por la cola. */
async function mustQueue(user: string): Promise<boolean> {
  if (queuedCashItems(await outbox.items(), user).length === 0) return false
  await outbox.flush()
  return queuedCashItems(await outbox.items(), user).length > 0
}

async function refreshQueuedCount(): Promise<void> {
  const user = userId()
  if (user) set({ queuedOps: queuedCashItems(await outbox.items(), user).length })
}

async function enqueue(item: OutboxItem, op: CashOp, terminalKey: string): Promise<void> {
  await outbox.enqueue(item)
  await commit(applyCashOp(get().current, op, terminalKey), { queuedOps: get().queuedOps + 1 })
  void outbox.flush().then(refreshQueuedCount, () => {})
}

function guard(): { user: string; terminal: CashTerminal } | string {
  const user = userId()
  const terminal = get().terminal
  if (!user || !terminal) return 'Todavía no se pudo identificar este celular. Probá de nuevo.'
  if (get().availability !== 'enabled') return 'El control de caja no está disponible.'
  return { user, terminal }
}

function failed<T>(r: { error: string; code?: string; status: number }, fallback: string): CashResult<T> {
  if (r.code === 'CASH_CONTROL_DISABLED') set({ availability: 'disabled', session: null, closing: null })
  return { ok: false, error: cashError(r, fallback), code: r.code }
}

/* ── Apertura ────────────────────────────────────────────────────────────── */

type OpenInput = { openingAmount?: number; kind?: 'MANUAL' | 'AUTO' }
let openingInFlight: Promise<CashResult<CashSession>> | null = null

/** Abre la caja de este celular. Sin monto, el fondo es el propuesto (restante del último cierre; lo calcula el backend). */
export function openCash(input: OpenInput = {}): Promise<CashResult<CashSession>> {
  if (!openingInFlight) openingInFlight = doOpen(input).finally(() => (openingInFlight = null))
  return openingInFlight
}

async function doOpen(input: OpenInput): Promise<CashResult<CashSession>> {
  const g = guard()
  if (typeof g === 'string') return { ok: false, error: g }
  const { user, terminal } = g
  const existing = get().current.open
  if (existing) return { ok: true, data: existing }

  set({ busy: true })
  try {
    const id = newClientId().toLowerCase()
    const cutSessionId = get().current.pendingClosing?.id
    const request: OpenSessionRequest = {
      id,
      ...terminal,
      openedAt: await orderedNow(user),
      ...(input.openingAmount !== undefined ? { openingAmount: input.openingAmount } : {}),
      kind: input.kind ?? 'MANUAL',
      ...(cutSessionId ? { cutSessionId } : {}),
    }

    if (!(await mustQueue(user))) {
      const r = await openCashSession(request)
      if (r.ok && r.data?.id) {
        await commit({ ...get().current, open: r.data }, { offline: false })
        return { ok: true, data: r.data }
      }
      if (!r.ok && !r.offline) return failed(r, 'No se pudo abrir la caja.')
    }
    await enqueue(
      { type: 'CASH_SESSION_OPEN', clientId: id, createdAt: request.openedAt, sourceUserId: user, cashSessionOpen: request },
      { type: 'OPEN', userId: user, request },
      terminal.terminalKey,
    )
    const opened = get().current.open
    return opened ? { ok: true, data: opened, queued: true } : { ok: false, error: 'No se pudo abrir la caja.' }
  } finally {
    set({ busy: false })
  }
}

const AUTO_RETRY_MS = 30_000
let autoFailedAt = 0

/**
 * Apertura automática (R2, flujo 2): para llamar al escanear o tipear un código sin caja abierta. Nunca frena la venta:
 * no espera, no lanza y, si falla, no reintenta durante 30 s.
 */
export function ensureCashOpen(): void {
  const s = get()
  if (s.availability !== 'enabled' || s.current.open || openingInFlight) return
  if (Date.now() - autoFailedAt < AUTO_RETRY_MS) return
  void openCash({ kind: 'AUTO' }).then(r => {
    autoFailedAt = r.ok ? 0 : Date.now()
  })
}

/** Campos de caja para una venta, un gasto o un cobro: solo con una caja ABIERTA (no la que está en cierre). */
export function cashFieldsForSale(): { cashSessionId?: string; cashTerminalKey?: string } {
  const s = get()
  if (s.availability !== 'enabled' || !s.current.open) return {}
  return { cashSessionId: s.current.open.id, cashTerminalKey: s.current.open.terminalKey }
}

/* ── Borrador del cierre ─────────────────────────────────────────────────── */

export async function loadClosingDraft(sessionId: string): Promise<CashClosingDraft | null> {
  const d = await prefGet<CashClosingDraft>(draftKey(sessionId))
  return d && d.sessionId === sessionId && typeof d.clientId === 'string' && Array.isArray(d.movements) ? d : null
}

let draftQueue: Promise<unknown> = Promise.resolve()

/** Guarda (mezclando con lo ya guardado) el borrador del cierre. En fila: un guardado viejo no pisa uno nuevo. */
export function saveClosingDraft(
  sessionId: string,
  patch: Partial<Pick<CashClosingDraft, 'step' | 'countedCash' | 'countLocked' | 'movements' | 'cashierNote'>> = {},
): Promise<CashClosingDraft> {
  const task = async () => {
    const previous = await loadClosingDraft(sessionId)
    const draft: CashClosingDraft = {
      movements: [],
      ...previous,
      ...patch,
      sessionId,
      clientId: previous?.clientId ?? newClientId().toLowerCase(),
      updatedAt: new Date().toISOString(),
    }
    await prefSet(draftKey(sessionId), draft)
    return draft
  }
  const next = draftQueue.then(task, task)
  draftQueue = next.catch(() => {})
  return next
}

/* ── Corte (ABIERTA → EN_CIERRE) ─────────────────────────────────────────── */

/** Empieza el cierre: la caja abierta pasa a EN_CIERRE (lo que se venda después ya no es de esta caja). */
export async function startClosing(): Promise<CashResult<CashSession>> {
  const g = guard()
  if (typeof g === 'string') return { ok: false, error: g }
  const { user, terminal } = g
  if (!hasPermission('POS_CAJA_CERRAR')) return { ok: false, error: 'No tenés permiso para cerrar la caja.' }
  const { open, pendingClosing } = get().current
  if (pendingClosing) return { ok: false, code: 'CASH_CLOSING_PENDING', error: pendingClosingMessage(pendingClosing) }
  if (!open) return { ok: false, error: 'No hay una caja abierta para cerrar.' }

  set({ busy: true })
  try {
    const cutAt = await orderedNow(user)
    let result: CashResult<CashSession> | null = null
    if (!(await mustQueue(user))) {
      const r = await startCashClosing(open.id, cutAt)
      if (r.ok && r.data?.id) {
        await commit({ open: null, pendingClosing: r.data, suggestedOpeningAmount: null }, { offline: false })
        result = { ok: true, data: r.data }
      } else if (!r.ok && !r.offline) {
        if (r.code === 'CASH_SESSION_NOT_FOUND' || r.code === 'CASH_CLOSING_PENDING') void loadCashSession()
        return failed(r, 'No se pudo empezar el cierre.')
      }
    }
    if (!result) {
      await enqueue(
        {
          type: 'CASH_SESSION_CLOSING_START', clientId: newClientId().toLowerCase(), createdAt: cutAt, sourceUserId: user,
          cashClosingStart: { sessionId: open.id, cutAt },
        },
        { type: 'CLOSING_START', sessionId: open.id, cutAt },
        terminal.terminalKey,
      )
      const pending = get().current.pendingClosing
      if (!pending) return { ok: false, error: 'No se pudo empezar el cierre.' }
      result = { ok: true, data: pending, queued: true }
    }
    await saveClosingDraft(result.data.id)
    return result
  } finally {
    set({ busy: false })
  }
}

/* ── Confirmación (EN_CIERRE → CERRADA) ──────────────────────────────────── */

export interface ConfirmClosingInput {
  countedCash: number
  /** Efectivo esperado que calculó el celular (auditoría); null si no lo conoce. */
  posExpectedCash: number | null
  movements: MovementInput[]
  cashierNote?: string
}

export interface ConfirmedClosing {
  /** `closing` null = quedó en la cola del celular (el asiento lo arma el backend al recibirlo). */
  response: CloseSessionResponse
  /** Restante: el del backend si respondió; si no, el calculado en el celular. */
  remaining: number
  queued: boolean
}

let confirming = false

/** Confirma el cierre pendiente. Reintentar es seguro: el id del cierre queda en el borrador. */
export async function confirmClosing(input: ConfirmClosingInput): Promise<CashResult<ConfirmedClosing>> {
  const g = guard()
  if (typeof g === 'string') return { ok: false, error: g }
  const { user, terminal } = g
  if (!hasPermission('POS_CAJA_CERRAR')) return { ok: false, error: 'No tenés permiso para cerrar la caja.' }
  const session = get().current.pendingClosing
  if (!session) return { ok: false, error: 'No hay un cierre pendiente.' }
  if (confirming) return { ok: false, error: 'El cierre ya se está confirmando.' }

  const remaining = remainingCash({ countedCash: input.countedCash, ...closingTotals(input.movements, isCashMethod) })
  if (remaining < 0) return { ok: false, code: 'CASH_REMAINING_NEGATIVE', error: cashError({ code: 'CASH_REMAINING_NEGATIVE' }, '') }

  confirming = true
  set({ busy: true })
  try {
    const note = input.cashierNote?.trim().slice(0, 500)
    const draft = await saveClosingDraft(session.id, { countedCash: input.countedCash, movements: input.movements, cashierNote: note })
    const request: CloseSessionRequest = {
      clientId: draft.clientId,
      countedCash: input.countedCash,
      posExpectedCash: input.posExpectedCash,
      closedAt: await orderedNow(user),
      movements: input.movements,
      ...(note ? { cashierNote: note } : {}),
    }

    let confirmed: ConfirmedClosing | null = null
    if (!(await mustQueue(user))) {
      const r = await closeCashSession(session.id, request)
      if (r.ok) {
        const serverRemaining = r.data?.closing?.remaining
        const left = typeof serverRemaining === 'number' ? serverRemaining : remaining
        const op: CashOp = { type: 'CLOSE', sessionId: session.id, closedAt: request.closedAt, remaining: left }
        await commit(applyCashOp(get().current, op, terminal.terminalKey), { offline: false })
        confirmed = { response: r.data, remaining: left, queued: false }
      } else if (!r.offline) {
        if (r.code === 'CASH_SESSION_NOT_CLOSING' || r.code === 'CASH_SESSION_NOT_FOUND') void loadCashSession()
        return failed(r, 'No se pudo confirmar el cierre.')
      }
    }
    if (!confirmed) {
      await enqueue(
        {
          type: 'CASH_SESSION_CLOSE', clientId: request.clientId, createdAt: request.closedAt, sourceUserId: user,
          cashClose: { sessionId: session.id, ...request },
        },
        { type: 'CLOSE', sessionId: session.id, closedAt: request.closedAt, remaining },
        terminal.terminalKey,
      )
      const closedSession: CashSession = { ...session, status: 'CLOSED', closedAt: request.closedAt }
      confirmed = { response: { session: closedSession, closing: null, duplicate: false, queued: true }, remaining, queued: true }
    }
    // El cierre ya está en el backend o en la cola (que guarda todo lo cargado): el borrador no hace falta.
    await prefRemove(draftKey(session.id))
    await prefRemove(summaryCacheKey(session.id))
    return { ok: true, data: confirmed, queued: confirmed.queued }
  } finally {
    confirming = false
    set({ busy: false })
  }
}
