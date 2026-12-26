import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { prefGet, prefSet } from '../../native/prefs'
import { useSession } from '../../state/session'
import { nameFromConfig, type ConfigEntry } from './mercadoPagoQr'

const CACHE_KEY = 'cobro.businessName'

interface MeResponse {
  tenant?: { name?: string | null } | null
  business?: { name?: string | null } | null
}

const clean = (v: string | null | undefined): string | null => (v && v.trim() ? v.trim() : null)

/**
 * Nombre del negocio para la pantalla del QR. `/api/business/config` no tiene (todavía) una clave con el nombre, así
 * que se usa el de `/api/auth/me` (negocio, o si no la cuenta). Se guarda en el celular para verlo sin señal; si nunca
 * se pudo leer, el nombre del usuario.
 */
export function useBusinessName(): string {
  const userName = useSession(s => s.user?.name) ?? ''
  const [name, setName] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const cached = await prefGet<string>(CACHE_KEY).catch(() => null)
      if (alive && cached) setName(cached)
      let found: string | null = null
      const cfg = await api<ConfigEntry[]>('/api/business/config')
      if (cfg.ok) found = nameFromConfig(cfg.data)
      if (!found) {
        const me = await api<MeResponse>('/api/auth/me')
        if (me.ok) found = clean(me.data?.business?.name) ?? clean(me.data?.tenant?.name)
      }
      if (alive && found) {
        setName(found)
        void prefSet(CACHE_KEY, found).catch(() => {})
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  return name ?? userName
}
