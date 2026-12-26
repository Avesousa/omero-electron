// @vitest-environment node
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  acceptedEnd, applyCashRow, asCurrentSessions, cashSessionOf, NO_SESSIONS, recordAcceptedEnd, saveServerState, deriveCurrent, type EndLookup,
} from './cash-state'
import { OUTBOX_MIGRATIONS, LATEST_OUTBOX_SCHEMA_VERSION } from './outbox-migrations'
import { OutboxStore, resolveOutboxPath } from './outbox-store'
import type { OutboxRow, OutboxType } from './types'

const TENANT = '724c4579-ea83-4cef-9f37-bcfbfcc12268'
const TERMINAL = 't-1'

const row = (type: OutboxType, payload: unknown, extra: Partial<OutboxRow> = {}): OutboxRow => ({
  seq: 1, clientId: 'c', type, payload: typeof payload === 'string' ? payload : JSON.stringify(payload), createdAt: '2026-01-01T00:00:00Z',
  sourceUserId: 'u', status: 'PENDING', attempts: 0, lastAttemptAt: null, sentAt: null, serverId: null, reviewJson: null, error: null,
  dismissedAt: null, localMeta: null, ...extra,
})
const open = (id: string, extra: Record<string, unknown> = {}) =>
  row('CASH_SESSION_OPEN', { id, terminalKey: TERMINAL, terminalKind: 'DESKTOP', terminalLabel: 'Caja', openedAt: '2026-01-01T00:00:00Z', kind: 'AUTO', ...extra }, { clientId: id })
const cut = (id: string) => row('CASH_SESSION_CLOSING_START', { sessionId: id, cutAt: '2026-01-01T10:00:00Z' })
const close = (id: string, remaining: number | null = 10) =>
  row('CASH_SESSION_CLOSE', { sessionId: id }, { localMeta: remaining === null ? null : JSON.stringify({ remaining }) })

