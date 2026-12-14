import { Network } from '@capacitor/network'
import { prefGet, prefSet } from '../native/prefs'
import { createOutbox, type StoredItem } from './outbox'

export * from './outbox'

const KEY = 'outbox.items'

/** Cola de la app, guardada en el celular. Se vacía al vender, al volver la señal y cada 30 s. */
export const outbox = createOutbox({
  load: async () => (await prefGet<StoredItem[]>(KEY)) ?? [],
  save: items => prefSet(KEY, items),
})

let started = false
export function startOutboxSync(): void {
  if (started) return
  started = true
  void outbox.flush()
  setInterval(() => void outbox.flush(), 30_000)
  void Network.addListener('networkStatusChange', s => {
    if (s.connected) void outbox.flush()
  })
}
