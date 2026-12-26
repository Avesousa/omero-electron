/** Sobre estándar del omero-backend. */
export interface ApiEnvelope<T> {
  success: boolean
  data?: T
  error?: string
  code?: string
  errors?: Record<string, string>
}

export type ApiResult<T> =
  | { ok: true; data: T; status: number }
  | { ok: false; status: number; error: string; code?: string; offline?: boolean }

export interface UserDetail {
  id: string
  name: string
  email: string
  role: string
  tenantId: string
  permissions: string[]
  emailVerified?: boolean
}

export interface LoginResponse {
  accessToken: string
  refreshToken?: string | null
  expiresIn: number
  user: UserDetail
  deviceSecret?: string | null
  quickKeyLoginEnabled?: boolean
}

export interface DeviceRefreshResponse {
  accessToken: string
  expiresIn: number
  deviceSecret: string
  deviceExpiresAt?: string
  user: UserDetail
}
