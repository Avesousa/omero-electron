import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/apiClient'
import type { Discount } from '@/lib/pricing'

export function useDiscounts(enabled: boolean) {
  const [discounts, setDiscounts] = useState<Discount[]>([])
  useEffect(() => {
    if (!enabled) return
    let current = true
    void apiFetch<Discount[]>('/api/discounts').then(result => {
      if (current && result.success) setDiscounts(result.data
        .filter(d => d.status === 'ACTIVE')
        .sort((a,b) => a.sortOrder - b.sortOrder))
    }).catch(error => console.error('Error al cargar descuentos:', error))
    return () => { current = false }
  }, [enabled])
  return enabled ? discounts : []
}

