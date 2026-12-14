import { describe, it, expect } from 'vitest'
import { createOutbox, type OutboxItem, type SendResult, type StoredItem } from './outbox'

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
