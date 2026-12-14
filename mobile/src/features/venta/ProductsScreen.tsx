import { RefreshCw, Search, ShoppingCart, X } from 'lucide-react'
import { useCallback, useDeferredValue, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { needsWeightEntry, unitPriceOfProduct } from '../../domain/cartLines'
import { searchProducts } from '../../domain/catalog'
import { formatMoney } from '../../domain/money'
import type { Product } from '../../domain/types'
import { tap } from '../../native/haptics'
import { refreshCatalog, useCatalog } from '../../state/catalog'
import { toast } from '../../ui/Toast'
import { addProduct, addUnits } from './actions'
import { useCheckout } from './checkout'
import { ProductRow } from './components/ProductRow'
import { QuantitySheet } from './components/QuantitySheet'
import { WeightSheet } from './components/WeightSheet'
import { useWeightEntry } from './useWeightEntry'

/** Cuántos resultados se dibujan (con 5.000 productos la lista sigue fluida). */
const LIMIT = 60

/** Lista de productos con búsqueda: tocar agrega 1, mantener apretado agrega varios. */
export function ProductsScreen() {
  const navigate = useNavigate()
  const { products, refreshing, error } = useCatalog()
  const { items, total } = useCheckout()
  const weight = useWeightEntry()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<Product | null>(null)
  const deferred = useDeferredValue(query)
  const results = useMemo(() => searchProducts(products, deferred, LIMIT), [products, deferred])

  const openWeight = weight.open
  const onAdd = useCallback((p: Product) => addProduct(p, 1, { openWeight, openFreePrice: () => {} }), [openWeight])
  const onAddMany = useCallback((p: Product) => (needsWeightEntry(p) ? openWeight(p) : setAdding(p)), [openWeight])

  const refresh = async () => {
    tap()
    const ok = await refreshCatalog()
    toast(ok ? 'Productos actualizados' : 'No se pudieron actualizar los productos', ok ? 'success' : 'error')
  }

  return (
    <div className="flex h-full flex-col bg-slate-100">
      <header className="flex items-center gap-2 bg-white p-3 shadow-sm">
        <label className="flex min-h-12 flex-1 items-center gap-2 rounded-2xl bg-slate-100 px-3 focus-within:ring-2 focus-within:ring-brand/30">
          <Search size={20} className="shrink-0 text-slate-400" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            placeholder="Buscá por nombre o código"
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base outline-none"
          />
          {query && (
            <button type="button" aria-label="Borrar búsqueda" onClick={() => setQuery('')} className="text-slate-400">
              <X size={20} />
            </button>
          )}
        </label>
        <button
          type="button"
          aria-label="Actualizar productos"
          disabled={refreshing}
          onClick={() => void refresh()}
          className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-600 active:bg-slate-200 disabled:opacity-60"
        >
          <RefreshCw size={22} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {products.length === 0 ? (
          <Empty
            title={refreshing ? 'Cargando productos…' : 'Todavía no hay productos'}
            text={error ?? 'Tocá actualizar para traerlos del servidor.'}
          />
        ) : results.length === 0 ? (
          <Empty title="Sin resultados" text={`No hay productos con “${deferred}”.`} />
        ) : (
          <>
            <p className="px-4 py-2 text-xs text-slate-500">
              {results.length === LIMIT ? `Primeros ${LIMIT} de ${products.length}. Escribí para afinar.` : `${results.length} productos`}
              {' · '}Mantené apretado para agregar varios
            </p>
            <ul className="divide-y divide-slate-100">
              {results.map(p => (
                <ProductRow key={p.id} product={p} onAdd={onAdd} onAddMany={onAddMany} />
              ))}
            </ul>
          </>
        )}
      </div>

      {items.length > 0 && (
        <button
          type="button"
          onClick={() => {
            tap()
            navigate('/vender')
          }}
          className="m-3 flex min-h-14 items-center gap-3 rounded-2xl bg-ink px-4 text-white shadow-lg active:scale-[0.98]"
        >
          <ShoppingCart size={22} />
          <span className="flex-1 text-left font-semibold">
            {items.length} {items.length === 1 ? 'línea' : 'líneas'} en la venta
          </span>
          <span className="text-lg font-bold tabular-nums">{formatMoney(total)}</span>
        </button>
      )}

      <WeightSheet flow={weight} />
      {adding && (
        <QuantitySheet
          title={adding.name}
          subtitle={`${formatMoney(unitPriceOfProduct(adding))} c/u`}
          unitPrice={unitPriceOfProduct(adding)}
          initial={1}
          confirmLabel={q => `Agregar ${q}`}
          onConfirm={q => addUnits(adding, q)}
          onClose={() => setAdding(null)}
        />
      )}
    </div>
  )
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center">
      <p className="text-lg font-semibold text-slate-600">{title}</p>
      <p className="text-sm text-slate-500">{text}</p>
    </div>
  )
}
