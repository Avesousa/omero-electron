/**
 * Caja del cajero en este equipo (contrato de caja): estado (`none` | `open` | `closing-pending`), apertura manual (tecla
 * I) y automática, vínculo de ventas / gastos / cobros con la caja, corte, confirmación del cierre y borrador.
 *
 * Reglas:
 *  - **La venta nunca se frena por la caja**: la apertura automática es en segundo plano y, si falla, la venta sale sin
 *    caja (el backend la asigna a la caja automática del día).
 *  - Con el control apagado (o sin permiso `POS_CAJA_ABRIR`) no hace ninguna request y `link` es undefined: las ventas
 *    salen exactamente como antes.
 *  - Puede haber a la vez una caja abierta y un cierre pendiente (la anterior): el estado es `closing-pending`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { closeCashSession, fetchCurrentSessions, fetchCashFunds, openCashSession, startCashClosing } from '@/lib/cash/cashApi'
import { deleteCashDraft, loadCashDraft, saveCashDraft, type CashClosingDraft, type DraftScope } from '@/lib/cash/draftStore'
import type { CashLink } from '@/lib/cash/movementLink'
import { resolveTerminal, type CashTerminal } from '@/lib/cash/terminal'
import type { CashMovementFields, CashSession, CloseSessionResponse, CurrentSessions, MovementInput, MpReserveInput } from '@/lib/cash/types'
import { formatDateTimeTz } from '@/lib/tenantTime'
import { useAuth } from '@/shared/contexts/auth'
import { useHasPermission } from '@/shared/hooks/useHasPermission'
import { newClientId } from '../utils/credit'

export type CashStatus = 'none' | 'open' | 'closing-pending'

export type CashResultOf<T> = { ok: true; data: T } | { ok: false; error: string; code?: string }

export interface OpenedCash {
  session: CashSession
  /** false = ya había una caja abierta (se devolvió esa). */
  created: boolean
}

export interface ConfirmClosingInput {
  countedCash: number
  /** Efectivo esperado que calculó el POS (queda para auditoría); null si no lo conoce. */
  posExpectedCash: number | null
  movements: MovementInput[]
  mpReserves?: MpReserveInput[]
  cashierNote?: string
}

export type DraftPatch = Partial<Pick<CashClosingDraft, 'step' | 'countedCash' | 'countLocked' | 'movements' | 'mpReserves' | 'cashierNote'>>

export const CASH_REFRESH_MS = 60_000
/** Tras una apertura automática fallida no se reintenta sola durante este tiempo (cada escaneo la volvería a pedir). */
export const AUTO_RETRY_MS = 30_000
/** Cuánto espera un movimiento a una apertura en vuelo antes de enviarse igual. */
export const FIELDS_WAIT_MS = 2_000

export const AUTO_OPENED_MESSAGE = 'Se inició la caja'
export const MANUAL_OPENED_MESSAGE = 'Caja iniciada'
export const ALREADY_OPEN_MESSAGE = 'La caja ya está abierta'
export const AUTO_OPEN_FAILED_MESSAGE = 'No se pudo iniciar la caja. Podés seguir vendiendo.'
export const NO_OPEN_PERMISSION_MESSAGE = 'No tenés permiso para iniciar la caja.'
export const NO_CLOSE_PERMISSION_MESSAGE = 'No tenés permiso para cerrar la caja.'
const INACTIVE_MESSAGE = 'El control de caja no está disponible.'

