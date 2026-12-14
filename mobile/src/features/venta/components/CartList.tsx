import { ScanBarcode } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { formatMoney } from '../../../domain/money'
import { lineSavings } from '../../../domain/promotions'
import type { CartItem } from '../../../domain/types'
import { CartLine } from './CartLine'

/** Carrito de la venta: lo último agregado queda abajo y a la vista. */
export function CartList({ items, onTap, onRemove }: {
  items: CartItem[]
  onTap(item: CartItem): void
  onRemove(item: CartItem): void
}) {
  const end = useRef<HTMLDivElement>(null)
  const lastId = items.at(-1)?.id
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [lastId, items.length])

  if (items.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-slate-400">
        <ScanBarcode size={56} strokeWidth={1.5} />
        <p className="text-lg font-semibold text-slate-500">Escaneá o escribí un código</p>
        <p className="text-sm">Tocá un producto para cambiar la cantidad. Deslizalo a la izquierda para quitarlo.</p>
      </div>
    )
  }

  const units = items.reduce((n, i) => n + (i.saleUnit === 'KG' ? 1 : i.quantity), 0)
  const savings = items.reduce((s, i) => s + lineSavings(i), 0)
  return (
    <div>
      <div className="sticky top-0 z-10 flex items-center justify-between bg-slate-100/95 px-4 py-2 text-xs font-semibold text-slate-500 backdrop-blur">
        <span>
          {units} {units === 1 ? 'producto' : 'productos'}
        </span>
        {savings > 0 && <span className="text-brand">Ahorro por promociones {formatMoney(savings)}</span>}
      </div>
      <ul className="divide-y divide-slate-100">
        {items.map((item, i) => (
          <CartLine
            key={item.id}
            item={item}
            highlight={i === items.length - 1}
            onTap={() => onTap(item)}
            onRemove={() => onRemove(item)}
          />
        ))}
      </ul>
      <div ref={end} className="h-2" />
    </div>
  )
}
