import { beforeEach, describe, expect, it, vi } from 'vitest'

const prefs: Record<string, unknown> = {}
const secrets: Record<string, string> = {}
vi.mock('../native/prefs', () => ({
  prefGet: async (k: string) => prefs[k] ?? null,
  prefSet: async (k: string, v: unknown) => void (prefs[k] = v),
  prefRemove: async (k: string) => void delete prefs[k],
  prefKeys: async () => Object.keys(prefs),
}))
vi.mock('../native/secureStore', () => ({
  secureGet: async (k: string) => secrets[k] ?? null,
  secureSet: async (k: string, v: string) => void (secrets[k] = v),
  secureRemove: async (k: string) => void delete secrets[k],
}))
vi.mock('../native/device', () => ({
  getDeviceInfo: async () => ({ deviceId: 'd1', name: 'Celular', platform: 'android', appVersion: 't' }),
}))
vi.mock('../native/biometric', () => ({ biometricEnabled: async () => false }))

import { setFetch } from '../api/client'
import { bootSession, login, logout, setSessionHooks, useSession } from './session'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const loginAs = (tenantId: string) =>
  setFetch(async () =>
    json(200, {
      success: true,
      data: {
        accessToken: 't',
        expiresIn: 900,
        deviceSecret: 's',
        user: { id: '1', name: 'Ana', email: 'a@x', role: 'CAJERO', tenantId, permissions: [] },
      },
    }),
  )

describe('sesión y cambio de negocio', () => {
  let wipes = 0
  let signOuts = 0
  beforeEach(() => {
    for (const k of Object.keys(prefs)) delete prefs[k]
    wipes = 0
    signOuts = 0
    setSessionHooks({ businessChange: async () => void wipes++, signOut: () => void signOuts++ })
  })

  it('el primer ingreso no borra nada', async () => {
    loginAs('A')
    await login('a@x', 'secreta12')
    expect(useSession.getState().status).toBe('signed-in')
    expect(wipes).toBe(0)
    expect(prefs['session.lastTenantId']).toBe('A')
  })

  it('volver a entrar con el mismo negocio no borra nada', async () => {
    loginAs('A')
    await login('a@x', 'secreta12')
    await logout()
    await login('a@x', 'secreta12')
    expect(wipes).toBe(0)
    expect(signOuts).toBe(1)
  })

  it('entrar con otro negocio borra los datos del anterior', async () => {
    loginAs('A')
    await login('a@x', 'secreta12')
    await logout()
    loginAs('B')
    await login('b@x', 'secreta12')
    expect(wipes).toBe(1)
    expect(prefs['session.lastTenantId']).toBe('B')
  })

  it('recuerda el nombre de quien entró para saludarlo, aun después de cerrar sesión', async () => {
    loginAs('A')
    await login('a@x', 'secreta12')
    expect(useSession.getState().lastName).toBe('Ana')
    await logout()
    useSession.setState({ lastName: null })
    await bootSession()
    expect(useSession.getState()).toMatchObject({ status: 'signed-out', lastName: 'Ana' })
  })
})
