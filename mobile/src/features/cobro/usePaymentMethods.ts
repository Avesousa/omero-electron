import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { FALLBACK_PAYMENT_METHODS, checkoutMethods, type PaymentMethod } from '../../domain/paymentMethods'
import { prefGet, prefSet } from '../../native/prefs'

const CACHE_KEY = 'cobro.paymentMethods'

const sorted = (list: readonly PaymentMethod[]) =>
  [...list].filter(m => m.active !== false).sort((a, b) => a.sortOrder - b.sortOrder || a.shortcutKey - b.shortcutKey)

/**
 * Medios de pago activos del cobro: la última lista que dio el servidor (guardada en el celular) y, si nunca se
 * pudo cargar, Efectivo y Mercado Pago de respaldo. Crédito (fiado) queda afuera por ahora.
 */
export function usePaymentMethods() {
  const [all, setAll] = useState<PaymentMethod[]>(() => sorted(FALLBACK_PAYMENT_METHODS))

  useEffect(() => {
    let alive = true
    void (async () => {
      const cached = await prefGet<PaymentMethod[]>(CACHE_KEY).catch(() => null)
      if (alive && Array.isArray(cached) && cached.length > 0) setAll(sorted(cached))
      const r = await api<PaymentMethod[]>('/api/payment-methods/active')
      if (!alive) return
      if (r.ok && Array.isArray(r.data) && r.data.length > 0) {
        setAll(sorted(r.data))
        void prefSet(CACHE_KEY, r.data).catch(() => {})
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  return useMemo(() => checkoutMethods(all, { canCredit: false }), [all])
}
