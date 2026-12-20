/**
 * API de caja que usa el POS. SOLO las rutas que el JWT de caja (`scope=pos`) puede llamar (contrato §8; ver
 * `lib/device/allowlist.contract.test.ts`). En el POS de escritorio los `POST` van al outbox local y `current` se
 * resuelve también sin conexión; en web van directo al backend. Ninguna función lanza.
 * Las rutas van como literales con `${id}`: de ellos las lee el contrato de la allowlist.
 */
import { apiFetch, type ApiResult } from '@/lib/apiClient'
import { CASH_OFFLINE_MESSAGE, cashError } from './cashErrors'
import type {
  CashFund, CashSession, CashSummary, CloseSessionRequest, CloseSessionResponse, CurrentSessions, OpenSessionRequest,
  StartClosingRequest,
} from './types'

async function call<T>(path: string, fallback: string, options?: RequestInit): Promise<ApiResult<T>> {
  try {
    const r = await apiFetch<T>(path, options)
    return r.success ? r : { ...r, error: cashError(r, fallback) }
  } catch {
    return { success: false, error: CASH_OFFLINE_MESSAGE }
  }
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

export function fetchCurrentSessions(terminalKey: string): Promise<ApiResult<CurrentSessions>> {
  return call(`/api/cash-sessions/current?terminalKey=${encodeURIComponent(terminalKey)}`, 'No se pudo consultar la caja.')
}

/** 201 caja nueva; 200 si ya existía ese id o ya hay una abierta para este equipo y usuario (devuelve esa). */
export function openCashSession(request: OpenSessionRequest): Promise<ApiResult<CashSession>> {
  return call('/api/cash-sessions', 'No se pudo iniciar la caja.', post(request))
}

export function fetchCashSummary(sessionId: string): Promise<ApiResult<CashSummary>> {
  const id = encodeURIComponent(sessionId)
  return call(`/api/cash-sessions/${id}/summary`, 'No se pudo cargar el resumen de la caja.')
}

export function startCashClosing(sessionId: string, request: StartClosingRequest): Promise<ApiResult<CashSession>> {
  const id = encodeURIComponent(sessionId)
  return call(`/api/cash-sessions/${id}/closing/start`, 'No se pudo iniciar el cierre.', post(request))
}

export function closeCashSession(sessionId: string, request: CloseSessionRequest): Promise<ApiResult<CloseSessionResponse>> {
  const id = encodeURIComponent(sessionId)
  return call(`/api/cash-sessions/${id}/closing`, 'No se pudo confirmar el cierre.', post(request))
}

/** Fondos del negocio (los lee el cierre con `POS_CAJA_CERRAR`); sin conexión el servidor local los sirve de su caché. */
export function fetchCashFunds(): Promise<ApiResult<CashFund[]>> {
  return call('/api/cash-funds', 'No se pudieron cargar los fondos.')
}
