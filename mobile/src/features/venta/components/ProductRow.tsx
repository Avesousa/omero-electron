import { ListPlus, Scale } from 'lucide-react'
import { memo } from 'react'
import { needsWeightEntry, toQuantityProduct } from '../../../domain/cartLines'
import { formatMoney } from '../../../domain/money'
import { formatStock, priceSuffix } from '../../../domain/quantity'
import type { Product } from '../../../domain/types'
import { useLongPress } from '../useLongPress'

/**
 * Fila de la lista de productos: tocar agrega 1; mantener apretado (o el botón) pide la cantidad. En los pesables,
 * tocar el nombre o el botón abre directo la carga del peso: no hace falta mantener apretado.
 */
export const ProductRow = memo(function ProductRow({ product, onAdd, onAddMany }: {
  product: Product
  onAdd(product: Product): void
  onAddMany(product: Product): void
}) {
  const weighed = needsWeightEntry(product)
  const longPress = useLongPress(() => onAdd(product), () => onAddMany(product))
  const press = weighed ? { onClick: () => onAddMany(product) } : longPress
  const qp = toQuantityProduct(product)
  const out = product.stock <= 0
  return (
    <li className="flex items-stretch bg-surface">
      <div
        role="button"
        tabIndex={0}
        aria-label={weighed ? `Cargar el peso de ${product.name}` : `Agregar ${product.name}`}
        {...press}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (weighed ? onAddMany(product) : onAdd(product))}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 active:bg-muted"
      >
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 truncate font-semibold">
            {weighed && <Scale size={14} className="shrink-0 text-ink-4" />}
            <span className="truncate">{product.name}</span>
          </p>
          <p className="truncate text-xs text-ink-3">
            Cód. {product.code}
            {product.barcode && product.barcode !== product.code ? ` · ${product.barcode}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-bold tabular-nums">
            {formatMoney(product.price)}
            <span className="text-xs font-medium text-ink-4">{priceSuffix(qp)}</span>
          </p>
          <p className={`text-xs tabular-nums ${out ? 'font-semibold text-danger' : 'text-ink-3'}`}>
            {out ? 'Sin stock' : `Stock ${formatStock(qp, product.stock)}`}
          </p>
        </div>
      </div>
      <button
        type="button"
        aria-label={weighed ? `Cargar el peso de ${product.name}` : `Agregar varias unidades de ${product.name}`}
        onClick={() => onAddMany(product)}
        className="flex w-14 shrink-0 items-center justify-center text-brand active:bg-ok-soft"
      >
        {weighed ? <Scale size={24} /> : <ListPlus size={24} />}
      </button>
    </li>
  )
})
