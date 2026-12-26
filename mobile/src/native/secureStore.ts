import { Capacitor } from '@capacitor/core'
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin'

/**
 * Guardado de secretos (secreto de la caja). En Android va al Keystore; en el navegador de desarrollo cae a
 * localStorage, que es solo para probar con `npm run dev`.
 */
const native = () => Capacitor.isNativePlatform()

export async function secureGet(key: string): Promise<string | null> {
  if (!native()) return localStorage.getItem(`secure:${key}`)
  try {
    const { value } = await SecureStoragePlugin.get({ key })
    return value ?? null
  } catch {
    return null // el plugin tira si la clave no existe
  }
}

export async function secureSet(key: string, value: string): Promise<void> {
  if (!native()) {
    localStorage.setItem(`secure:${key}`, value)
    return
  }
  await SecureStoragePlugin.set({ key, value })
}

export async function secureRemove(key: string): Promise<void> {
  if (!native()) {
    localStorage.removeItem(`secure:${key}`)
    return
  }
  try {
    await SecureStoragePlugin.remove({ key })
  } catch {
    /* no existía */
  }
}
