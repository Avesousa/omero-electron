'use client'

import { Modal, ModalButton } from '@/app/components/ui/Modal'
import type { CashSession } from '@/lib/cash/types'
import { formatMoney } from '@/lib/money'
import { cashSessionLabel } from '../../hooks/useCashSession'
import { parseCashAmount } from '../../lib/cashAmount'
import { KeyboardGuide } from '../keyboard/KeyboardGuide'

interface Props {
  show: boolean
  /** Monto que está escribiendo el cajero; vacío = usar el propuesto. */
  input: string
  /** Fondo propuesto (restante del último cierre); null = todavía no se conoce. */
  suggested: number | null
  /** Cierre anterior sin confirmar: el fondo queda "a definir". */
  pendingClosing: CashSession | null
  onConfirm: () => void
  onCancel: () => void
  onKeyPress?: (key: string) => void
}

function hint(input: string, suggested: number | null, pending: CashSession | null): string {
  if (input) return 'Enter inicia la caja con este monto.'
  if (pending) return `Se completa al confirmar el cierre pendiente de ${cashSessionLabel(pending)}. También podés escribir un monto.`
  if (suggested === null) return 'Se toma lo que quedó en el último cierre. También podés escribir un monto.'
  return 'Es lo que quedó en el último cierre. Enter confirma, o escribí otro monto.'
}

/** «Iniciar caja» (tecla I): confirma o corrige el fondo inicial. Las teclas las maneja la pantalla del POS. */
export function OpenCashModal({ show, input, suggested, pendingClosing, onConfirm, onCancel, onKeyPress }: Props) {
  if (!show) return null

  const typed = parseCashAmount(input)
  const amount = typed ?? (input ? null : pendingClosing ? null : suggested)
  const shown = amount !== null && amount !== undefined ? formatMoney(amount) : input ? input : 'A definir'

  return (
    <Modal
      isOpen
      onClose={onCancel}
      closeOnEsc={false}
      accent="success"
      size="sm"
      title="Iniciar caja"
      footer={
        <>
          <ModalButton variant="secondary" onClick={onCancel}>Esc — Cancelar</ModalButton>
          <ModalButton variant="success" onClick={onConfirm}>Enter — Iniciar caja</ModalButton>
        </>
      }
    >
      <div className="text-center space-y-4">
        <p className="pos-eyebrow">Fondo inicial</p>
        <div className="pos-entry !border-[var(--pos-primary-2)] !shadow-[0_0_0_6px_var(--pos-primary-soft)]">
          <div className="v pos-num !text-[var(--pos-primary)]" data-testid="cash-opening-amount">{shown}</div>
        </div>
        <p className="text-[var(--pos-muted)] text-sm">{hint(input, suggested, pendingClosing)}</p>
        <KeyboardGuide variant="cash" onKeyPress={onKeyPress} />
      </div>
    </Modal>
  )
}
