import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/apiClient'
import {
  CASH_CONFIG_KEYS, CASH_ENABLED_KEY, cashConfigFromEntries, DEFAULT_CASH_CONFIG, type CashConfig, type CashConfigKey,
} from '@/lib/cash/config'

/**
 * Configuración de caja del negocio (claves `cash_*`). Se relee al entrar al POS, cada 5 minutos y al volver la conexión.
 * Cada clave se pide por separado para que el servidor local del escritorio las sirva desde su caché sin conexión.
 *
 * Con el control apagado SOLO se consulta `cash_control_enabled`. Ante cualquier error se conserva lo último conocido; si
 * nunca hubo, el control queda apagado (el POS funciona como siempre).
 */

interface ConfigEntry {
  key: string
  value: string | null
}

const REFRESH_MS = 5 * 60_000

export function useCashConfig(options: { refreshKey?: unknown } = {}): { config: CashConfig; reload: () => Promise<void> } {
  const { refreshKey } = options
  const [config, setConfig] = useState<CashConfig>(DEFAULT_CASH_CONFIG)
  const known = useRef<Partial<Record<CashConfigKey, string | null>>>({})
  const mounted = useRef(true)

  const read = useCallback(async (key: CashConfigKey) => {
    try {
      const result = await apiFetch<ConfigEntry>(`/api/business/config/${encodeURIComponent(key)}`)
      if (result.success) known.current[key] = result.data?.value ?? null
    } catch {
      /* se conserva el último valor de esa clave */
    }
  }, [])

  const reload = useCallback(async () => {
    await read(CASH_ENABLED_KEY)
    if (cashConfigFromEntries(known.current).enabled) {
      await Promise.all(CASH_CONFIG_KEYS.filter(key => key !== CASH_ENABLED_KEY).map(read))
    }
    if (!mounted.current) return
    const next = cashConfigFromEntries(known.current)
    // Misma configuración → mismo objeto: la pantalla no se vuelve a dibujar.
    setConfig(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [read])

  useEffect(() => {
    mounted.current = true
    void reload()
    const timer = setInterval(() => void reload(), REFRESH_MS)
    return () => {
      mounted.current = false
      clearInterval(timer)
    }
    // refreshKey (p. ej. online) fuerza una relectura cuando cambia la conexión
  }, [reload, refreshKey])

  return { config, reload }
}
