import { api } from '../api/client'

/**
 * Cola de ventas/gastos/caja. TODA venta entra acá y se manda a POST /api/sync/batch (idempotente por clientId):
 * con señal sale al instante, sin señal queda guardada y se manda sola cuando vuelve la conexión.
 * Contrato: omero-backend SyncBatchRequest / SyncBatchResponse.
 */
export type OutboxType =
  | 'SALE'
  | 'EXPENSE'
  | 'CREDIT_COLLECTION'
  | 'CASH_SESSION_OPEN'
  | 'CASH_SESSION_CLOSING_START'
  | 'CASH_SESSION_CLOSE'

export interface OutboxItem {
  type: OutboxType
  clientId: string
  createdAt: string
  sourceUserId?: string
  sale?: unknown
  expense?: unknown
  creditCollection?: unknown
  cashSessionOpen?: unknown
  cashClosingStart?: unknown
  cashClose?: unknown
}

export interface StoredItem {
  item: OutboxItem
  attempts: number
  /** REJECTED por validación: no se reintenta; queda para mostrarle al cajero. */
  rejected?: { code: string; message: string }
}

export interface SyncResult {
  clientId: string
  status: 'CREATED' | 'DUPLICATE' | 'REJECTED'
  entityId?: string | null
  error?: { code: string; message: string } | null
}

export interface OutboxStore {
  load(): Promise<StoredItem[]>
  save(items: StoredItem[]): Promise<void>
}

export const MAX_BATCH = 100

export function newClientId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function createOutbox(store: OutboxStore, send = sendBatch) {
  let flushing: Promise<FlushResult> | null = null
  const listeners = new Set<(items: StoredItem[]) => void>()
  const emit = (items: StoredItem[]) => listeners.forEach(l => l(items))

  async function enqueue(item: OutboxItem): Promise<void> {
    const items = await store.load()
    if (!items.some(s => s.item.clientId === item.clientId)) items.push({ item, attempts: 0 })
    await store.save(items)
    emit(items)
  }

  async function doFlush(): Promise<FlushResult> {
    const result: FlushResult = { sent: 0, rejected: 0, pending: 0, offline: false }
    const tried = new Set<string>()
    for (;;) {
      const items = await store.load()
      // Cada ítem se intenta una vez por corrida (un error interno espera a la próxima).
      const pending = items.filter(s => !s.rejected && !tried.has(s.item.clientId))
      if (pending.length === 0) break
      const batch = pending.slice(0, MAX_BATCH)
      batch.forEach(s => tried.add(s.item.clientId))
      const r = await send(batch.map(s => s.item))
      if (!r.ok) {
        result.offline = r.offline
        const bumped = items.map(s => (batch.includes(s) ? { ...s, attempts: s.attempts + 1 } : s))
        await store.save(bumped)
        emit(bumped)
        break
      }
      const byId = new Map(r.results.map(x => [x.clientId, x]))
      const next: StoredItem[] = []
      for (const s of items) {
        const res = batch.includes(s) ? byId.get(s.item.clientId) : undefined
        if (!res) {
          next.push(s)
        } else if (res.status === 'REJECTED' && res.error?.code !== 'INTERNAL_ERROR') {
          next.push({ ...s, rejected: { code: res.error?.code ?? 'VALIDATION', message: res.error?.message ?? '' } })
          result.rejected++
        } else if (res.status === 'REJECTED') {
          next.push({ ...s, attempts: s.attempts + 1 })
        } else {
          result.sent++
        }
      }
      await store.save(next)
      emit(next)
    }
    result.pending = (await store.load()).filter(s => !s.rejected).length
    return result
  }

  return {
    enqueue,
    /** Manda lo pendiente (una sola corrida a la vez). */
    flush(): Promise<FlushResult> {
      if (!flushing) flushing = doFlush().finally(() => (flushing = null))
      return flushing
    },
    items: () => store.load(),
    subscribe(l: (items: StoredItem[]) => void) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    async dismissRejected(clientId: string) {
      const items = (await store.load()).filter(s => !(s.rejected && s.item.clientId === clientId))
      await store.save(items)
      emit(items)
    },
  }
}

export interface FlushResult {
  sent: number
  rejected: number
  pending: number
  offline: boolean
}

export type SendResult = { ok: true; results: SyncResult[] } | { ok: false; offline: boolean }

export async function sendBatch(items: OutboxItem[]): Promise<SendResult> {
  const r = await api<{ results: SyncResult[] }>('/api/sync/batch', { method: 'POST', body: { items }, timeoutMs: 30_000 })
  if (!r.ok) return { ok: false, offline: !!r.offline }
  return { ok: true, results: r.data?.results ?? [] }
}
