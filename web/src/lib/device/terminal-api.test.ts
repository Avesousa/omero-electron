// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../../app/api/%5Flocal/terminal/route'
import * as state from './device-state'

const ID = '5b0e2c1a-1111-4222-8333-444455556666'
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
const withIdentity = (env: Record<string, string>) =>
  vi.spyOn(state, 'getDeviceState').mockReturnValue(new state.DeviceState(env, () => {}))
const data = async () => (await (await GET()).json()).data

describe('GET /api/_local/terminal', () => {
  it('escritorio con caja: informa su id y nombre', async () => {
    vi.stubEnv('OMERO_RUNTIME', 'desktop')
    withIdentity({ OMERO_DEVICE_ID: ID.toUpperCase(), OMERO_DEVICE_NAME: 'Mostrador' })
    expect(await data()).toEqual({ desktop: true, deviceId: ID, name: 'Mostrador' })
  })

  it('escritorio sin identidad (desarrollo)', async () => {
    vi.stubEnv('OMERO_RUNTIME', 'desktop')
    withIdentity({})
    expect(await data()).toEqual({ desktop: true, deviceId: null, name: null })
  })

  it.each(['web', ''])('runtime %j: sin identidad', async (runtime) => {
    vi.stubEnv('OMERO_RUNTIME', runtime)
    withIdentity({ OMERO_DEVICE_ID: ID })
    expect(await data()).toEqual({ desktop: false, deviceId: null, name: null })
  })
})
