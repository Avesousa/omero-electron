/** Lado renderer de `lib/cash`: terminal (web/escritorio), configuración, API, vínculo con movimientos y errores. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as client from '@/lib/apiClient'
import { closeCashSession, fetchCashSummary, fetchCurrentSessions, fetchSetAsideRules, openCashSession, startCashClosing } from './cashApi'
import { cashError, CASH_OFFLINE_MESSAGE } from './cashErrors'
import { cashConfigFromEntries, DEFAULT_CASH_CONFIG } from './config'
import { sendWithCash } from './movementLink'
import { resetTerminalCache, resolveTerminal, TERMINAL_ID_KEY, webTerminalId } from './terminal'

const DEVICE = '5b0e2c1a-1111-4222-8333-444455556666'
const reply = (data: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify({ success: status < 300, data }), { status }))

beforeEach(() => { localStorage.clear(); resetTerminalCache() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('terminal en web', () => {
  it('crea un id, lo guarda en omero_terminal_id y lo reutiliza', async () => {
    vi.stubGlobal('fetch', reply({ desktop: false, deviceId: null }))
    const first = await resolveTerminal()
    expect(first).toEqual({ terminalKey: expect.stringMatching(/^[0-9a-f-]{36}$/), terminalKind: 'WEB', terminalLabel: 'Terminal web' })
    expect(localStorage.getItem(TERMINAL_ID_KEY)).toBe(first!.terminalKey)
    resetTerminalCache()
    expect((await resolveTerminal())!.terminalKey).toBe(first!.terminalKey)
  })

  it('un valor guardado inválido se reemplaza', () => {
    localStorage.setItem(TERMINAL_ID_KEY, 'basura')
    expect(webTerminalId()).not.toBe('basura')
  })

  it('con el storage bloqueado el id vive en memoria y es estable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('bloqueado') })
    expect(webTerminalId()).toBe(webTerminalId())
  })
})

describe('terminal en el escritorio', () => {
  it('es la identidad de la caja registrada, sin tocar localStorage', async () => {
    const fetchMock = reply({ desktop: true, deviceId: DEVICE.toUpperCase(), name: 'x'.repeat(120) })
    vi.stubGlobal('fetch', fetchMock)
    expect(await resolveTerminal()).toEqual({ terminalKey: DEVICE, terminalKind: 'DESKTOP', terminalLabel: 'x'.repeat(80) })
    await resolveTerminal()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/_local/terminal', { cache: 'no-store' })
    expect(localStorage.getItem(TERMINAL_ID_KEY)).toBeNull()
  })

  it('sin nombre usa "Caja"; sin identidad (desarrollo) cae a terminal web', async () => {
    vi.stubGlobal('fetch', reply({ desktop: true, deviceId: DEVICE, name: null }))
    expect((await resolveTerminal())!.terminalLabel).toBe('Caja')
    resetTerminalCache()
    vi.stubGlobal('fetch', reply({ desktop: true, deviceId: null, name: null }))
    expect((await resolveTerminal())!.terminalKind).toBe('WEB')
  })

  it.each([
    ['red', vi.fn(async () => { throw new TypeError('x') })],
    ['error', reply(null, 500)],
  ])('si el servidor local no responde (%s) no inventa un id y reintenta después', async (_n, failing) => {
    vi.stubGlobal('fetch', failing)
    expect(await resolveTerminal()).toBeNull()
    vi.stubGlobal('fetch', reply({ desktop: true, deviceId: DEVICE }))
    expect((await resolveTerminal())!.terminalKey).toBe(DEVICE)
  })
})

describe('configuración cash_*', () => {
  it('sin claves: control apagado y defaults del contrato', () => {
    expect(cashConfigFromEntries({})).toEqual(DEFAULT_CASH_CONFIG)
  })

  it('lee cada clave; vacío en un umbral = no controlar, 0 = cualquier diferencia', () => {
    expect(cashConfigFromEntries({
      cash_control_enabled: 'TRUE', cash_show_expected: 'false', cash_difference_check_enabled: 'true',
      cash_shortage_threshold: '0', cash_surplus_threshold: '', cash_open_warning_hours: '12', cash_home_label: ' Hogar ',
    })).toEqual({ enabled: true, showExpected: false, differenceCheckEnabled: true, shortageThreshold: 0, surplusThreshold: null, openWarningHours: 12, homeLabel: 'Hogar' })
    expect(cashConfigFromEntries({ cash_open_warning_hours: '' }).openWarningHours).toBeNull()
    expect(cashConfigFromEntries({ cash_open_warning_hours: null }).openWarningHours).toBe(24)
    expect(cashConfigFromEntries({ cash_open_warning_hours: 'x' }).openWarningHours).toBe(24)
    expect(cashConfigFromEntries({ cash_shortage_threshold: '-1', cash_surplus_threshold: 'x', cash_show_expected: 'quizás' }))
      .toMatchObject({ shortageThreshold: null, surplusThreshold: null, showExpected: true })
  })
})

describe('cashApi', () => {
  it('usa las rutas del contrato', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValue({ success: true, data: null } as never)
    await fetchCurrentSessions('t')
    await openCashSession({ id: 'a' } as never)
    await fetchCashSummary('a')
    await startCashClosing('a', { cutAt: 'c' })
    await closeCashSession('a', { clientId: 'k' } as never)
    await fetchSetAsideRules()
    expect(spy.mock.calls.map(([p, o]) => `${o?.method ?? 'GET'} ${p}`)).toEqual([
      'GET /api/cash-sessions/current?terminalKey=t',
      'POST /api/cash-sessions',
      'GET /api/cash-sessions/a/summary',
      'POST /api/cash-sessions/a/closing/start',
      'POST /api/cash-sessions/a/closing',
      'GET /api/cash-set-aside-rules',
    ])
  })

  it('traduce los errores a español y no lanza', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ success: false, error: 'Closing pending', code: 'CASH_CLOSING_PENDING' } as never)
    expect(await fetchSetAsideRules()).toMatchObject({ success: false, error: 'Primero terminá el cierre de la caja pendiente.' })
    vi.spyOn(client, 'apiFetch').mockRejectedValue(new Error('boom'))
    expect(await fetchSetAsideRules()).toEqual({ success: false, error: CASH_OFFLINE_MESSAGE })
  })

  it('cashError: conexión, genéricos y mensajes en español', () => {
    expect(cashError({ error: 'No se pudo conectar con el servidor.' }, 'f')).toBe(CASH_OFFLINE_MESSAGE)
    expect(cashError({ error: 'Error 500' }, 'f')).toBe('f')
    expect(cashError({ error: 'El id es inválido', code: 'toString' }, 'f')).toBe('El id es inválido')
  })
})

describe('sendWithCash', () => {
  type R = { success: boolean; code?: string }
  it('sin vínculo (control apagado) no agrega nada', async () => {
    const send = vi.fn(async (): Promise<R> => ({ success: true }))
    await sendWithCash(undefined, send)
    expect(send).toHaveBeenCalledWith({})
  })

  it('si no se puede averiguar la caja, el movimiento sale igual', async () => {
    const send = vi.fn(async (): Promise<R> => ({ success: true }))
    await sendWithCash({ getFields: async () => { throw new Error('x') } }, send)
    expect(send).toHaveBeenCalledWith({})
  })

  it('caja desconocida para el backend: reintenta una vez sin ella', async () => {
    const send = vi.fn(async (f: object): Promise<R> => ('cashSessionId' in f ? { success: false, code: 'CASH_SESSION_NOT_FOUND' } : { success: true }))
    const onStale = vi.fn()
    expect(await sendWithCash({ getFields: async () => ({ cashSessionId: 'a' }), onStale }, send)).toEqual({ success: true })
    expect(send).toHaveBeenCalledTimes(2)
    expect(onStale).toHaveBeenCalled()
  })

  it('otros errores no se reintentan', async () => {
    const send = vi.fn(async (): Promise<R> => ({ success: false, code: 'OTRO' }))
    await sendWithCash({ getFields: async () => ({ cashSessionId: 'a' }) }, send)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
