/**
 * Asistente de cierre del cierre pendiente: carga y guarda el borrador en cada paso, mantiene el resumen de la caja y
 * confirma el cierre. La lógica de pasos y teclas vive en `lib/closingWizard` (pura). La pantalla del POS le pasa las
 * teclas mientras está abierto.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCashFunds } from '@/lib/cash/cashApi'
import { isFallbackMethod, type PaymentMethod } from '@/shared/constants/paymentMethods'
import type { CashConfig } from '@/lib/cash/config'
import type { CashFund, CashSession, CloseSessionResponse } from '@/lib/cash/types'
import {
  CASH_EXPENSE_METHOD, closingPreview, draftFromState, lockSeenCount, movementsOf, mpReservesOf, stateFromDraft, wizardKey, withdrawalRows, wizardRemaining,
  MAX_DESCRIPTION, MAX_NOTE, WIZARD_ERRORS,
  type ClosingPreview, type ExpenseMethod, type WizardState,
} from '../lib/closingWizard'
import { newClientId } from '../utils/credit'
import type { useCashSession } from './useCashSession'
import { useCashSummary } from './useCashSummary'

type Cash = ReturnType<typeof useCashSession>

export const CLOSING_PENDING_NOTICE = 'El cierre queda pendiente: retomalo desde TAB.'
export const CLOSING_GONE_NOTICE = 'Ese cierre ya no está pendiente.'

export interface ClosingResult {
  response: CloseSessionResponse
  /** Cálculo del POS al confirmar (lo único disponible sin conexión). */
  preview: ClosingPreview
}

interface Options {
  cash: Cash
  config: CashConfig
  /** Medios de pago activos del negocio. */
  methods: PaymentMethod[]
  showNotification: (message: string, type: 'success' | 'error' | 'info') => void
}

/** Medios para un gasto al cierre: efectivo y los demás medios reales (el crédito no paga gastos). */
export function expenseMethods(methods: PaymentMethod[]): ExpenseMethod[] {
  return [
    CASH_EXPENSE_METHOD,
    ...methods
      .filter(m => m.kind !== 'CASH' && m.kind !== 'CREDIT' && !isFallbackMethod(m))
      .map(m => ({ id: m.id, name: m.name, kind: m.kind })),
  ]
}

