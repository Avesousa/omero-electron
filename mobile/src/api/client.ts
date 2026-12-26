import { API_URL } from '../config'
import { ACCOUNT_NOTICE_MSG, isAccountNotice } from '../domain/accountNotice'
import type { ApiEnvelope, ApiResult } from './types'

export const MSG_OFFLINE = 'Sin conexión con el servidor. Probá de nuevo en unos instantes.'
export const MSG_SESSION = 'Sesión vencida. Ingresá de nuevo.'

/**
 * Quién provee el token y cómo se renueva. Lo registra la sesión al arrancar (así el cliente no depende del estado).
 * `renew` devuelve true si consiguió un token nuevo.
 */
export interface AuthProvider {
  token(): string | null
  renew(): Promise<boolean>
  onLost(): void
}

/** Lo llama el cliente cuando el servidor responde con un aviso de plan o de pago (ver domain/accountNotice). */
let onAccountNotice: (() => void) | null = null
export function setAccountNoticeHandler(fn: (() => void) | null): void {
  onAccountNotice = fn
}

let auth: AuthProvider | null = null
export function setAuthProvider(p: AuthProvider | null): void {
  auth = p
}

type FetchLike = typeof fetch
let fetchImpl: FetchLike = (...a) => fetch(...a)
/** Solo tests. */
export function setFetch(f: FetchLike): void {
  fetchImpl = f
}

export interface ApiOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  /** No adjuntar token ni renovar (rutas de login/registro). */
  anonymous?: boolean
  timeoutMs?: number
}

/** Llamada al backend: arma URL, token, JSON, desenvuelve el sobre y renueva la sesión UNA vez ante un 401. */
export async function api<T>(path: string, opts: ApiOptions = {}, retried = false): Promise<ApiResult<T>> {
  const { body, anonymous, timeoutMs = 20_000, headers, ...rest } = opts
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const token = anonymous ? null : auth?.token() ?? null
  let res: Response
  try {
    res = await fetchImpl(`${API_URL}${path}`, {
      ...rest,
      signal: rest.signal ?? ctrl.signal,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    return { ok: false, status: 0, error: MSG_OFFLINE, offline: true }
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 401 && !anonymous && !retried && auth) {
    if (await auth.renew()) return api<T>(path, opts, true)
    auth.onLost()
    return { ok: false, status: 401, error: MSG_SESSION, code: 'SESSION_LOST' }
  }

  let env: ApiEnvelope<T> | null = null
  try {
    env = (await res.json()) as ApiEnvelope<T>
  } catch {
    env = null
  }
  if (res.ok && env && env.success !== false) return { ok: true, data: env.data as T, status: res.status }
  if (isAccountNotice(env?.code)) {
    onAccountNotice?.()
    return { ok: false, status: res.status, error: ACCOUNT_NOTICE_MSG, code: env?.code }
  }
  return {
    ok: false,
    status: res.status,
    error: env?.error || (res.status >= 500 ? 'El servidor tuvo un problema. Reintentá.' : `Error ${res.status}`),
    code: env?.code,
  }
}
