import { describe, expect, it } from 'vitest'
import { applyCashOp, applyCashOps, asCurrentSessions, NO_SESSIONS, opFromQueued, statusLabel, visibleSession, type CashOp } from './cashState'
import type { CashSession, CurrentSessions, OpenSessionRequest } from './types'

const T = '11111111-1111-4111-8111-111111111111'
const req = (id: string, extra: Partial<OpenSessionRequest> = {}): OpenSessionRequest => ({
  id, terminalKey: T, terminalKind: 'DESKTOP', terminalLabel: 'Celular', openedAt: '2026-12-14T10:00:00.000Z', kind: 'MANUAL', ...extra,
})
const open = (id: string, extra: Partial<OpenSessionRequest> = {}): CashOp => ({ type: 'OPEN', userId: 'u1', request: req(id, extra) })
const session = (id: string, extra: Partial<CashSession> = {}): CashSession => ({
  id, terminalKey: T, terminalKind: 'DESKTOP', terminalLabel: 'Celular', userId: 'u1', userName: 'Ana', kind: 'MANUAL', status: 'OPEN',
  openedAt: '2026-12-14T08:00:00.000Z', openingAmount: 1000, openingSource: 'MANUAL', previousSessionId: null, cutAt: null,
  closedAt: null, accountingDate: null, ...extra,
})

describe('estado de la caja con lo encolado encima', () => {
  it('abrir: fondo manual o el propuesto', () => {
    const manual = applyCashOp({ ...NO_SESSIONS, suggestedOpeningAmount: 500 }, open('a', { openingAmount: 2000 }), T)
    expect(manual.open).toMatchObject({ id: 'a', status: 'OPEN', openingAmount: 2000, openingSource: 'MANUAL', userId: 'u1' })
    const previous = applyCashOp({ ...NO_SESSIONS, suggestedOpeningAmount: 500 }, open('a'), T)
    expect(previous.open).toMatchObject({ openingAmount: 500, openingSource: 'PREVIOUS' })
  })

  it('abrir con una caja ya abierta no cambia nada (el backend devuelve esa)', () => {
    const state: CurrentSessions = { ...NO_SESSIONS, open: session('x') }
    expect(applyCashOp(state, open('a'), T)).toBe(state)
  })

  it('una apertura de otra terminal no aplica', () => {
    expect(applyCashOp(NO_SESSIONS, open('a', { terminalKey: 'otra' }), T)).toBe(NO_SESSIONS)
  })

  it('corte → cierre: el restante queda como fondo propuesto', () => {
    const s0: CurrentSessions = { ...NO_SESSIONS, open: session('x') }
    const s1 = applyCashOp(s0, { type: 'CLOSING_START', sessionId: 'x', cutAt: '2026-12-14T20:00:00.000Z' }, T)
    expect(s1.open).toBeNull()
    expect(s1.pendingClosing).toMatchObject({ id: 'x', status: 'CLOSING', cutAt: '2026-12-14T20:00:00.000Z' })
    const s2 = applyCashOp(s1, { type: 'CLOSE', sessionId: 'x', closedAt: '2026-12-14T20:05:00.000Z', remaining: 3000 }, T)
    expect(s2).toEqual({ open: null, pendingClosing: null, suggestedOpeningAmount: 3000 })
  })

  it('es idempotente: aplicar dos veces da lo mismo', () => {
    const ops: CashOp[] = [open('a'), { type: 'CLOSING_START', sessionId: 'a', cutAt: '2026-12-14T20:00:00.000Z' }]
    const once = applyCashOps(NO_SESSIONS, ops, T)
    expect(applyCashOps(once, ops, T)).toEqual(once)
  })

  it('un solo cierre pendiente: no se corta otra caja mientras tanto', () => {
    const state: CurrentSessions = { open: session('b'), pendingClosing: session('a', { status: 'CLOSING' }), suggestedOpeningAmount: null }
    expect(applyCashOp(state, { type: 'CLOSING_START', sessionId: 'b', cutAt: 'x' }, T)).toBe(state)
  })

  it('abrir con un cierre pendiente: el fondo queda a definir y se completa al cerrar la anterior', () => {
    const state: CurrentSessions = { open: null, pendingClosing: session('a', { status: 'CLOSING' }), suggestedOpeningAmount: null }
    const opened = applyCashOp(state, open('b', { kind: 'AUTO' }), T)
    expect(opened.open).toMatchObject({ id: 'b', openingAmount: null, openingSource: 'PREVIOUS', previousSessionId: 'a' })
    const closed = applyCashOp(opened, { type: 'CLOSE', sessionId: 'a', closedAt: 'x', remaining: 750 }, T)
    expect(closed.open).toMatchObject({ id: 'b', openingAmount: 750 })
    expect(closed.pendingClosing).toBeNull()
  })

  it('apertura que corta la anterior (cutSessionId) cuando el corte no había entrado', () => {
    const state: CurrentSessions = { ...NO_SESSIONS, open: session('a') }
    const r = applyCashOp(state, open('b', { cutSessionId: 'a' }), T)
    expect(r.pendingClosing).toMatchObject({ id: 'a', status: 'CLOSING' })
    expect(r.open?.id).toBe('b')
  })
})

describe('lectura de lo encolado y de la respuesta del backend', () => {
  it('asCurrentSessions valida la forma', () => {
    expect(asCurrentSessions({ open: null, pendingClosing: null, suggestedOpeningAmount: 0 })).toEqual({ ...NO_SESSIONS, suggestedOpeningAmount: 0 })
    expect(asCurrentSessions({ open: { nope: 1 }, pendingClosing: null })).toBeNull()
    expect(asCurrentSessions(null)).toBeNull()
    expect(asCurrentSessions({})).toBeNull()
  })

  it('opFromQueued arma la operación y recalcula el restante del cierre', () => {
    expect(opFromQueued({ type: 'SALE' })).toBeNull()
    expect(opFromQueued({ type: 'CASH_SESSION_OPEN', sourceUserId: 'u1', cashSessionOpen: req('a') })).toMatchObject({ type: 'OPEN', userId: 'u1' })
    expect(opFromQueued({ type: 'CASH_SESSION_CLOSING_START', cashClosingStart: { sessionId: 'a', cutAt: 'x' } }))
      .toEqual({ type: 'CLOSING_START', sessionId: 'a', cutAt: 'x' })
    const close = opFromQueued({
      type: 'CASH_SESSION_CLOSE',
      cashClose: {
        sessionId: 'a', countedCash: 1000, closedAt: 'x',
        movements: [
          { id: '1', type: 'EXPENSE', amount: 100 },
          { id: '2', type: 'EXPENSE', amount: 50, paymentMethodId: 'mp' },
          { id: '3', type: 'WITHDRAWAL', amount: 300 },
        ],
      },
    })
    expect(close).toEqual({ type: 'CLOSE', sessionId: 'a', closedAt: 'x', remaining: 600 })
  })

  it('estado visible y su etiqueta', () => {
    expect(visibleSession(NO_SESSIONS)).toBeNull()
    expect(visibleSession({ open: session('b'), pendingClosing: session('a', { status: 'CLOSING' }), suggestedOpeningAmount: null })?.id).toBe('b')
    expect(statusLabel({ status: 'OPEN' })).toBe('ABIERTA')
    expect(statusLabel({ status: 'CLOSING' })).toBe('EN_CIERRE')
    expect(statusLabel({ status: 'CLOSED' })).toBe('CERRADA')
  })
})
