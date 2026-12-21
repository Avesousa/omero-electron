import { create } from 'zustand'
import { api, setAuthProvider } from '../api/client'
import type { DeviceRefreshResponse, LoginResponse, UserDetail } from '../api/types'
import { biometricEnabled } from '../native/biometric'
import { getDeviceInfo } from '../native/device'
import { prefGet, prefRemove, prefSet } from '../native/prefs'
import { secureGet, secureRemove, secureSet } from '../native/secureStore'

/**
 * Sesión de la caja. Igual que la caja de escritorio: el login manda los datos del dispositivo, el backend devuelve un
 * secreto de caja (14 días, se renueva al usarse) que se guarda en el Keystore; el JWT vive solo en memoria y se
 * renueva con POST /api/auth/device/refresh, que rota el secreto.
 */
const SECRET_KEY = 'device.secret'
const USER_KEY = 'session.user'
/** Último negocio que entró en este celular. No se borra al cerrar sesión: sirve para notar que entra otro. */
const LAST_TENANT_KEY = 'session.lastTenantId'
/** Nombre de quien entró por última vez, para saludarlo en el login. Tampoco se borra al cerrar sesión. */
const LAST_NAME_KEY = 'session.lastUserName'

let onBusinessChange: (() => Promise<void>) | null = null
let onSignOut: (() => void) | null = null
/** La app registra qué limpiar cuando entra otro negocio (datos guardados del anterior) y al cerrar sesión. */
export function setSessionHooks(hooks: { businessChange(): Promise<void>; signOut(): void }): void {
  onBusinessChange = hooks.businessChange
  onSignOut = hooks.signOut
}

/** locked = hay caja guardada y la huella / Face ID está activada: el login ofrece entrar con ella. */
export type SessionStatus = 'loading' | 'signed-out' | 'locked' | 'signed-in'

interface SessionState {
  status: SessionStatus
  user: UserDetail | null
  token: string | null
  lostReason: 'expired' | null
  /** Nombre de la última persona que entró en este celular (para el saludo del login). */
  lastName: string | null
}

export const useSession = create<SessionState>(() => ({
  status: 'loading',
  user: null,
  token: null,
  lostReason: null,
  lastName: null,
}))

const set = useSession.setState

async function persist(r: { accessToken: string; user: UserDetail; deviceSecret?: string | null }) {
  const last = await prefGet<string>(LAST_TENANT_KEY)
  if (last !== r.user.tenantId) {
    // Entra otro negocio: nada del anterior (productos, caja, medios de pago) puede quedar a la vista.
    if (last) await onBusinessChange?.()
    await prefSet(LAST_TENANT_KEY, r.user.tenantId)
  }
  if (r.deviceSecret) await secureSet(SECRET_KEY, r.deviceSecret)
  await prefSet(USER_KEY, r.user)
  if (r.user.name) await prefSet(LAST_NAME_KEY, r.user.name)
  set({ status: 'signed-in', user: r.user, token: r.accessToken, lostReason: null, lastName: r.user.name || null })
}

let renewing: Promise<boolean> | null = null

/** Renueva el JWT con el secreto de la caja (single-flight). */
export function renewSession(): Promise<boolean> {
  if (!renewing) {
    renewing = (async () => {
      const deviceSecret = await secureGet(SECRET_KEY)
      if (!deviceSecret) return false
      const r = await api<DeviceRefreshResponse>('/api/auth/device/refresh', {
        method: 'POST',
        body: { deviceSecret },
        anonymous: true,
      })
      if (!r.ok) {
        // Sin red no se pierde la sesión: se reintenta más tarde.
        if (r.offline) return false
        await secureRemove(SECRET_KEY)
        return false
      }
      await persist(r.data)
      return true
    })().finally(() => {
      renewing = null
    })
  }
  return renewing
}

setAuthProvider({
  token: () => useSession.getState().token,
  renew: renewSession,
  onLost: () => {
    void secureRemove(SECRET_KEY)
    set({ status: 'signed-out', token: null, lostReason: 'expired' })
  },
})

/** Al abrir la app: si hay secreto de caja, entra directo. Sin red, entra con el último usuario (modo sin conexión). */
export async function bootSession(): Promise<void> {
  set({ lastName: await prefGet<string>(LAST_NAME_KEY) })
  const secret = await secureGet(SECRET_KEY)
  if (!secret) {
    set({ status: 'signed-out' })
    return
  }
  if ((await biometricEnabled()) === true) {
    set({ status: 'locked', user: await prefGet<UserDetail>(USER_KEY) })
    return
  }
  await enterWithSavedDevice()
}

/** Entra con el secreto guardado (después de la huella, o directo si no está activada). */
export async function enterWithSavedDevice(): Promise<void> {
  const secret = await secureGet(SECRET_KEY)
  if (!secret) {
    set({ status: 'signed-out' })
    return
  }
  if (await renewSession()) return
  const still = await secureGet(SECRET_KEY)
  const user = await prefGet<UserDetail>(USER_KEY)
  if (still && user) set({ status: 'signed-in', user, token: null })
  else set({ status: 'signed-out' })
}

export async function login(email: string, password: string) {
  const device = await getDeviceInfo()
  const r = await api<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: { email: email.trim(), password, device },
    anonymous: true,
  })
  if (r.ok) await persist(r.data)
  return r
}

export async function loginWithKey(tenantId: string, key: string) {
  const device = await getDeviceInfo()
  const r = await api<LoginResponse>('/api/auth/login-key', {
    method: 'POST',
    body: { tenantId, key, device },
    anonymous: true,
  })
  if (r.ok) await persist(r.data)
  return r
}

/** Alta de negocio. El registro no registra la caja, así que después se ingresa con los datos del dispositivo. */
export async function register(businessName: string, email: string, password: string) {
  const r = await api<LoginResponse>('/api/auth/register', {
    method: 'POST',
    body: { businessName: businessName.trim(), email: email.trim(), password },
    anonymous: true,
  })
  if (!r.ok) return r
  return login(email, password)
}

export async function logout(): Promise<void> {
  const deviceSecret = await secureGet(SECRET_KEY)
  if (deviceSecret) await api('/api/auth/device/logout', { method: 'POST', body: { deviceSecret }, anonymous: true })
  await secureRemove(SECRET_KEY)
  await prefRemove(USER_KEY)
  set({ status: 'signed-out', user: null, token: null, lostReason: null })
  onSignOut?.()
}

export const hasPermission = (perm: string): boolean => {
  const u = useSession.getState().user
  return !!u?.permissions?.includes(perm)
}
