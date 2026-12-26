'use client'

import { useEffect, useState } from 'react'
import type { CashSession } from '@/lib/cash/types'
import { formatDateTimeTz } from '@/lib/tenantTime'
import { openingLabel, openTooLong, sinceLabel } from './format'

interface Props {
  open: CashSession | null
  pendingClosing: CashSession | null
  /** Aviso de caja abierta hace más de estas horas; null = sin aviso. */
  warningHours: number | null
  onPendingClick: () => void
  /** Cierre a ciegas: el fondo inicial no se muestra. */
  blind?: boolean
}

/** Marca de la caja en el encabezado del POS: abierta desde, fondo, aviso de muchas horas y cierre pendiente. */
export function CashStatusBadge({ open, pendingClosing, warningHours, onPendingClick, blind = false }: Props) {
  // El aviso por horas depende del reloj: se vuelve a evaluar cada minuto.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 60_000)
    return () => clearInterval(timer)
  }, [])

  if (!open && !pendingClosing) return null

  return (
    <div className="flex items-center gap-2 flex-wrap justify-end" data-testid="cash-badge">
      {open && (
        <span className="pos-chip is-ok">
          <span className="pos-dot" />
          Caja abierta · desde {sinceLabel(open.openedAt)}{blind ? '' : ` · ${openingLabel(open.openingAmount)}`}
        </span>
      )}
      {open && openTooLong(open, warningHours) && (
        <span className="pos-chip is-warn" data-testid="cash-open-too-long">Abierta hace más de {warningHours} h</span>
      )}
      {pendingClosing && (
        <button type="button" className="pos-chip is-warn cursor-pointer" onClick={onPendingClick} title="Retomar el cierre">
          Cierre pendiente de la caja del {formatDateTimeTz(pendingClosing.openedAt, { day: '2-digit', month: '2-digit' })}
        </button>
      )}
    </div>
  )
}