/** «la caja del 21/11 08:12»: cómo se nombra una caja (cuándo se abrió, en la hora del negocio). */
export function cashSessionLabel(session: Pick<CashSession, 'openedAt'>): string {
  const day = formatDateTimeTz(session.openedAt, { day: '2-digit', month: '2-digit' })
  const time = formatDateTimeTz(session.openedAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return `la caja del ${day} ${time}`
}

/** Bloqueo R3: un solo cierre pendiente por equipo y usuario. */
export function pendingClosingMessage(session: Pick<CashSession, 'openedAt'>): string {
  return `Primero terminá el cierre de ${cashSessionLabel(session)}`
}

interface State extends CurrentSessions {
  /** Ya se conoce el estado de las cajas. */
  ready: boolean
}

const EMPTY: State = { open: null, pendingClosing: null, suggestedOpeningAmount: null, ready: false }

export interface UseCashSessionOptions {
  /** Control de caja activado en la configuración del negocio. */
  enabled: boolean
  showNotification?: (message: string, type: 'success' | 'error' | 'info') => void
  /** Cuando cambia (conexión, cola subida) se relee el estado. */
  refreshKey?: unknown
  /** El backend respondió que el control está apagado: releer la configuración. */
  onControlDisabled?: () => void
}

export function useCashSession(options: UseCashSessionOptions) {
  const { enabled, refreshKey } = options
  const { user } = useAuth()
  const canOpen = useHasPermission('POS_CAJA_ABRIR')
  const canClose = useHasPermission('POS_CAJA_CERRAR')
  const active = enabled && canOpen && !!user?.id

  const [state, setState] = useState<State>(EMPTY)
  const [opening, setOpening] = useState(false)
  const [closingBusy, setClosingBusy] = useState(false)

  // Todo lo que leen los callbacks vive en refs: el teclado y los envíos necesitan el valor del instante.
  const stateRef = useRef(state)
  const live = useRef({ active, canClose, user, ...options })
  live.current = { active, canClose, user, ...options }
  const mounted = useRef(true)
  /** Cambia con cada operación propia: una lectura empezada antes ya no vale. */
  const epoch = useRef(0)
  const terminalRef = useRef<CashTerminal | null>(null)
  const openingRef = useRef<{ id: string; promise: Promise<CashResultOf<OpenedCash>> } | null>(null)
  /** Corte en curso: la apertura de la caja nueva espera a que llegue primero. */
  const cutRef = useRef<Promise<void> | null>(null)
  const confirmingRef = useRef(false)
  const lastCut = useRef(0)
  /** Caja recién cortada: la próxima apertura la informa (`cutSessionId`). */
  const cutSession = useRef<string | null>(null)
  const autoFailedAt = useRef(0)
  const draftQueue = useRef<Promise<unknown>>(Promise.resolve())

  const commit = useCallback((update: (s: State) => State) => {
    stateRef.current = update(stateRef.current)
    if (mounted.current) setState(stateRef.current)
  }, [])

  const getTerminal = useCallback(async () => {
    const terminal = await resolveTerminal()
    if (terminal) terminalRef.current = terminal
    return terminal
  }, [])

  const controlDisabled = useCallback((code: string | undefined) => {
    if (code === 'CASH_CONTROL_DISABLED') live.current.onControlDisabled?.()
  }, [])

  const refresh = useCallback(async () => {
    if (!live.current.active) return
    const started = epoch.current
    const terminal = await getTerminal()
    if (!terminal) return
    const r = await fetchCurrentSessions(terminal.terminalKey)
    if (!mounted.current || !live.current.active || started !== epoch.current) return
    if (!r.success) return controlDisabled(r.code) // sin conexión o error: se conserva lo conocido
    if (!r.data || typeof r.data !== 'object' || !('open' in r.data)) return
    const { open, pendingClosing, suggestedOpeningAmount } = r.data
    commit(() => ({ open, pendingClosing, suggestedOpeningAmount, ready: true }))
  }, [commit, controlDisabled, getTerminal])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Otro usuario, o el control apagado: no queda nada de la caja en pantalla (el borrador guardado se conserva).
  useEffect(() => {
    epoch.current++
    autoFailedAt.current = 0
    cutSession.current = null
    commit(() => EMPTY)
  }, [user?.id, active, commit])

  useEffect(() => {
    if (!active) return
    void refresh()
    const timer = setInterval(() => void refresh(), CASH_REFRESH_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, user?.id, refreshKey, refresh])

  // Escritorio: deja los fondos en la caché del servidor local para calcular los sugeridos sin conexión.
  useEffect(() => {
    if (!active || !canClose) return
    void getTerminal().then(terminal => {
      if (terminal?.terminalKind === 'DESKTOP') void fetchCashFunds()
    })
  }, [active, canClose, getTerminal, refreshKey])

  const openSession = useCallback((input: { kind: 'MANUAL' | 'AUTO'; openingAmount?: number }): Promise<CashResultOf<OpenedCash>> => {
    if (!live.current.active) return Promise.resolve({ ok: false, error: INACTIVE_MESSAGE })
    if (openingRef.current) return openingRef.current.promise
    const current = stateRef.current.open
    if (current) return Promise.resolve({ ok: true, data: { session: current, created: false } })

    const id = newClientId().toLowerCase()
    const requestedAt = Date.now()
    epoch.current++
    setOpening(true)

    const run = async (): Promise<CashResultOf<OpenedCash>> => {
      if (cutRef.current) {
        await cutRef.current
        const restored = stateRef.current.open // el corte falló: sigue la caja anterior
        if (restored) return { ok: true, data: { session: restored, created: false } }
      }
      const terminal = await getTerminal()
      if (!terminal) return { ok: false, error: 'No se pudo identificar este equipo. Probá de nuevo.' }
      const cutSessionId = stateRef.current.pendingClosing?.id ?? cutSession.current
      const r = await openCashSession({
        ...(cutSessionId ? { cutSessionId } : {}),
        id,
        ...terminal,
        // Siempre posterior al corte de la caja anterior (el envío respeta ese orden).
        openedAt: new Date(Math.max(requestedAt, lastCut.current + 1)).toISOString(),
        ...(input.openingAmount !== undefined ? { openingAmount: input.openingAmount } : {}),
        kind: input.kind,
      })
      if (!r.success) {
        controlDisabled(r.code)
        return { ok: false, error: r.error, code: r.code }
      }
      if (!r.data?.id) return { ok: false, error: 'No se pudo iniciar la caja.' }
      cutSession.current = null
      if (live.current.active) commit(s => ({ ...s, open: r.data }))
      return { ok: true, data: { session: r.data, created: r.data.id === id } }
    }

    const promise = run()
      .catch((): CashResultOf<OpenedCash> => ({ ok: false, error: 'No se pudo iniciar la caja.' }))
      .finally(() => {
        openingRef.current = null
        epoch.current++
        if (mounted.current) setOpening(false)
      })
    openingRef.current = { id, promise }
    return promise
  }, [commit, controlDisabled, getTerminal])

  /** Apertura automática (se escaneó o tipeó un código sin caja). No bloquea ni lanza. */
  const ensureOpen = useCallback(() => {
    if (!live.current.active || stateRef.current.open || openingRef.current) return
    if (Date.now() - autoFailedAt.current < AUTO_RETRY_MS) return
    void openSession({ kind: 'AUTO' }).then(r => {
      if (r.ok) {
        autoFailedAt.current = 0
        if (r.data.created) live.current.showNotification?.(AUTO_OPENED_MESSAGE, 'success')
      } else {
        autoFailedAt.current = Date.now()
        if (r.code !== 'CASH_CONTROL_DISABLED') live.current.showNotification?.(AUTO_OPEN_FAILED_MESSAGE, 'error')
      }
    })
  }, [openSession])

  /** Apertura con la tecla I. Sin monto, el fondo es el propuesto (lo calcula el backend). */
  const openManual = useCallback(async (openingAmount?: number): Promise<CashResultOf<OpenedCash>> => {
    const r = await openSession({ kind: 'MANUAL', ...(openingAmount !== undefined ? { openingAmount } : {}) })
    const notify = live.current.showNotification
    if (!r.ok) notify?.(r.error, 'error')
    else if (r.data.created) notify?.(MANUAL_OPENED_MESSAGE, 'success')
    else notify?.(ALREADY_OPEN_MESSAGE, 'info')
    return r
  }, [openSession])

  const getFields = useCallback(async (): Promise<CashMovementFields> => {
    if (!live.current.active) return {}
    ensureOpen() // también un gasto o un cobro sin caja abierta la inician
    const pending = openingRef.current
    if (pending) {
      await Promise.race([pending.promise, new Promise(resolve => setTimeout(resolve, FIELDS_WAIT_MS))])
    }
    const terminal = terminalRef.current
    const desktop = terminal?.terminalKind === 'DESKTOP'
    // En el escritorio una apertura todavía en vuelo ya sirve: el backend crea la caja si llega antes el movimiento.
    // En web no: el backend rechazaría una caja que aún no existe.
    const id = stateRef.current.open?.id ?? (desktop ? openingRef.current?.id : undefined)
    return {
      ...(id ? { cashSessionId: id } : {}),
      ...(desktop && terminal ? { cashTerminalKey: terminal.terminalKey } : {}),
    }
  }, [ensureOpen])

  const link = useMemo<CashLink | undefined>(
    () => (active ? { getFields, onStale: () => void refresh() } : undefined),
    [active, getFields, refresh],
  )

  /* ── Borrador del cierre pendiente ─────────────────────────────────────── */

  const draftTarget = useCallback((): { scope: DraftScope; sessionId: string } | null => {
    const session = stateRef.current.pendingClosing
    const owner = live.current.user
    if (!session || !owner) return null
    return { scope: { tenantId: owner.tenantId, userId: owner.id, terminalKind: session.terminalKind }, sessionId: session.id }
  }, [])

  /** Las operaciones del borrador van en fila: un guardado viejo no puede pisar uno nuevo. */
  const queueDraft = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = draftQueue.current.then(task, task)
    draftQueue.current = next.catch(() => {})
    return next
  }, [])

  const loadDraft = useCallback((): Promise<CashClosingDraft | null> => {
    const target = draftTarget()
    if (!target) return Promise.resolve(null)
    return queueDraft(() => loadCashDraft(target.scope, target.sessionId))
  }, [draftTarget, queueDraft])

  /** Guarda (mezclando con lo ya cargado) el borrador del cierre pendiente. */
  const saveDraft = useCallback((patch: DraftPatch = {}): Promise<CashClosingDraft | null> => {
    const target = draftTarget()
    if (!target) return Promise.resolve(null)
    return queueDraft(async () => {
      const previous = await loadCashDraft(target.scope, target.sessionId)
      const draft: CashClosingDraft = {
        movements: [],
        ...previous,
        ...patch,
        sessionId: target.sessionId,
        clientId: previous?.clientId ?? newClientId().toLowerCase(),
        updatedAt: new Date().toISOString(),
      }
      await saveCashDraft(target.scope, draft)
      return draft
    })
  }, [draftTarget, queueDraft])

  const discardDraft = useCallback((): Promise<void> => {
    const target = draftTarget()
    if (!target) return Promise.resolve()
    return queueDraft(() => deleteCashDraft(target.scope, target.sessionId))
  }, [draftTarget, queueDraft])

  /* ── Cierre ────────────────────────────────────────────────────────────── */

  /** El corte: la caja abierta pasa a EN_CIERRE y se abre una nueva para seguir vendiendo. */
  const startClosing = useCallback(async (): Promise<CashResultOf<CashSession>> => {
    if (!live.current.active) return { ok: false, error: INACTIVE_MESSAGE }
    if (!live.current.canClose) return { ok: false, error: NO_CLOSE_PERMISSION_MESSAGE }
    if (cutRef.current) return { ok: false, error: 'El cierre ya se está iniciando.' }
    if (openingRef.current) await openingRef.current.promise

    const { open, pendingClosing, suggestedOpeningAmount } = stateRef.current
    if (pendingClosing) return { ok: false, code: 'CASH_CLOSING_PENDING', error: pendingClosingMessage(pendingClosing) }
    if (!open) return { ok: false, error: 'No hay una caja abierta para cerrar.' }

    const cutAt = new Date().toISOString()
    let release!: () => void
    cutRef.current = new Promise<void>(resolve => { release = resolve })
    epoch.current++
    setClosingBusy(true)
    // Desde este instante lo nuevo ya no es de esta caja.
    commit(s => ({ ...s, open: null, pendingClosing: { ...open, status: 'CLOSING', cutAt }, suggestedOpeningAmount: null }))

    let session: CashSession
    try {
      const r = await startCashClosing(open.id, { cutAt })
      if (!r.success) {
        commit(s => ({ ...s, open, pendingClosing: null, suggestedOpeningAmount }))
        controlDisabled(r.code)
        void Promise.resolve().then(refresh)
        return { ok: false, error: r.error, code: r.code }
      }
      session = r.data
      lastCut.current = Date.parse(cutAt)
      cutSession.current = session.id
      commit(s => ({ ...s, pendingClosing: session }))
    } finally {
      cutRef.current = null
      release()
      epoch.current++
      if (mounted.current) setClosingBusy(false)
    }

    await saveDraft()
    await openSession({ kind: 'AUTO' }) // si falla, se vuelve a intentar con la próxima venta
    return { ok: true, data: session }
  }, [commit, controlDisabled, openSession, refresh, saveDraft])

  /** Confirma el cierre pendiente. Reintentar es seguro: el id del cierre queda en el borrador. */
  const confirmClosing = useCallback(async (input: ConfirmClosingInput): Promise<CashResultOf<CloseSessionResponse>> => {
    if (!live.current.active) return { ok: false, error: INACTIVE_MESSAGE }
    if (!live.current.canClose) return { ok: false, error: NO_CLOSE_PERMISSION_MESSAGE }
    const target = draftTarget()
    if (!target) return { ok: false, error: 'No hay un cierre pendiente.' }
    if (confirmingRef.current) return { ok: false, error: 'El cierre ya se está confirmando.' }

    confirmingRef.current = true
    setClosingBusy(true)
    try {
      const note = input.cashierNote?.trim()
      const draft = await saveDraft({ countedCash: input.countedCash, movements: input.movements, mpReserves: input.mpReserves ?? [], cashierNote: note })
      if (!draft) return { ok: false, error: 'No hay un cierre pendiente.' }
      epoch.current++
      const r = await closeCashSession(target.sessionId, {
        clientId: draft.clientId,
        countedCash: input.countedCash,
        posExpectedCash: input.posExpectedCash,
        closedAt: new Date().toISOString(),
        movements: input.movements,
        ...(input.mpReserves?.length ? { mpReserves: input.mpReserves } : {}),
        ...(note ? { cashierNote: note } : {}),
      })
      epoch.current++
      if (!r.success) {
        controlDisabled(r.code)
        if (r.code === 'CASH_SESSION_NOT_CLOSING' || r.code === 'CASH_SESSION_NOT_FOUND') void refresh()
        return { ok: false, error: r.error, code: r.code }
      }
      commit(s => ({ ...s, pendingClosing: null }))
      // En el escritorio sin subir todavía, el borrador lo borra el servidor local cuando el backend confirma.
      if (!r.data.queued) await queueDraft(() => deleteCashDraft(target.scope, target.sessionId))
      void refresh()
      return { ok: true, data: r.data }
    } finally {
      confirmingRef.current = false
      if (mounted.current) setClosingBusy(false)
    }
  }, [commit, controlDisabled, draftTarget, queueDraft, refresh, saveDraft])

  const status: CashStatus = state.pendingClosing ? 'closing-pending' : state.open ? 'open' : 'none'

  return {
    /** Control activado en el negocio (muestra la tecla I). */
    enabled,
    /** Activado y con permiso: la caja está en uso. */
    active,
    ready: state.ready,
    status,
    open: state.open,
    pendingClosing: state.pendingClosing,
    suggestedOpeningAmount: state.suggestedOpeningAmount,
    opening,
    closingBusy,
    canClose,
    link,
    refresh,
    openSession,
    openManual,
    ensureOpen,
    startClosing,
    confirmClosing,
    loadDraft,
    saveDraft,
    discardDraft,
  }
}
