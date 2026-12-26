import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTerminalCache } from '@/lib/cash/terminal'
import * as session from '@/lib/sessionManager'
import {
  AUTO_OPEN_FAILED_MESSAGE, AUTO_RETRY_MS, CASH_REFRESH_MS, FIELDS_WAIT_MS, pendingClosingMessage, useCashSession,
  type UseCashSessionOptions,
} from '../useCashSession'
import { cashSession, DEVICE, error, FakeCash } from './cashFake'

let permissions: string[]
let user: { id: string; tenantId: string; permissions: string[] } | null
vi.mock('@/shared/contexts/auth', () => ({ useAuth: () => ({ user: user && { ...user, permissions } }) }))

let fake: FakeCash
let notify: ReturnType<typeof vi.fn>
let onControlDisabled: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-21T12:00:00Z'))
  localStorage.clear()
  resetTerminalCache()
  permissions = ['POS_CAJA_ABRIR', 'POS_CAJA_CERRAR']
  user = { id: 'u', tenantId: 't', permissions }
  fake = new FakeCash()
  fake.stubFetch()
  notify = vi.fn()
  onControlDisabled = vi.fn()
  vi.spyOn(session, 'authHeaders').mockReturnValue({})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function mount(options: Partial<UseCashSessionOptions> = {}) {
  const hook = renderHook((props: Partial<UseCashSessionOptions>) => useCashSession({ enabled: true, showNotification: notify, onControlDisabled, ...props }), { initialProps: options })
  await flush()
  return hook
}
async function run<T>(fn: () => Promise<T>): Promise<T> {
  let out!: T
  await act(async () => {
    const p = fn()
    await vi.advanceTimersByTimeAsync(0)
    out = await p
  })
  return out
}
const deferred = () => {
  let resolve!: (v: { status: number; body: unknown }) => void
  const promise = new Promise<{ status: number; body: unknown }>(r => { resolve = r })
  return { promise, resolve }
}

describe('control apagado o sin permiso', () => {
  it.each([
    ['apagado', { enabled: false }, ['POS_CAJA_ABRIR']],
    ['sin permiso', { enabled: true }, []],
  ] as const)('%s: no hace ninguna request y los movimientos salen sin campos de caja', async (_n, options, granted) => {
    permissions = [...granted]
    const { result } = await mount(options)
    act(() => result.current.ensureOpen())
    await flush(CASH_REFRESH_MS * 2)
    expect(fake.calls).toEqual([])
    expect(result.current.link).toBeUndefined()
    expect(result.current.active).toBe(false)
    expect(result.current.status).toBe('none')
    expect((await run(() => result.current.openSession({ kind: 'MANUAL' }))).ok).toBe(false)
    expect((await run(() => result.current.startClosing())).ok).toBe(false)
    expect((await run(() => result.current.confirmClosing({ countedCash: 0, posExpectedCash: null, movements: [] }))).ok).toBe(false)
    expect(await run(() => result.current.loadDraft())).toBeNull()
    expect(await run(() => result.current.saveDraft())).toBeNull()
    await run(() => result.current.discardDraft())
  })

  it('al apagar el control se limpia el estado sin tocar el borrador', async () => {
    fake.state.pendingClosing = cashSession({ status: 'CLOSING' })
    const hook = await mount()
    expect(hook.result.current.status).toBe('closing-pending')
    await run(() => hook.result.current.saveDraft({ countedCash: 5 }))
    hook.rerender({ enabled: false })
    await flush()
    expect(hook.result.current.status).toBe('none')
    expect(localStorage.getItem('omero_cash_draft:t:u')).toContain('"countedCash":5')
  })
})

