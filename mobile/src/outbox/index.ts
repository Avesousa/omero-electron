import { Network } from '@capacitor/network'
import { create } from 'zustand'
import { prefGet, prefSet } from '../native/prefs'
import { useSession } from '../state/session'
import { createOutbox, summarizeOutbox, type OutboxSummary, type StoredItem } from './outbox'

export * from './outbox'

const KEY = 'outbox.items'

/** Cola de la app, guardada en el celular. Se vacía al vender, al volver la señal y cada 30 s. */
export const outbox = createOutbox(
  {
    load: async () => (await prefGet<StoredItem[]>(KEY)) ?? [],
    save: items => prefSet(KEY, items),
  },
  undefined,
  () => {
    const s = useSession.getState()
    return s.status === 'signed-in' ? (s.user?.tenantId ?? null) : null
  },
)

/** Lo que falta subir, para mostrarlo en Configuración y en la barra de abajo. */
export const useOutboxStatus = create<OutboxSummary>(() => summarizeOutbox([], null))

const refresh = (items: StoredItem[]) =>
  useOutboxStatus.setState(summarizeOutbox(items, useSession.getState().user?.tenantId ?? null))

outbox.subscribe(refresh)

let started = false
export function startOutboxSync(): void {
  void outbox.items().then(refresh)
  if (started) return
  started = true
  void outbox.flush()
  setInterval(() => void outbox.flush(), 30_000)
  void Network.addListener('networkStatusChange', s => {
    if (s.connected) void outbox.flush()
  })
}
