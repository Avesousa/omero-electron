/** Backend de caja simulado para los tests del POS (lo mínimo del contrato) + la terminal del servidor local. */
import { vi } from 'vitest'
import { emptySummary } from '@/lib/cash/summary'
import type { CashSession, CashSummary, CurrentSessions } from '@/lib/cash/types'

export const DEVICE = '5b0e2c1a-1111-4222-8333-444455556666'

export interface Call {
  method: string
  path: string
  body: any
}

export function cashSession(extra: Partial<CashSession> = {}): CashSession {
  return {
    id: '00000000-0000-4000-8000-00000000aaaa', terminalKey: DEVICE, terminalKind: 'WEB', terminalLabel: 'Terminal web', userId: 'u',
    userName: 'Ana', kind: 'MANUAL', status: 'OPEN', openedAt: '2026-11-21T11:12:00.000Z', openingAmount: 100, openingSource: 'MANUAL',
    previousSessionId: null, cutAt: null, closedAt: null, accountingDate: null, ...extra,
  }
}

type Reply = { status: number; body: unknown }
const ok = (data: unknown, status = 200): Reply => ({ status, body: { success: true, data } })
export const error = (status: number, code: string, message = 'raw'): Reply => ({ status, body: { success: false, error: message, code } })

export class FakeCash {
  calls: Call[] = []
  desktop = false
  queued = false
  state: CurrentSessions = { open: null, pendingClosing: null, suggestedOpeningAmount: 250 }
  /** Respuesta forzada por "MÉTODO ruta" (una función puede demorar o fallar). */
  forced = new Map<string, () => Reply | Promise<Reply>>()
  drafts = new Map<string, unknown>()
  config: Record<string, string> = { cash_control_enabled: 'true' }
  /** Lista de fondos (`GET /api/cash-funds`). */
  funds: unknown[] = []
  /** Cifras del resumen de cualquier caja (ejemplo R5: esperado 57.000 con fondo 10.000). */
  figures: Partial<CashSummary> = {
    openingAmount: 10000, salesCount: 3, salesTotal: 80000, salesByGroup: { cash: 50000, transfer: 30000, credit: 0, other: 0 },
    creditCollections: { cash: 2000, total: 2000, byMethod: [] }, expenses: { cash: 5000, transfer: 0, credit: 0, other: 0, items: [] },
    expectedCash: 57000,
  }

  posts(suffix: string) {
    return this.calls.filter(c => c.method === 'POST' && c.path.endsWith(suffix))
  }

  /** Responde las rutas de caja; null = no es una de ellas. */
  async handle(method: string, url: string, body: any): Promise<Reply | null> {
    const path = url.split('?')[0]
    const forced = this.forced.get(`${method} ${path}`)
    if (forced) return forced()
    if (path === '/api/_local/terminal') return ok({ desktop: this.desktop, deviceId: this.desktop ? DEVICE : null, name: 'Mostrador' })
    const draft = /^\/api\/_local\/cash-drafts\/(.+)$/.exec(path)
    if (draft) {
      if (method === 'PUT') this.drafts.set(draft[1], body)
      if (method === 'DELETE') this.drafts.delete(draft[1])
      return ok({ available: true, draft: this.drafts.get(draft[1]) ?? null })
    }
    const config = /^\/api\/business\/config\/(cash_[a-z_]+)$/.exec(path)
    if (config) return ok({ key: config[1], value: this.config[config[1]] ?? null })
    if (path === '/api/cash-sessions/current') return ok(this.state)
    if (path === '/api/cash-sessions' && method === 'POST') {
      if (this.state.open) return ok(this.state.open)
      const open = cashSession({
        id: body.id, terminalKey: body.terminalKey, terminalKind: body.terminalKind, kind: body.kind, openedAt: body.openedAt,
        openingAmount: body.openingAmount ?? this.state.suggestedOpeningAmount,
      })
      this.state = { ...this.state, open }
      return ok(open, 201)
    }
    const summary = /^\/api\/cash-sessions\/([^/]+)\/summary$/.exec(path)
    if (summary) {
      const session = [this.state.open, this.state.pendingClosing].find(s => s?.id === summary[1])
      return session
        ? ok({ ...emptySummary(session, true), ...this.figures, session })
        : error(404, 'CASH_SESSION_NOT_FOUND')
    }
    if (path === '/api/cash-funds') return ok(this.funds)
    const closing = /^\/api\/cash-sessions\/([^/]+)\/closing(\/start)?$/.exec(path)
    if (closing && closing[2]) {
      const pending = cashSession({ ...this.state.open!, status: 'CLOSING', cutAt: body.cutAt })
      this.state = { open: null, pendingClosing: pending, suggestedOpeningAmount: null }
      return ok(pending)
    }
    if (closing) {
      const session = { ...this.state.pendingClosing!, status: 'CLOSED' as const, closedAt: body.closedAt }
      this.state = { ...this.state, pendingClosing: null, suggestedOpeningAmount: 10 }
      return ok({ session, closing: this.queued ? null : { sessionId: session.id }, duplicate: false, ...(this.queued ? { queued: true } : {}) })
    }
    return null
  }

  stubFetch() {
    const mock = vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      this.calls.push({ method, path: String(input), body })
      const reply = (await this.handle(method, String(input), body)) ?? { status: 404, body: { success: false, error: 'no existe' } }
      return new Response(JSON.stringify(reply.body), { status: reply.status })
    })
    vi.stubGlobal('fetch', mock)
    return mock
  }
}