describe('estado', () => {
  it('none → open → closing-pending, releyendo periódicamente y al cambiar refreshKey', async () => {
    const hook = await mount({ refreshKey: 1 })
    expect(hook.result.current).toMatchObject({ status: 'none', ready: true, suggestedOpeningAmount: 250 })
    fake.state.open = cashSession()
    await flush(CASH_REFRESH_MS)
    expect(hook.result.current.status).toBe('open')
    fake.state.pendingClosing = cashSession({ id: 'p', status: 'CLOSING' })
    hook.rerender({ refreshKey: 2 })
    await flush()
    expect(hook.result.current.status).toBe('closing-pending')
    fake.state = { open: null, pendingClosing: null, suggestedOpeningAmount: 0 }
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0) })
    expect(hook.result.current.status).toBe('none')
  })

  it('sin conexión conserva lo conocido; con el control apagado en el backend avisa para releer la configuración', async () => {
    fake.state.open = cashSession()
    const { result } = await mount()
    fake.forced.set('GET /api/cash-sessions/current', () => error(502, '', 'No se pudo conectar con el servidor.'))
    await run(() => result.current.refresh())
    expect(result.current.status).toBe('open')
    fake.forced.set('GET /api/cash-sessions/current', () => error(409, 'CASH_CONTROL_DISABLED'))
    await run(() => result.current.refresh())
    expect(onControlDisabled).toHaveBeenCalled()
    fake.forced.set('GET /api/cash-sessions/current', () => ({ status: 200, body: { success: true, data: null } }))
    await run(() => result.current.refresh())
    expect(result.current.status).toBe('open')
  })

  it('una lectura que empezó antes de abrir no pisa la caja recién abierta', async () => {
    const { result } = await mount()
    const slow = deferred()
    fake.forced.set('GET /api/cash-sessions/current', () => slow.promise)
    act(() => { void result.current.refresh() })
    await flush()
    await run(() => result.current.openManual())
    await act(async () => {
      slow.resolve({ status: 200, body: { success: true, data: { open: null, pendingClosing: null, suggestedOpeningAmount: 0 } } })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.status).toBe('open')
  })
})

