import { describe, it, expect } from 'vitest'
import { createOutbox, describeItem, summarizeOutbox, type OutboxItem, type SendResult, type StoredItem } from './outbox'

const memStore = () => {
  let data: StoredItem[] = []
  return { load: async () => data.map(d => ({ ...d })), save: async (x: StoredItem[]) => void (data = x) }
}
const sale = (id: string): OutboxItem => ({ type: 'SALE', clientId: id, createdAt: '2026-12-14T10:00:00Z', sale: {} })

describe('outbox', () => {
  it('manda y vacía la cola', async () => {
    const ob = createOutbox(memStore(), async items => ({
      ok: true,
      results: items.map(i => ({ clientId: i.clientId, status: 'CREATED' as const })),
    }))
    await ob.enqueue(sale('a'))
    await ob.enqueue(sale('a')) // duplicado local: no se agrega dos veces
    await ob.enqueue(sale('b'))
    expect(await ob.flush()).toMatchObject({ sent: 2, pending: 0 })
    expect(await ob.items()).toHaveLength(0)
  })

  it('sin conexión deja todo pendiente', async () => {
    const ob = createOutbox(memStore(), async (): Promise<SendResult> => ({ ok: false, offline: true }))
    await ob.enqueue(sale('a'))
    expect(await ob.flush()).toMatchObject({ sent: 0, pending: 1, offline: true })
    expect((await ob.items())[0].attempts).toBe(1)
  })

  it('un rechazo por validación no se reintenta; un error interno sí', async () => {
    const ob = createOutbox(memStore(), async items => ({
      ok: true,
      results: items.map(i =>
        i.clientId === 'mal'
          ? { clientId: i.clientId, status: 'REJECTED' as const, error: { code: 'VALIDATION', message: 'x' } }
          : i.clientId === 'srv'
            ? { clientId: i.clientId, status: 'REJECTED' as const, error: { code: 'INTERNAL_ERROR', message: 'y' } }
            : { clientId: i.clientId, status: 'DUPLICATE' as const },
      ),
    }))
    await ob.enqueue(sale('ok'))
    await ob.enqueue(sale('mal'))
    await ob.enqueue(sale('srv'))
    const r = await ob.flush()
    expect(r).toMatchObject({ sent: 1, rejected: 1, pending: 1 })
    const left = await ob.items()
    expect(left.find(s => s.item.clientId === 'mal')?.rejected?.code).toBe('VALIDATION')
    expect(left.find(s => s.item.clientId === 'srv')?.attempts).toBe(1)
  })
})

describe('outbox por negocio', () => {
  const okAll = async (items: OutboxItem[]): Promise<SendResult> => ({
    ok: true,
    results: items.map(i => ({ clientId: i.clientId, status: 'CREATED' as const })),
  })

  it('sin sesión no manda nada', async () => {
    let sent = 0
    const ob = createOutbox(memStore(), async items => ((sent += items.length), okAll(items)), () => null)
    await ob.enqueue(sale('a'))
    expect(await ob.flush()).toMatchObject({ sent: 0, pending: 1 })
    expect(sent).toBe(0)
  })

  it('con otro negocio guarda las ventas del anterior sin mandarlas', async () => {
    let tenant: string | null = 'A'
    const seen: string[] = []
    const ob = createOutbox(memStore(), async items => (seen.push(...items.map(i => i.clientId)), okAll(items)), () => tenant)
    await ob.enqueue(sale('deA'))
    expect((await ob.items())[0].tenantId).toBe('A')
    tenant = 'B'
    await ob.enqueue(sale('deB'))
    await ob.flush()
    expect(seen).toEqual(['deB'])
    expect((await ob.items()).map(s => s.item.clientId)).toEqual(['deA'])
    tenant = 'A'
    await ob.flush()
    expect(seen).toEqual(['deB', 'deA'])
    expect(await ob.items()).toHaveLength(0)
  })

  it('resume pendientes, rechazados y los de otro negocio', () => {
    const items: StoredItem[] = [
      { item: sale('1'), attempts: 0, tenantId: 'A' },
      { item: sale('2'), attempts: 1, tenantId: 'A', rejected: { code: 'VALIDATION', message: 'sin stock' } },
      { item: sale('3'), attempts: 0, tenantId: 'B' },
      { item: sale('4'), attempts: 0 },
    ]
    const r = summarizeOutbox(items, 'A')
    expect(r.pending).toBe(2)
    expect(r.rejected.map(s => s.item.clientId)).toEqual(['2'])
    expect(r.otherBusiness).toBe(1)
  })

  it('describe una venta con su total', () => {
    expect(describeItem({ ...sale('x'), sale: { total: 1800 } })).toEqual({ label: 'Venta', total: 1800 })
    expect(describeItem({ type: 'CASH_SESSION_OPEN', clientId: 'y', createdAt: '' })).toEqual({ label: 'Apertura de caja', total: null })
  })
})
