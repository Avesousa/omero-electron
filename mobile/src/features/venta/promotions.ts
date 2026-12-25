import { create } from 'zustand'
import { api } from '../../api/client'
import { DEFAULT_TENANT_TZ, type Promotion } from '../../domain/promotions'
import { prefGet, prefSet } from '../../native/prefs'
import { readBusinessConfig } from './businessConfig'

/**
 * Promociones vigentes del negocio y su zona horaria (la vigencia por día y horario se evalúa en la hora del negocio).
 * Se guardan en el celular para aplicar las promos también sin conexión, como el catálogo.
 */
const CACHE_KEY = 'venta.promotions'

interface PromotionsState {
  promotions: Promotion[]
  timeZone: string
  loadedAt: number | null
}

export const usePromotions = create<PromotionsState>(() => ({ promotions: [], timeZone: DEFAULT_TENANT_TZ, loadedAt: null }))

function isValidZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('es-AR', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export async function loadPromotionsFromCache(): Promise<void> {
  const cached = await prefGet<PromotionsState>(CACHE_KEY)
  if (cached?.promotions && usePromotions.getState().loadedAt == null) usePromotions.setState(cached)
}

/** Trae las promos activas y la zona del negocio. Sin conexión conserva lo último conocido. */
export async function refreshPromotions(): Promise<boolean> {
  const [r, tz] = await Promise.all([api<Promotion[]>('/api/promotions'), readBusinessConfig('timezone')])
  const current = usePromotions.getState()
  const timeZone = tz === undefined ? current.timeZone : tz && isValidZone(tz) ? tz : DEFAULT_TENANT_TZ
  if (!r.ok) {
    if (timeZone !== current.timeZone) usePromotions.setState({ timeZone })
    return false
  }
  const next: PromotionsState = {
    promotions: (r.data ?? []).filter(p => p.status === 'ACTIVE'),
    timeZone,
    loadedAt: Date.now(),
  }
  usePromotions.setState(next)
  await prefSet(CACHE_KEY, next)
  return true
}
