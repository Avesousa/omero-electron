import { ListPlus, Scale } from 'lucide-react'
import { memo } from 'react'
import { needsWeightEntry, toQuantityProduct } from '../../../domain/cartLines'
import { formatMoney } from '../../../domain/money'
import { formatStock, priceSuffix } from '../../../domain/quantity'
import type { Product } from '../../../domain/types'
import { useLongPress } from '../useLongPress'

/** Fila de la lista de productos: tocar agrega 1; mantener apretado (o el botón) pide la cantidad. */
export const ProductRow = memo(function ProductRow({ product, onAdd, onAddMany }: {
  product: Product
  onAdd(product: Product): void
  onAddMany(product: Product): void
}) {
  const press = useLongPress(() => onAdd(product), () => onAddMany(product))
  const qp = toQuantityProduct(product)
  const out = product.stock <= 0
  return (
    <li className="flex items-stretch bg-white">
      <div
        role="button"
        tabIndex={0}
        aria-label={`Agregar ${product.name}`}
        {...press}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && onAdd(product)}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 active:bg-slate-100"
      >
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 truncate font-semibold">
            {needsWeightEntry(product) && <Scale size={14} className="shrink-0 text-slate-400" />}
            <span className="truncate">{product.name}</span>
          </p>
          <p className="truncate text-xs text-slate-500">
            Cód. {product.code}
            {product.barcode && product.barcode !== product.code ? ` · ${product.barcode}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-bold tabular-nums">
            {formatMoney(product.price)}
            <span className="text-xs font-medium text-slate-400">{priceSuffix(qp)}</span>
          </p>
          <p className={`text-xs tabular-nums ${out ? 'font-semibold text-red-600' : 'text-slate-500'}`}>
            {out ? 'Sin stock' : `Stock ${formatStock(qp, product.stock)}`}
          </p>
        </div>
      </div>
      <button
        type="button"
        aria-label={`Agregar varias unidades de ${product.name}`}
        onClick={() => onAddMany(product)}
        className="flex w-14 shrink-0 items-center justify-center text-brand active:bg-green-50"
      >
        <ListPlus size={24} />
      </button>
    </li>
  )
})
