import { create } from 'zustand'
import { DEFAULT_SCALE_CONFIG, SCALE_CONFIG_KEYS, scaleConfigFromEntries, type ScaleConfig, type ScaleConfigKey } from '../../domain/scale'
import { prefGet, prefSet } from '../../native/prefs'
import { readBusinessConfig } from './businessConfig'

/**
 * Configuración de balanza del negocio (claves `scale_*`), leída clave por clave como `useScaleConfig` del escritorio.
 * Se conserva lo último conocido (también en el celular); si nunca se leyó `scale_enabled`, la balanza queda apagada
 * y un código de 13 dígitos se busca como un código de barras común.
 */
const CACHE_KEY = 'venta.scaleConfig'

type Entries = Partial<Record<ScaleConfigKey, string | null>>

export const useScaleConfig = create<{ config: ScaleConfig; entries: Entries }>(() => ({
  config: DEFAULT_SCALE_CONFIG,
  entries: {},
}))

export async function loadScaleConfigFromCache(): Promise<void> {
  const entries = await prefGet<Entries>(CACHE_KEY)
  if (entries && entries.scale_enabled !== undefined && useScaleConfig.getState().entries.scale_enabled === undefined) {
    useScaleConfig.setState({ entries, config: scaleConfigFromEntries(entries) })
  }
}

export async function refreshScaleConfig(): Promise<void> {
  const entries: Entries = { ...useScaleConfig.getState().entries }
  await Promise.all(
    SCALE_CONFIG_KEYS.map(async key => {
      const value = await readBusinessConfig(key)
      if (value !== undefined) entries[key] = value
    }),
  )
  if (entries.scale_enabled === undefined) return
  useScaleConfig.setState({ entries, config: scaleConfigFromEntries(entries) })
  await prefSet(CACHE_KEY, entries)
}