export function useClosingWizard({ cash, config, methods, showNotification }: Options) {
  const [isOpen, setOpen] = useState(false)
  const [state, setState] = useState<WizardState | null>(null)
  const [session, setSession] = useState<CashSession | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<ClosingResult | null>(null)
  /** Cambia cada vez que se pide escribir en el campo de texto (tecla *). */
  const [focusRequest, setFocusRequest] = useState(0)
  const stateRef = useRef<WizardState | null>(null)
  const submittingRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  const visible = isOpen && cash.active
  const pending = cash.pendingClosing
  const pendingId = pending?.id ?? null
  const summary = useCashSummary(visible && !result ? pendingId : null)
  const expenses = expenseMethods(methods)
  // Fondos del negocio (con conexión o de la caché del servidor local): sirven para reconocer el fondo General.
  const [funds, setFunds] = useState<CashFund[] | null>(null)
  useEffect(() => {
    if (!visible || !pendingId) return
    let cancelled = false
    void fetchCashFunds().then(r => {
      if (!cancelled && r.success && Array.isArray(r.data)) setFunds(r.data)
    })
    return () => {
      cancelled = true
    }
  }, [visible, pendingId])
  const rows = state ? withdrawalRows(summary.summary, state, funds) : []
  // A ciegas: lo dice la configuración o el propio resumen del backend.
  const blind = !config.showExpected || summary.summary?.showExpected === false

  const commit = useCallback((next: WizardState | null) => {
    stateRef.current = next
    setState(next)
  }, [])

  const reset = useCallback(() => {
    setOpen(false)
    commit(null)
    setSession(null)
    setResult(null)
    setError(null)
  }, [commit])

  /** Abre el asistente sobre el cierre pendiente (retoma el borrador). */
  const open = useCallback((target: CashSession) => {
    reset()
    setSession(target)
    setOpen(true)
  }, [reset])

  const { loadDraft, saveDraft } = cash
  // También un borrador retomado en la confirmación (o el control pasado a ciegas estando ahí) bloquea el conteo.
  useEffect(() => {
    const current = stateRef.current
    if (!current) return
    const locked = lockSeenCount(current, blind)
    if (locked !== current) commit(locked)
  }, [state, blind, commit])

  useEffect(() => {
    if (!visible || !pendingId || stateRef.current || result) return
    let cancelled = false
    void loadDraft().then(draft => {
      if (!cancelled && !stateRef.current) commit(stateFromDraft(draft))
    })
    return () => {
      cancelled = true
    }
  }, [visible, pendingId, result, loadDraft, commit])

  // Borrador por paso: cada cambio queda guardado (en fila, así uno viejo no pisa uno nuevo).
  const loaded = summary.summary
  useEffect(() => {
    const current = stateRef.current
    if (!visible || !current || result || submittingRef.current) return
    void saveDraft(draftFromState(current, withdrawalRows(loaded, current, funds)))
  }, [visible, state, loaded, result, funds, saveDraft])

  // El cierre dejó de estar pendiente (lo cerró un administrador, o ya se había confirmado).
  useEffect(() => {
    if (!visible || result || submittingRef.current || !cash.ready || pending) return
    reset()
    showNotification(CLOSING_GONE_NOTICE, 'info')
  }, [visible, result, submitting, cash.ready, pending, reset, showNotification])

  const exit = () => {
    const unfinished = !result
    reset()
    if (unfinished) showNotification(CLOSING_PENDING_NOTICE, 'info')
  }

  const submit = async (current: WizardState) => {
    if (submittingRef.current) return
    const currentRows = withdrawalRows(summary.summary, current, funds)
    const preview = closingPreview(summary.summary, current, currentRows, config, expenses)
    submittingRef.current = true
    setSubmitting(true)
    setError(null)
    const r = await cash.confirmClosing({
      countedCash: preview.countedCash ?? 0,
      posExpectedCash: preview.expected,
      movements: movementsOf(current, currentRows),
      mpReserves: mpReservesOf(current, currentRows),
      cashierNote: current.note.trim() || undefined,
    })
    if (r.ok) setResult({ response: r.data, preview })
    else setError(r.error)
    submittingRef.current = false
    setSubmitting(false)
  }

  const pressKey = (key: string) => {
    if (!visible) return
    if (result) {
      if (key === 'Enter' || key === 'Escape' || key === 'Tab') reset()
      return
    }
    if (submittingRef.current) return
    const current = stateRef.current
    if (!current) {
      if (key === 'Escape' || key === 'Tab') exit()
      return
    }
    const currentRows = withdrawalRows(summary.summary, current, funds)
    const preview = closingPreview(summary.summary, current, currentRows, config, expenses)
    const { state: next, effect } = wizardKey(current, key, {
      blind,
      methods: expenses,
      rows: currentRows,
      remaining: wizardRemaining(current, expenses, currentRows),
      summaryStatus: summary.loading ? 'loading' : summary.summary && !summary.error ? 'ready' : 'failed',
      review: preview.reviewTrigger,
      newId: () => newClientId().toLowerCase(),
    })
    commit(next)
    setError(effect?.type === 'error' ? effect.message : null)
    if (!effect) return
    if (effect.type === 'exit') exit()
    else if (effect.type === 'submit') void submit(next)
    else if (effect.type === 'reload') summary.reload()
    else if (effect.type === 'error' && effect.message === WIZARD_ERRORS.noSummary) summary.reload()
    else if (effect.type === 'focus-text') setFocusRequest(n => n + 1)
    else if (effect.type === 'scroll') scrollRef.current?.scrollBy?.({ top: effect.direction * 120 })
  }

  /** Descripción de la línea en carga, o comentario de la diferencia (se escriben con teclado completo). */
  const setText = (field: 'description' | 'note', value: string) => {
    const current = stateRef.current
    if (!current) return
    commit(field === 'note'
      ? { ...current, note: value.slice(0, MAX_NOTE) }
      : { ...current, entry: { ...current.entry, description: value.slice(0, MAX_DESCRIPTION) } })
  }

  return {
    isOpen: visible,
    open,
    exit,
    pressKey,
    setText,
    state,
    rows,
    methods: expenses,
    session: pending ?? session,
    blind,
    summary,
    preview: state ? closingPreview(summary.summary, state, rows, config, expenses) : null,
    error,
    submitting,
    result,
    focusRequest,
    scrollRef,
  }
}

export type ClosingWizard = ReturnType<typeof useClosingWizard>
