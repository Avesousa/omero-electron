export interface User {
  id: string
  name: string
  email: string
  /** Nombre del rol asignado (ej. "omero-admin"), no un enum fijo — ver shared/permissions.ts. */
  role: string
  tenantId: string
  /** Permisos efectivos al momento del login/rotación — no se actualizan hasta la próxima. */
  permissions: string[]
}

export interface LoginData{
  accessToken: string
  /** Presente en etapa A; el cliente web ya no lo persiste. Puede faltar cuando el backend deje de devolverlo. */
  refreshToken?: string
  expiresIn: string
  user: User
  /** Si el negocio ofrece login con clave numérica (backend nuevo; ausente = no). */
  quickKeyLoginEnabled?: boolean
}

/** El backend respondió 409 SESSION_ACTIVE (solo modo web): hay otra sesión web abierta. */
export interface SessionConflict {
  /** Última actividad de la otra sesión (ISO), si el backend la informó. */
  lastSeenAt?: string
}

export interface AuthState {
  user: User | null
  isAuthenticated: boolean
  isLoading: boolean
  error: string | null
}

/** Login con email + contraseña (siempre disponible; obligatorio la primera vez en una caja). */
export interface EmailCredentials {
  email: string
  password: string
  redirectTo?: string
}

/** Login con clave numérica: tenant guardado en la caja + clave. */
export interface KeyCredentials {
  tenantId: string
  key: string
  redirectTo?: string
}

export type LoginCredentials = EmailCredentials | KeyCredentials

export interface AuthContextValue extends AuthState {
  login: (credentials: LoginCredentials) => Promise<void>
  logout: () => void
  /** Vuelve a leer la sesión guardada (cookie/sessionStorage) y actualiza el estado. true si hay sesión vigente. */
  syncSession: () => boolean
  /** Solo modo web: no nulo mientras se espera que el usuario decida si cierra la otra sesión. Siempre null en una caja. */
  sessionConflict: SessionConflict | null
  /** Reintenta el login con `replaceSession: true` (cierra la otra sesión). */
  confirmReplaceSession: () => Promise<void>
  dismissSessionConflict: () => void
}