describe('apertura', () => {
  it('manual sin monto: no manda openingAmount; con monto sí. Avisa "Caja iniciada" y luego "ya está abierta"', async () => {
    const { result } = await mount()
    await run(() => result.current.openManual())
    expect(fake.posts('/api/cash-sessions')[0].body).toEqual({
      id: expect.any(String), terminalKey: expect.any(String), terminalKind: 'WEB', terminalLabel: 'Terminal web',
      openedAt: '2026-11-21T12:00:00.000Z', kind: 'MANUAL',
    })
    expect(notify).toHaveBeenCalledWith('Caja iniciada', 'success')
    expect(result.current.open!.openingAmount).toBe(250)
    await run(() => result.current.openManual(10))
    expect(notify).toHaveBeenCalledWith('La caja ya está abierta', 'info')
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
  })

  it('manual con monto 0', async () => {
    const { result } = await mount()
    await run(() => result.current.openManual(0))
    expect(fake.posts('/api/cash-sessions')[0].body.openingAmount).toBe(0)
  })

  it('manual que devuelve una caja existente: "ya está abierta"', async () => {
    const { result } = await mount()
    fake.state.open = cashSession()
    await run(() => result.current.openManual())
    expect(notify).toHaveBeenCalledWith('La caja ya está abierta', 'info')
  })

  it('manual con error: lo muestra en español', async () => {
    const { result } = await mount()
    fake.forced.set('POST /api/cash-sessions', () => error(409, 'CASH_SESSION_CONFLICT'))
    expect(await run(() => result.current.openManual())).toMatchObject({ ok: false })
    expect(notify).toHaveBeenCalledWith('Esa caja pertenece a otro equipo o a otro usuario.', 'error')
  })

  it('automática: una sola request aunque se escanee varias veces; avisa "Se inició la caja"', async () => {
    const { result } = await mount()
    await act(async () => { result.current.ensureOpen(); result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    act(() => result.current.ensureOpen())
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
    expect(fake.posts('/api/cash-sessions')[0].body.kind).toBe('AUTO')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Se inició la caja', 'success')
  })

  it('automática que encuentra una caja ya abierta: la adopta sin avisar', async () => {
    const { result } = await mount()
    fake.state.open = cashSession()
    await act(async () => { result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.open!.id).toBe(cashSession().id)
    expect(notify).not.toHaveBeenCalled()
  })

  it('automática fallida: avisa una vez, no reintenta enseguida y sí más tarde', async () => {
    const { result } = await mount()
    fake.forced.set('POST /api/cash-sessions', () => error(500, 'X'))
    await act(async () => { result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    expect(notify).toHaveBeenCalledWith(AUTO_OPEN_FAILED_MESSAGE, 'error')
    await act(async () => { result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    expect(fake.posts('/api/cash-sessions')).toHaveLength(1)
    fake.forced.clear()
    await flush(AUTO_RETRY_MS)
    await act(async () => { result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.status).toBe('open')
  })

  it('control apagado en el backend: silencio y se relee la configuración', async () => {
    const { result } = await mount()
    fake.forced.set('POST /api/cash-sessions', () => error(409, 'CASH_CONTROL_DISABLED'))
    await act(async () => { result.current.ensureOpen(); await vi.advanceTimersByTimeAsync(0) })
    expect(onControlDisabled).toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('sin terminal (servidor local caído) o con respuesta rara: falla sin romper', async () => {
    resetTerminalCache()
    fake.forced.set('GET /api/_local/terminal', () => error(500, 'X'))
    const { result } = await mount()
    expect(await run(() => result.current.openSession({ kind: 'MANUAL' }))).toMatchObject({ ok: false, error: expect.stringContaining('identificar este equipo') })
    fake.forced.clear()
    fake.forced.set('POST /api/cash-sessions', () => ({ status: 200, body: { success: true, data: null } }))
    expect(await run(() => result.current.openSession({ kind: 'MANUAL' }))).toMatchObject({ ok: false })
  })
})

describe('movimientos', () => {
  it('web: solo cashSessionId, y abre la caja si no hay', async () => {
    const { result } = await mount()
    const fields = await run(() => result.current.link!.getFields())
    expect(fields).toEqual({ cashSessionId: fake.state.open!.id })
  })

  it('escritorio: pide los apartados para dejarlos en la caché local; en web o sin permiso de cierre no', async () => {
    const rules = () => fake.calls.filter(c => c.path === '/api/cash-set-aside-rules').length
    await mount()
    expect(rules()).toBe(0)
    resetTerminalCache()
    fake.desktop = true
    await mount()
    expect(rules()).toBe(1)
    permissions = ['POS_CAJA_ABRIR']
    await mount()
    expect(rules()).toBe(1)
  })

  it('escritorio: suma la terminal', async () => {
    fake.desktop = true
    fake.state.open = cashSession({ terminalKind: 'DESKTOP' })
    const { result } = await mount()
    expect(await run(() => result.current.link!.getFields())).toEqual({ cashSessionId: cashSession().id, cashTerminalKey: DEVICE })
  })

  it.each([
    ['web', false],
    ['escritorio', true],
  ])('%s: apertura colgada → el movimiento sale a los 2 s', async (_n, desktop) => {
    fake.desktop = desktop
    const slow = deferred()
    fake.forced.set('POST /api/cash-sessions', () => slow.promise)
    const { result } = await mount()
    let fields: unknown
    act(() => { void result.current.link!.getFields().then(f => { fields = f }) })
    await flush(FIELDS_WAIT_MS - 10)
    expect(fields).toBeUndefined()
    await flush(20)
    // En el escritorio ya puede llevar la caja en vuelo (el backend la crea si hace falta); en web no.
    expect(fields).toEqual(desktop ? { cashSessionId: fake.posts('/api/cash-sessions')[0].body.id, cashTerminalKey: DEVICE } : {})
  })

  it('apertura fallida: sin caja (en escritorio queda la terminal)', async () => {
    fake.desktop = true
    fake.forced.set('POST /api/cash-sessions', () => error(500, 'X'))
    const { result } = await mount()
    expect(await run(() => result.current.link!.getFields())).toEqual({ cashTerminalKey: DEVICE })
  })

  it('caja desconocida para el backend: se relee el estado', async () => {
    const { result } = await mount()
    fake.state.open = cashSession()
    await run(async () => { result.current.link!.onStale!() })
    expect(result.current.status).toBe('open')
  })
})

describe('cierre', () => {
  async function opened() {
    fake.state.open = cashSession()
    return mount()
  }

  it('corte: queda pendiente, se crea el borrador y se abre una caja nueva DESPUÉS del corte', async () => {
    const { result } = await opened()
    const cut = await run(() => result.current.startClosing())
    expect(cut).toMatchObject({ ok: true, data: { status: 'CLOSING' } })
    expect(result.current.status).toBe('closing-pending')
    expect(result.current.open).not.toBeNull()
    const order = fake.calls.filter(c => c.method === 'POST').map(c => c.path)
    expect(order).toEqual([`/api/cash-sessions/${cashSession().id}/closing/start`, '/api/cash-sessions'])
    expect(fake.posts('/api/cash-sessions')[0].body.cutSessionId).toBe(cashSession().id)
    const cutAt = Date.parse(fake.posts('/closing/start')[0].body.cutAt)
    expect(Date.parse(fake.posts('/api/cash-sessions')[0].body.openedAt)).toBeGreaterThan(cutAt)
    expect(await run(() => result.current.loadDraft())).toMatchObject({ sessionId: cashSession().id, movements: [], clientId: expect.any(String) })
  })

  it('si la apertura que sigue al corte falla, la siguiente también informa la caja cortada; sin corte no se manda', async () => {
    const { result } = await opened()
    fake.forced.set('POST /api/cash-sessions', () => error(500, 'X'))
    await run(() => result.current.startClosing())
    fake.forced.clear()
    await run(() => result.current.openSession({ kind: 'AUTO' }))
    expect(fake.posts('/api/cash-sessions').map(p => p.body.cutSessionId)).toEqual([cashSession().id, cashSession().id])
    // Sin cierre pendiente ni corte reciente no se manda
    await run(() => result.current.confirmClosing({ countedCash: 1, posExpectedCash: null, movements: [] }))
    fake.state.open = null
    await run(() => result.current.refresh())
    await run(() => result.current.openSession({ kind: 'AUTO' }))
    expect(fake.posts('/api/cash-sessions').at(-1)!.body).not.toHaveProperty('cutSessionId')
  })

  it('una venta durante el corte espera la caja nueva', async () => {
    const { result } = await opened()
    const slow = deferred()
    const path = `POST /api/cash-sessions/${cashSession().id}/closing/start`
    fake.forced.set(path, () => slow.promise)
    let fields: any
    let cut!: Promise<unknown>
    await act(async () => {
      cut = result.current.startClosing()
      await vi.advanceTimersByTimeAsync(0)
      void result.current.link!.getFields().then(f => { fields = f })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fake.posts('/api/cash-sessions')).toHaveLength(0) // la apertura no se adelanta al corte
    expect(await run(() => result.current.startClosing())).toMatchObject({ ok: false, error: 'El cierre ya se está iniciando.' })
    await act(async () => {
      fake.forced.clear()
      fake.state = { open: null, pendingClosing: cashSession({ status: 'CLOSING' }), suggestedOpeningAmount: null }
      slow.resolve({ status: 200, body: { success: true, data: cashSession({ status: 'CLOSING' }) } })
      await cut
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fields.cashSessionId).toBe(fake.state.open!.id)
    expect(fields.cashSessionId).not.toBe(cashSession().id)
  })

  it('si el corte falla la caja sigue abierta', async () => {
    const { result } = await opened()
    fake.forced.set(`POST /api/cash-sessions/${cashSession().id}/closing/start`, () => error(502, '', 'No se pudo conectar con el servidor.'))
    expect(await run(() => result.current.startClosing())).toMatchObject({ ok: false, error: expect.stringContaining('Sin conexión') })
    expect(result.current.status).toBe('open')
    expect(fake.posts('/api/cash-sessions')).toHaveLength(0)
  })

  it('bloqueo R3: con un cierre pendiente no se puede cerrar la nueva', async () => {
    fake.state = { open: cashSession({ id: 'n' }), pendingClosing: cashSession({ status: 'CLOSING' }), suggestedOpeningAmount: null }
    const { result } = await mount()
    const r = await run(() => result.current.startClosing())
    expect(r).toEqual({ ok: false, code: 'CASH_CLOSING_PENDING', error: pendingClosingMessage(cashSession()) })
    expect(pendingClosingMessage(cashSession())).toBe('Primero terminá el cierre de la caja del 21/11 08:12')
  })

  it('sin caja abierta o sin permiso de cierre', async () => {
    const { result } = await mount()
    expect(await run(() => result.current.startClosing())).toMatchObject({ ok: false, error: 'No hay una caja abierta para cerrar.' })
    expect(await run(() => result.current.confirmClosing({ countedCash: 1, posExpectedCash: null, movements: [] }))).toMatchObject({ ok: false, error: 'No hay un cierre pendiente.' })
    permissions = ['POS_CAJA_ABRIR']
    const other = await mount()
    expect(await run(() => other.result.current.startClosing())).toMatchObject({ ok: false, error: 'No tenés permiso para cerrar la caja.' })
    expect(await run(() => other.result.current.confirmClosing({ countedCash: 1, posExpectedCash: null, movements: [] }))).toMatchObject({ ok: false })
  })

  it('confirmar: usa el id del borrador, reintenta con el mismo y borra el borrador', async () => {
    fake.state.pendingClosing = cashSession({ status: 'CLOSING' })
    const { result } = await mount()
    const draft = await run(() => result.current.saveDraft({ step: 2 }))
    const input = { countedCash: 90, posExpectedCash: 100, movements: [], cashierNote: ' falta ' }
    fake.forced.set(`POST /api/cash-sessions/${cashSession().id}/closing`, () => error(400, 'CASH_REMAINING_NEGATIVE'))
    expect(await run(() => result.current.confirmClosing(input))).toMatchObject({ ok: false, code: 'CASH_REMAINING_NEGATIVE' })
    expect(await run(() => result.current.loadDraft())).toMatchObject({ clientId: draft!.clientId, countedCash: 90, step: 2 })
    fake.forced.clear()
    const r = await run(() => result.current.confirmClosing(input))
    expect(r.ok).toBe(true)
    const posts = fake.posts('/closing')
    expect(posts.map(p => p.body.clientId)).toEqual([draft!.clientId, draft!.clientId])
    expect(posts[1].body).toEqual({ clientId: draft!.clientId, countedCash: 90, posExpectedCash: 100, closedAt: expect.any(String), movements: [], cashierNote: 'falta' })
    expect(result.current.pendingClosing).toBeNull()
    expect(localStorage.getItem('omero_cash_draft:t:u')).toBeNull()
  })

  it('confirmar encolado (escritorio): el borrador lo borra el servidor local', async () => {
    fake.desktop = true
    fake.queued = true
    fake.state.pendingClosing = cashSession({ status: 'CLOSING', terminalKind: 'DESKTOP' })
    const { result } = await mount()
    expect((await run(() => result.current.confirmClosing({ countedCash: 1, posExpectedCash: null, movements: [] }))).ok).toBe(true)
    expect(fake.drafts.size).toBe(1)
    expect(result.current.pendingClosing).toBeNull()
  })

  it('dos confirmaciones a la vez: una sola request; estado desfasado: se relee', async () => {
    fake.state.pendingClosing = cashSession({ status: 'CLOSING' })
    const { result } = await mount()
    fake.forced.set(`POST /api/cash-sessions/${cashSession().id}/closing`, () => error(409, 'CASH_SESSION_NOT_CLOSING'))
    const reads = () => fake.calls.filter(c => c.path.startsWith('/api/cash-sessions/current')).length
    const before = reads()
    const input = { countedCash: 1, posExpectedCash: null, movements: [] }
    const [a, b] = await run(() => Promise.all([result.current.confirmClosing(input), result.current.confirmClosing(input)]))
    expect(a.ok).toBe(false)
    expect(b).toMatchObject({ error: 'El cierre ya se está confirmando.' })
    expect(fake.posts('/closing')).toHaveLength(1)
    expect(reads()).toBe(before + 1)
  })

  it('descartar el borrador', async () => {
    fake.state.pendingClosing = cashSession({ status: 'CLOSING' })
    const { result } = await mount()
    await run(() => result.current.saveDraft({ countedCash: 3 }))
    await run(() => result.current.discardDraft())
    expect(await run(() => result.current.loadDraft())).toBeNull()
  })
})