describe('applyCashRow', () => {
  it('es idempotente: repetir una operación no cambia nada', () => {
    const a = applyCashRow(NO_SESSIONS, open('A'), TERMINAL)
    expect(applyCashRow(a, open('A'), TERMINAL)).toBe(a)
    const b = applyCashRow(a, cut('A'), TERMINAL)
    expect(applyCashRow(b, cut('A'), TERMINAL)).toBe(b)
    expect(applyCashRow(b, open('A'), TERMINAL)).toBe(b)
    const c = applyCashRow(b, close('A'), TERMINAL)
    expect(applyCashRow(c, close('A'), TERMINAL)).toBe(c)
  })

  it('fondo: el propuesto; "a definir" con un cierre pendiente; manual si se escribió', () => {
    const base = { ...NO_SESSIONS, suggestedOpeningAmount: 50 }
    expect(applyCashRow(base, open('A'), TERMINAL).open).toMatchObject({ openingAmount: 50, openingSource: 'PREVIOUS' })
    expect(applyCashRow(base, open('A', { openingAmount: 0, kind: 'MANUAL' }), TERMINAL).open).toMatchObject({ openingAmount: 0, openingSource: 'MANUAL', kind: 'MANUAL' })
    const pending = applyCashRow(applyCashRow(base, open('A'), TERMINAL), cut('A'), TERMINAL)
    expect(applyCashRow(pending, open('B'), TERMINAL).open).toMatchObject({ openingAmount: null, previousSessionId: 'A' })
  })

  it('cerrar sin corte previo (cerrada desde otro lado) libera la caja abierta', () => {
    const a = applyCashRow(NO_SESSIONS, open('A'), TERMINAL)
    expect(applyCashRow(a, close('A', null), TERMINAL)).toEqual({ open: null, pendingClosing: null, suggestedOpeningAmount: null })
  })

  it('apertura posterior a un corte: la cortada queda en cierre aunque el corte no haya entrado', () => {
    const a = applyCashRow(NO_SESSIONS, open('A'), TERMINAL)
    const b = applyCashRow(a, open('B', { cutSessionId: 'A', openedAt: '2026-01-01T11:00:00Z' }), TERMINAL)
    expect(b).toMatchObject({ pendingClosing: { id: 'A', status: 'CLOSING', cutAt: '2026-01-01T11:00:00Z' }, open: { id: 'B', openingAmount: null, previousSessionId: 'A' } })
  })

  it('R3: un corte pendiente no tapa un cierre anterior; uno ya aceptado por el backend sí', () => {
    const state = { open: applyCashRow(NO_SESSIONS, open('A'), TERMINAL).open, pendingClosing: { id: 'Z' } as never, suggestedOpeningAmount: null }
    expect(applyCashRow(state, cut('A'), TERMINAL)).toBe(state)
    expect(applyCashRow(state, { ...cut('A'), status: 'SENT' }, TERMINAL).pendingClosing!.id).toBe('A')
  })

  it('ignora otras terminales, filas ilegibles, otros tipos y cajas desconocidas', () => {
    expect(applyCashRow(NO_SESSIONS, open('A'), 'otra')).toBe(NO_SESSIONS)
    expect(applyCashRow(NO_SESSIONS, row('CASH_SESSION_OPEN', '{roto'), TERMINAL)).toBe(NO_SESSIONS)
    expect(applyCashRow(NO_SESSIONS, row('SALE', { items: [] }), TERMINAL)).toBe(NO_SESSIONS)
    expect(applyCashRow(NO_SESSIONS, cut('Z'), TERMINAL)).toBe(NO_SESSIONS)
    expect(applyCashRow(NO_SESSIONS, close('Z'), TERMINAL)).toBe(NO_SESSIONS)
  })

  it('una apertura enviada usa el id que devolvió el backend', () => {
    expect(applyCashRow(NO_SESSIONS, { ...open('A'), status: 'SENT', serverId: 'S' }, TERMINAL).open!.id).toBe('S')
  })

  describe('apertura aplicada después de que el backend aceptó el final de la caja', () => {
    const cutOnly: EndLookup = (id) => (id === 'A' ? { status: 'CLOSING', cutAt: '2026-01-01T10:00:00Z' } : null)
    const closed: EndLookup = (id) => (id === 'A' ? { status: 'CLOSED', remaining: 7 } : null)
    const opened = (id: string) => applyCashRow(NO_SESSIONS, open(id), TERMINAL).open!

    it('cortada: queda en cierre sin tocar la caja abierta ni otro cierre pendiente', () => {
      const withC = { ...NO_SESSIONS, open: opened('C') }
      expect(applyCashRow(withC, open('A'), TERMINAL, cutOnly)).toMatchObject({ open: { id: 'C' }, pendingClosing: { id: 'A' } })
      const withZ = { ...withC, pendingClosing: { ...opened('Z'), status: 'CLOSING' as const } }
      expect(applyCashRow(withZ, open('A'), TERMINAL, cutOnly)).toBe(withZ)
      expect(applyCashRow({ ...withZ, open: opened('A') }, open('A'), TERMINAL, cutOnly)).toMatchObject({ open: null, pendingClosing: { id: 'Z' } })
    })

    it('cortada que figuraba abierta: pasa a cierre; repetir no cambia nada', () => {
      const pending = applyCashRow({ ...NO_SESSIONS, open: opened('A') }, open('A'), TERMINAL, cutOnly)
      expect(pending).toMatchObject({ open: null, pendingClosing: { id: 'A', status: 'CLOSING' } })
      expect(applyCashRow(pending, open('A'), TERMINAL, cutOnly)).toBe(pending)
    })

    it('cerrada: sale de donde esté; con otra caja a la vista no cambia su fondo propuesto', () => {
      expect(applyCashRow({ ...NO_SESSIONS, open: opened('A') }, open('A'), TERMINAL, closed)).toEqual({ ...NO_SESSIONS, suggestedOpeningAmount: 7 })
      const withC = { ...NO_SESSIONS, open: opened('C'), suggestedOpeningAmount: 3 }
      expect(applyCashRow(withC, open('A'), TERMINAL, closed)).toBe(withC)
    })

    it('la caja que esa apertura venía a cortar queda en cierre igual', () => {
      const withZ = { ...NO_SESSIONS, open: opened('Z') }
      expect(applyCashRow(withZ, open('A', { cutSessionId: 'Z' }), TERMINAL, closed)).toMatchObject({ open: null, pendingClosing: { id: 'Z' } })
    })
  })

  it('cashSessionOf', () => {
    expect([cashSessionOf(open('A')), cashSessionOf(cut('B')), cashSessionOf(row('SALE', {})), cashSessionOf(row('CASH_SESSION_CLOSE', '{'))])
      .toEqual(['A', 'B', null, null])
  })

  it('asCurrentSessions valida la forma', () => {
    for (const bad of [null, [], 'x', {}, { open: 1, pendingClosing: null }, { open: null, pendingClosing: { id: 1 } }]) {
      expect(asCurrentSessions(bad)).toBeNull()
    }
    expect(asCurrentSessions({ open: null, pendingClosing: null, suggestedOpeningAmount: 'x' })).toEqual(NO_SESSIONS)
  })
})

