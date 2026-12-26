import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteCashDraft, draftStorageKey, loadCashDraft, saveCashDraft, type CashClosingDraft, type DraftScope } from './draftStore'

const web: DraftScope = { tenantId: 't', userId: 'u', terminalKind: 'WEB' }
const desktop: DraftScope = { ...web, terminalKind: 'DESKTOP' }
const draft = (sessionId: string, updatedAt = '2026-01-01T00:00:00Z'): CashClosingDraft => ({ sessionId, clientId: 'c', movements: [], updatedAt })

/** Servidor local simulado. */
let server: Map<string, unknown>
let available: boolean
beforeEach(() => {
  localStorage.clear()
  server = new Map()
  available = true
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const id = String(url).split('/').pop()!
    if (!available) return new Response(JSON.stringify({ success: true, data: { available: false, draft: null } }))
    if (init.method === 'PUT') server.set(id, JSON.parse(String(init.body)))
    if (init.method === 'DELETE') server.delete(id)
    return new Response(JSON.stringify({ success: true, data: { available: true, draft: server.get(id) ?? null } }))
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('borrador en web', () => {
  it('vive en omero_cash_draft:{tenant}:{usuario} y solo se entrega para su caja', async () => {
    await saveCashDraft(web, draft('A'))
    expect(draftStorageKey(web)).toBe('omero_cash_draft:t:u')
    expect(JSON.parse(localStorage.getItem('omero_cash_draft:t:u')!).sessionId).toBe('A')
    expect(await loadCashDraft(web, 'A')).toEqual(draft('A'))
    expect(await loadCashDraft(web, 'B')).toBeNull()
    await deleteCashDraft(web, 'B') // no es el guardado: no se toca
    expect(await loadCashDraft(web, 'A')).not.toBeNull()
    await deleteCashDraft(web, 'A')
    expect(await loadCashDraft(web, 'A')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sin storage usa memoria; un contenido ilegible se ignora', async () => {
    localStorage.setItem('omero_cash_draft:t:u', '{roto')
    expect(await loadCashDraft(web, 'A')).toBeNull()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('x') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('x') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('x') })
    await saveCashDraft(web, draft('A'))
    expect(await loadCashDraft(web, 'A')).toEqual(draft('A'))
    await deleteCashDraft(web, 'A')
    expect(await loadCashDraft(web, 'A')).toBeNull()
  })
})

describe('borrador en el escritorio', () => {
  it('va a la base local', async () => {
    await saveCashDraft(desktop, draft('A'))
    expect(server.get('A')).toEqual(draft('A'))
    expect(localStorage.length).toBe(0)
    expect(await loadCashDraft(desktop, 'A')).toEqual(draft('A'))
    await deleteCashDraft(desktop, 'A')
    expect(await loadCashDraft(desktop, 'A')).toBeNull()
  })

  it('sin base local usa localStorage y, al volver, gana el más nuevo', async () => {
    available = false
    await saveCashDraft(desktop, draft('A', '2026-01-02T00:00:00Z'))
    expect(await loadCashDraft(desktop, 'A')).toMatchObject({ updatedAt: '2026-01-02T00:00:00Z' })
    available = true
    server.set('A', draft('A', '2026-01-01T00:00:00Z'))
    expect(await loadCashDraft(desktop, 'A')).toMatchObject({ updatedAt: '2026-01-02T00:00:00Z' })
    server.set('A', draft('A', '2026-01-03T00:00:00Z'))
    expect(await loadCashDraft(desktop, 'A')).toMatchObject({ updatedAt: '2026-01-03T00:00:00Z' })
  })

  it('un servidor local que no responde no lanza', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x') }))
    await saveCashDraft(desktop, draft('A'))
    expect(await loadCashDraft(desktop, 'A')).toEqual(draft('A'))
  })
})
