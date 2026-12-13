'use client'

import type { RefObject } from 'react'
import { Modal, ModalButton } from '@/app/components/ui/Modal'
import type { CashSession } from '@/lib/cash/types'
import { cashSessionLabel } from '../../hooks/useCashSession'
import type { CashSummaryState } from '../../hooks/useCashSummary'
import { openTooLong } from './format'
import { CashSummaryView } from './CashSummaryView'

interface Props {
  show: boolean
  open: CashSession | null
  pendingClosing: CashSession | null
  summary: CashSummaryState
  warningHours: number | null
  canClose: boolean
  /** Cierre a ciegas: no se muestra el efectivo esperado. */
  blind: boolean
  /** Se pidió finalizar: falta el segundo Enter. */
  armed: boolean
  busy: boolean
  scrollRef?: RefObject<HTMLDivElement>
  onFinish: () => void
  onResume: () => void
  onClose: () => void
}

/** Resumen de la caja actual (TAB con el control de caja activo). Las teclas las maneja `useCashPanel`. */
export function CashSummaryModal({
  show, open, pendingClosing, summary, warningHours, canClose, blind, armed, busy, scrollRef, onFinish, onResume, onClose,
}: Props) {
  if (!show) return null

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnEsc={false}
      accent="primary"
      size="lg"
      title="Resumen de la caja"
      footer={
        <>
          <ModalButton variant="secondary" onClick={onClose}>Esc — Cerrar</ModalButton>
          {canClose && pendingClosing && (
            <ModalButton variant="brand" onClick={onResume}>Enter — Terminar cierre pendiente</ModalButton>
          )}
          {canClose && open && (
            <ModalButton variant={armed ? 'danger' : pendingClosing ? 'secondary' : 'brand'} onClick={onFinish} disabled={busy}>
              {busy ? 'Iniciando el cierre…' : armed ? 'Enter — Confirmar: finalizar caja' : `${pendingClosing ? 'F' : 'F / Enter'} — Finalizar caja`}
            </ModalButton>
          )}
        </>
      }
    >
      <div ref={scrollRef} className="space-y-4 max-h-[60vh] overflow-y-auto">
        {armed && (
          <div className="o-alert o-alert-warning" role="alert">
            Presioná Enter otra vez para finalizar la caja. Lo que vendas después va a una caja nueva. Esc cancela.
          </div>
        )}
        {pendingClosing && (
          <div className="o-alert o-alert-warning" role="status" data-testid="cash-pending-notice">
            Cierre pendiente de {cashSessionLabel(pendingClosing)}. Terminalo antes de cerrar otra caja.
          </div>
        )}
        {open && openTooLong(open, warningHours) && (
          <div className="o-alert o-alert-warning" role="status">Esta caja está abierta hace más de {warningHours} h.</div>
        )}

        {!open && (
          <div className="pos-muted text-center py-8">
            {busy ? 'Iniciando el cierre…' : 'No hay una caja abierta. Presioná I para iniciarla.'}
          </div>
        )}
        {open && summary.error && <div className="o-alert o-alert-error" role="alert">{summary.error} Presioná + para reintentar.</div>}
        {open && summary.summary && <CashSummaryView summary={summary.summary} blind={blind} />}
        {open && !summary.summary && summary.loading && <div className="pos-muted text-center py-8 text-xl">Cargando…</div>}
      </div>
    </Modal>
  )
}
