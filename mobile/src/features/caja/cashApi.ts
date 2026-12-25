/**
 * API de caja que usa el celular: solo las rutas que el JWT de caja (`scope=pos`) puede llamar (contrato §8). Ninguna
 * función lanza: devuelven `ApiResult` (con `offline` si no hubo conexión).
 */
import { api } from '../../api/client'
import type { ApiResult } from '../../api/types'
import type { PaymentMethod } from '../../domain/paymentMethods'
import type {
  CashSession, CashSummary, CloseSessionRequest, CloseSessionResponse, CurrentSessions, OpenSessionRequest, SetAsideRule,
} from '../../domain/cash/types'

const enc = encodeURIComponent

export const fetchCurrentSessions = (terminalKey: string): Promise<ApiResult<CurrentSessions>> =>
  api(`/api/cash-sessions/current?terminalKey=${enc(terminalKey)}`)

/** 201 caja nueva; 200 si ya existía ese id o ya hay una abierta para este equipo y usuario (devuelve esa). */
export const openCashSession = (body: OpenSessionRequest): Promise<ApiResult<CashSession>> =>
  api('/api/cash-sessions', { method: 'POST', body })

export const fetchCashSummary = (sessionId: string): Promise<ApiResult<CashSummary>> =>
  api(`/api/cash-sessions/${enc(sessionId)}/summary`)

export const startCashClosing = (sessionId: string, cutAt: string): Promise<ApiResult<CashSession>> =>
  api(`/api/cash-sessions/${enc(sessionId)}/closing/start`, { method: 'POST', body: { cutAt } })

export const closeCashSession = (sessionId: string, body: CloseSessionRequest): Promise<ApiResult<CloseSessionResponse>> =>
  api(`/api/cash-sessions/${enc(sessionId)}/closing`, { method: 'POST', body, timeoutMs: 30_000 })

export const fetchSetAsideRules = (): Promise<ApiResult<SetAsideRule[]>> => api('/api/cash-set-aside-rules')

export const fetchActivePaymentMethods = (): Promise<ApiResult<PaymentMethod[]>> => api('/api/payment-methods/active')

export const fetchConfigValue = (key: string): Promise<ApiResult<{ key: string; value: string | null }>> =>
  api(`/api/business/config/${enc(key)}`)

/** Resumen del día (`DailySummaryDto` del backend; con `byUser=true`, las ventas del usuario). */
export interface DailySummary {
  salesCount: number
  totalAmount: number
  totalCash: number
  totalMP: number
  totalExpenses: number
  paymentsByMethod?: {
    paymentMethodId: string
    name: string
    kind: string
    color: string
    amount: number
    generatesExpense?: boolean
    expenseRate?: number
    expenseAmount?: number
    netAmount?: number
  }[]
  salesByBusiness?: { business: string; amount: number }[]
  credit?: {
    issued?: number
    collected?: number
    pending?: number
    collectionsByMethod?: { paymentMethodId: string; name: string; color: string; amount: number }[]
  }
}

export const fetchDailySummary = (): Promise<ApiResult<DailySummary>> => api('/api/dashboard/daily-summary?byUser=true')
