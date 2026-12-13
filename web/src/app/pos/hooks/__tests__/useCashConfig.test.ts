import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CASH_CONFIG } from '@/lib/cash/config'
import * as session from '@/lib/sessionManager'
import { useCashConfig } from '../useCashConfig'
import { FakeCash } from './cashFake'

let fake: FakeCash
beforeEach(() => {
  vi.useFakeTimers()
  fake = new FakeCash()
  fake.stubFetch()
  vi.spyOn(session, 'authHeaders').mockReturnValue({})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('useCashConfig', () => {
  it('apagado: solo consulta cash_control_enabled', async () => {
    fake.config = { cash_control_enabled: 'false' }
    const { result } = renderHook(() => useCashConfig())
    await flush()
    expect(result.current.config).toEqual(DEFAULT_CASH_CONFIG)
    expect(fake.calls.map(c => c.path)).toEqual(['/api/business/config/cash_control_enabled'])
  })

  it('activado: lee todas las claves y se relee cada 5 minutos y al volver la conexión', async () => {
    fake.config = { cash_control_enabled: 'true', cash_shortage_threshold: '1000' }
    const { result, rerender } = renderHook(({ k }) => useCashConfig({ refreshKey: k }), { initialProps: { k: 1 } })
    await flush()
    expect(result.current.config).toMatchObject({ enabled: true, shortageThreshold: 1000 })
    expect(fake.calls).toHaveLength(7)
    const same = result.current.config
    await flush(5 * 60_000)
    expect(fake.calls).toHaveLength(14)
    expect(result.current.config).toBe(same) // sin cambios no se redibuja
    fake.config = { cash_control_enabled: 'false' }
    rerender({ k: 2 })
    await flush()
    expect(result.current.config.enabled).toBe(false)
  })

  it('un error conserva lo último conocido', async () => {
    const { result } = renderHook(() => useCashConfig())
    await flush()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x') }))
    await act(async () => { await result.current.reload() })
    expect(result.current.config.enabled).toBe(true)
  })
})
