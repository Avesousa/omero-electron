import { Preferences } from '@capacitor/preferences'

/** Datos no secretos que sobreviven entre aperturas de la app (catálogo, id de la caja, preferencias). */
export async function prefGet<T>(key: string): Promise<T | null> {
  const { value } = await Preferences.get({ key })
  if (value == null) return null
  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

export async function prefSet(key: string, value: unknown): Promise<void> {
  await Preferences.set({ key, value: JSON.stringify(value) })
}

export async function prefRemove(key: string): Promise<void> {
  await Preferences.remove({ key })
}

export async function prefKeys(): Promise<string[]> {
  return (await Preferences.keys()).keys
}
