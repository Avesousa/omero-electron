import { RefreshCw, Search, ShoppingCart, WifiOff, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { needsWeightEntry, unitPriceOfProduct } from '../../domain/cartLines'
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
import { NoProductsHint } from './NoProductsHint'
import { PAGE_SIZE } from './productPages'
import { useProductPages } from './useProductPages'
import { useWeightEntry } from './useWeightEntry'

/**
 * Lista de productos con búsqueda, de a 60: la página siguiente se pide al llegar abajo. Tocar agrega 1 y mantener
 * apretado pide la cantidad; en los pesables, tocar abre directo la carga del peso.
 */
export function ProductsScreen() {
  const navigate = useNavigate()
  const { refreshing } = useCatalog()
  const { items, total } = useCheckout()
  const weight = useWeightEntry()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<Product | null>(null)
  const list = useProductPages(query)
  const sentinel = useRef<HTMLDivElement>(null)
  const { loadMore } = list
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    // Se pide la página siguiente un poco antes de llegar al final, así no se ve el corte.
    const io = new IntersectionObserver(entries => entries.some(e => e.isIntersecting) && loadMore(), { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [loadMore, list.items.length])

  const openWeight = weight.open
  const onAdd = useCallback((p: Product) => addProduct(p, 1, { openWeight, openFreePrice: () => {} }), [openWeight])
  const onAddMany = useCallback((p: Product) => (needsWeightEntry(p) ? openWeight(p) : setAdding(p)), [openWeight])

  const refresh = async () => {
    tap()
    const ok = await refreshCatalog()
    list.reload()
    toast(ok ? 'Productos actualizados' : 'No se pudieron actualizar los productos', ok ? 'success' : 'error')
  }

  return (
    <div className="flex h-full flex-col bg-muted">
      <header className="flex items-center gap-2 bg-surface p-3 shadow-sm">
        <label className="flex min-h-12 flex-1 items-center gap-2 rounded-2xl bg-muted px-3 focus-within:ring-2 focus-within:ring-brand/30">
          <Search size={20} className="shrink-0 text-ink-4" />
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
            <button type="button" aria-label="Borrar búsqueda" onClick={() => setQuery('')} className="text-ink-4">
              <X size={20} />
            </button>
          )}
        </label>
        <button
          type="button"
          aria-label="Actualizar productos"
          disabled={refreshing}
          onClick={() => void refresh()}
          className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-muted text-ink-2 active:bg-muted-strong disabled:opacity-60"
        >
          <RefreshCw size={22} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.items.length === 0 ? (
          list.loading ? (
            <Empty title="Cargando productos…" text="" />
          ) : query ? (
            <Empty title="Sin resultados" text={`No hay productos con “${query.trim()}”.`} />
          ) : (
            list.error ? (
              <Empty title="No se pudieron traer los productos" text={list.error} />
            ) : (
              <div className="flex h-full items-center p-4">
                <NoProductsHint />
              </div>
            )
          )
        ) : (
          <>
            <p className="flex items-center gap-1.5 px-4 py-2 text-xs text-ink-3">
              {list.source === 'local' && <WifiOff size={12} className="shrink-0 text-warn" />}
              <span>
                {list.source === 'local' ? 'Sin conexión, con los guardados en el celular' : countLabel(list.items.length, list.total)}
                {' · '}Mantené apretado para agregar varios
              </span>
            </p>
            <ul className="divide-y divide-line-soft">
              {list.items.map(p => (
                <ProductRow key={p.id} product={p} onAdd={onAdd} onAddMany={onAddMany} />
              ))}
            </ul>
            <div ref={sentinel} className="flex min-h-16 items-center justify-center px-4 py-4 text-sm text-ink-3">
              {list.loading ? (
                'Cargando más…'
              ) : list.error ? (
                <button type="button" onClick={loadMore} className="font-semibold text-brand">
                  {list.error}. Tocá para reintentar
                </button>
              ) : !list.hasMore && list.items.length > PAGE_SIZE ? (
                'Eso es todo'
              ) : null}
            </div>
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
          className="m-3 flex min-h-14 items-center gap-3 rounded-2xl bg-inverse px-4 text-on-inverse shadow-lg active:scale-[0.98]"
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

function countLabel(shown: number, total: number | null): string {
  if (total === null || total <= shown) return `${shown} ${shown === 1 ? 'producto' : 'productos'}`
  return `${shown} de ${total} productos`
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center">
      <p className="text-lg font-semibold text-ink-2">{title}</p>
      <p className="text-sm text-ink-3">{text}</p>
    </div>
  )
}