describe('store: migración v3 y estado', () => {
  let dir: string
  let stores: OutboxStore[]
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omero-cash-state-')); stores = [] })
  afterEach(() => { for (const s of stores) s.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const openStore = () => { const s = OutboxStore.open({ dataDir: dir, tenantId: TENANT, Database }); stores.push(s); return s }

  it('actualiza una base v2 con ventas pendientes sin perder filas ni su orden', () => {
    const file = resolveOutboxPath(dir, TENANT)
    const old = new Database(file)
    for (const m of OUTBOX_MIGRATIONS.filter((x) => x.version <= 2)) old.exec(m.sql)
    old.pragma('user_version = 2')
    const insert = old.prepare("INSERT INTO outbox (client_id, type, payload, created_at, status) VALUES (?, ?, '{}', ?, ?)")
    insert.run('v1', 'SALE', '2026-01-01T00:00:00Z', 'PENDING')
    insert.run('v2', 'CREDIT_COLLECTION', '2026-01-02T00:00:00Z', 'FAILED')
    old.close()

    const s = openStore()
    expect(s.list({ includeDismissed: true }).reverse().map((r) => [r.seq, r.clientId, r.status, r.localMeta])).toEqual([
      [1, 'v1', 'PENDING', null], [2, 'v2', 'FAILED', null],
    ])
    expect(s.enqueue({ type: 'CASH_SESSION_OPEN', payload: '{}' }).row.seq).toBe(3)
    s.close()
    const raw = new Database(file)
    expect(raw.pragma('user_version', { simple: true })).toBe(LATEST_OUTBOX_SCHEMA_VERSION)
    raw.close()
  })

  it('lo enviado desde la consulta se vuelve a aplicar sobre la respuesta del backend (que puede no incluirlo)', () => {
    const s = openStore()
    const r = open('A')
    s.enqueue({ type: r.type, payload: r.payload, clientId: 'A', sourceUserId: 'u' })
    s.markSent('A', { serverId: 'A', sentAt: '2026-01-01T00:00:05.000Z' })
    saveServerState(s, 'u', TERMINAL, NO_SESSIONS, '2026-01-01T00:00:01.000Z')
    expect(deriveCurrent(s, 'u', TERMINAL).open!.id).toBe('A')
    // Una respuesta pedida después del envío manda
    saveServerState(s, 'u', TERMINAL, NO_SESSIONS, '2026-01-01T00:00:09.000Z')
    expect(deriveCurrent(s, 'u', TERMINAL).open).toBeNull()
  })

  const send = (s: OutboxStore, r: OutboxRow, clientId: string) => {
    const queued = s.enqueue({ type: r.type, payload: r.payload, clientId, sourceUserId: 'u', localMeta: r.localMeta }).row
    s.markSent(clientId, { serverId: String(cashSessionOf(r)), sentAt: '2026-01-01T00:00:05.000Z' })
    recordAcceptedEnd(s, queued)
  }
  const pendingOpen = (s: OutboxStore, id: string) => s.enqueue({ type: 'CASH_SESSION_OPEN', payload: open(id).payload, clientId: id, sourceUserId: 'u' })

  it('un corte aceptado no hace retroceder un cierre, ni otro corte cambia la hora del primero', () => {
    const s = openStore()
    send(s, cut('A'), 'k1')
    send(s, row('CASH_SESSION_CLOSING_START', { sessionId: 'A', cutAt: '2026-01-01T23:00:00Z' }), 'k2')
    expect(acceptedEnd(s, 'A')).toEqual({ status: 'CLOSING', cutAt: '2026-01-01T10:00:00Z' })
    send(s, close('A', 7), 'x')
    send(s, cut('A'), 'k3')
    send(s, open('B', { cutSessionId: 'A' }), 'B')
    expect(acceptedEnd(s, 'A')).toEqual({ status: 'CLOSED', remaining: 7 })
    expect([acceptedEnd(s, 'B'), acceptedEnd(s, 'Z')]).toEqual([null, null])
    s.setMeta('cash_end:Z', '{roto')
    expect(acceptedEnd(s, 'Z')).toBeNull()
  })

  it('cortada por una apertura aceptada: su apertura pendiente la deja en cierre, no abierta', () => {
    const s = openStore()
    pendingOpen(s, 'A')
    send(s, open('B', { cutSessionId: 'A', openedAt: '2026-01-01T11:00:00Z' }), 'B')
    expect(deriveCurrent(s, 'u', TERMINAL)).toMatchObject({ open: null, pendingClosing: { id: 'A', status: 'CLOSING', cutAt: '2026-01-01T11:00:00Z' } })
  })

  /** Cola normal subida mientras se consultaba `current`: corte de Z, apertura de A, cierre de Z y final de A. */
  function replayWholeQueue(s: OutboxStore, closeA: boolean) {
    const rows = [cut('Z'), open('A', { cutSessionId: 'Z' }), close('Z', 3), cut('A'), ...(closeA ? [close('A', 7)] : [])]
    rows.forEach((r, i) => send(s, r, `r${i}`))
    const z = applyCashRow(NO_SESSIONS, open('Z'), TERMINAL).open
    saveServerState(s, 'u', TERMINAL, { ...NO_SESSIONS, open: z }, '2026-01-01T00:00:00.000Z')
    return deriveCurrent(s, 'u', TERMINAL)
  }

  it('repetir la cola entera respeta su orden: queda el fondo del último cierre', () => {
    expect(replayWholeQueue(openStore(), true)).toEqual({ ...NO_SESSIONS, suggestedOpeningAmount: 7 })
  })

  it('repetir la cola entera respeta su orden: el último corte queda pendiente de confirmar', () => {
    expect(replayWholeQueue(openStore(), false)).toMatchObject({ open: null, pendingClosing: { id: 'A', status: 'CLOSING' } })
  })

  it('remapear ignora payloads ilegibles y no pisa un borrador existente', () => {
    const s = openStore()
    s.enqueue({ type: 'SALE', payload: '{roto', clientId: 'x' })
    s.enqueue({ type: 'SALE', payload: JSON.stringify({ cashSessionId: 'A' }), clientId: 'y' })
    s.saveCashDraft('A', 'u', 'a')
    s.saveCashDraft('B', 'u', 'b')
    s.remapCashSession('A', 'B')
    expect(JSON.parse(s.getByClientId('y')!.payload).cashSessionId).toBe('B')
    expect(s.getCashDraft('B')!.payload).toBe('b')
    expect(s.resolveCashSessionId('A')).toBe('B')
    expect(s.resolveCashSessionId('Z')).toBe('Z')
  })
})
