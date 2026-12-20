import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/apiClient'
import type { Promotion } from '@/lib/pricing'

export function usePromotions() {
  const [promotions, setPromotions] = useState<Promotion[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let current = true
    void apiFetch<Promotion[]>('/api/promotions').then(result => {
      if (current && result.success) setPromotions(result.data.filter(p => p.status === 'ACTIVE'))
    }).catch(error => console.error('Error al cargar promociones:', error))
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [])
  return { promotions, loading }
}

