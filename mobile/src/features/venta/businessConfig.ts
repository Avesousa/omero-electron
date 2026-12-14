import { api } from '../../api/client'

interface ConfigEntry {
  key: string
  value: string | null
}

/**
 * Una clave de la configuración del negocio (`GET /api/business/config/{key}`), como la lee el POS de escritorio.
 * `undefined` si no se pudo leer (sin conexión o error): quien llama conserva lo último conocido.
 */
export async function readBusinessConfig(key: string): Promise<string | null | undefined> {
  const r = await api<ConfigEntry>(`/api/business/config/${encodeURIComponent(key)}`)
  return r.ok ? (r.data?.value ?? null) : undefined
}
