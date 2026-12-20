import { Modal } from '@/app/components/ui/Modal'
import type { Discount } from '@/lib/pricing'

interface Props {
  discounts: Discount[]
  selectedIds: string[]
  index: string
  onSelect: (discount: Discount) => void
  onClose: () => void
}

export function DiscountsModal({ discounts, selectedIds, index, onSelect, onClose }: Props) {
  return <Modal isOpen onClose={onClose} closeOnEsc={false} title="Descuentos" size="md" accent="brand"
    subtitle="Escribí el número y presioná Enter para agregar">
    <div className="space-y-3">
      <div className="text-right pos-num" aria-live="polite">Número elegido <b>{index || '—'}</b></div>
      {discounts.length === 0 && <p className="pos-muted">No hay descuentos activos.</p>}
      {discounts.map((discount, i) => {
        const selected = selectedIds.includes(discount.id)
        return <button key={discount.id} className="pos-line w-full text-left disabled:opacity-60"
          disabled={selected} onClick={() => onSelect(discount)}>
          <span className="pos-line-idx">{i + 1}</span>
          <span className="flex-1">{discount.name}</span>
          <span className="pos-success">{selected ? 'Agregado' : discount.percent + ' %'}</span>
        </button>
      })}
    </div>
  </Modal>
}

