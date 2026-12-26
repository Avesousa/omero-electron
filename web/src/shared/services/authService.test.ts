import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.fn(async () => ({ success: true, data: {} }))
vi.mock('@/lib/apiClient', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))

import { postLogin, postLoginKey, postLogout } from './authService'

beforeEach(() => {
  apiFetch.mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('authService: cookies same-origin en login / login-key / logout', () => {
  it('postLogin manda credentials same-origin para recibir Set-Cookie', async () => {
    await postLogin({ email: 'a@x.com', password: 'pw' })
    expect(apiFetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
    }))
  })

  it('postLoginKey manda credentials same-origin', async () => {
    await postLoginKey({ tenantId: 't', key: '1234' })
    expect(apiFetch).toHaveBeenCalledWith('/api/auth/login-key', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
    }))
  })

  it('postLogout manda credentials same-origin (la cookie HttpOnly viaja sola)', async () => {
    await postLogout(null)
    expect(apiFetch).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      body: JSON.stringify({}),
    }))
  })
})
