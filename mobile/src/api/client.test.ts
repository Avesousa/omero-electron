import { describe, it, expect, beforeEach } from 'vitest'
import { api, setAccountNoticeHandler, setAuthProvider, setFetch, MSG_OFFLINE } from './client'
import { ACCOUNT_NOTICE_MSG } from '../domain/accountNotice'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('api', () => {
  beforeEach(() => setAuthProvider(null))

  it('desenvuelve el sobre', async () => {
    setFetch(async () => json(200, { success: true, data: { a: 1 } }))
    expect(await api('/x')).toEqual({ ok: true, data: { a: 1 }, status: 200 })
  })

  it('devuelve el error del backend', async () => {
    setFetch(async () => json(400, { success: false, error: 'mal', code: 'BAD' }))
    expect(await api('/x')).toMatchObject({ ok: false, status: 400, error: 'mal', code: 'BAD' })
  })

  it('cambia los avisos de plan o pago por uno neutro y avisa a la app', async () => {
    let shown = 0
    setAccountNoticeHandler(() => shown++)
    setFetch(async () => json(402, { success: false, error: 'Regularizá el pago en Administración', code: 'SUBSCRIPTION_READ_ONLY' }))
    const r = await api('/x')
    expect(r).toMatchObject({ ok: false, error: ACCOUNT_NOTICE_MSG, code: 'SUBSCRIPTION_READ_ONLY' })
    expect(shown).toBe(1)
    setAccountNoticeHandler(null)
  })

  it('marca offline si falla la red', async () => {
    setFetch(async () => {
      throw new TypeError('fail')
    })
    expect(await api('/x')).toMatchObject({ ok: false, offline: true, error: MSG_OFFLINE })
  })

  it('renueva una vez ante 401 y reintenta con el token nuevo', async () => {
    let token = 'viejo'
    const seen: string[] = []
    setAuthProvider({ token: () => token, renew: async () => ((token = 'nuevo'), true), onLost: () => {} })
    setFetch(async (_u, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>
      seen.push(h.Authorization)
      return h.Authorization === 'Bearer nuevo' ? json(200, { success: true, data: 1 }) : json(401, {})
    })
    expect(await api('/x')).toMatchObject({ ok: true, data: 1 })
    expect(seen).toEqual(['Bearer viejo', 'Bearer nuevo'])
  })

  it('avisa sesión perdida si no puede renovar', async () => {
    let lost = false
    setAuthProvider({ token: () => 't', renew: async () => false, onLost: () => (lost = true) })
    setFetch(async () => json(401, {}))
    expect(await api('/x')).toMatchObject({ ok: false, code: 'SESSION_LOST' })
    expect(lost).toBe(true)
  })
})
