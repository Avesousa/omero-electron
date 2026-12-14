import { needsWeightEntry } from '../../domain/cartLines'
import { findByCode } from '../../domain/catalog'
import type { Product } from '../../domain/types'
import { failure, success } from '../../native/haptics'
import { useCart } from '../../state/cart'
import { fetchProductByCode, refreshCatalog, useCatalog } from '../../state/catalog'
import { toast } from '../../ui/Toast'
import { freePriceProduct, resolveCode, unitStockProblem } from './saleLogic'
import { useScaleConfig } from './scaleConfig'

/** Lo que la pantalla tiene que abrir cuando el producto no entra directo al carrito. */
export interface AddUi {
  openWeight(product: Product): void
  openFreePrice(): void
}

const fail = (message: string) => {
  failure()
  toast(message, 'error')
}

/** Suma unidades de un producto por unidad, controlando el stock. */
export function addUnits(product: Product, quantity = 1): boolean {
  const problem = unitStockProblem(product, useCart.getState().items, quantity)
  if (problem) {
    fail(problem)
    return false
  }
  useCart.getState().add(product, quantity)
  success()
  toast(quantity === 1 ? `Agregaste ${product.name}` : `Agregaste ${quantity} × ${product.name}`, 'success')
  return true
}

/** Agrega desde la lista de productos: los que llevan peso piden los kg. */
export function addProduct(product: Product, quantity: number, ui: AddUi): void {
  if (needsWeightEntry(product)) ui.openWeight(product)
  else addUnits(product, quantity)
}

export function addFreePrice(amount: number): void {
  useCart.getState().add(freePriceProduct(amount), 1)
  success()
  toast('Agregaste un producto de precio libre', 'success')
}

/**
 * Código escaneado o tipeado → carrito. Mismo recorrido que el escritorio: precio libre, catálogo, etiqueta de
 * balanza; si figura sin stock se refresca el catálogo una vez por si ya entró mercadería.
 */
export async function addByCode(code: string, ui: AddUi, retried = false): Promise<void> {
  const products = useCatalog.getState().products
  const r = resolveCode(code, products, useScaleConfig.getState().config, useCart.getState().items)
  switch (r.kind) {
    case 'free-price':
      return ui.openFreePrice()
    case 'product':
      addUnits(r.product, 1)
      return
    case 'weight':
      success()
      return ui.openWeight(r.product)
    case 'scale-line':
      useCart.getState().addWeight(r.product, r.weightKg, r.labelTotal)
      success()
      toast(`Agregaste ${r.product.name}`, 'success')
      return
    case 'no-stock':
      if (!retried && (await refreshCatalog()) && findByCode(useCatalog.getState().products, code)) {
        return addByCode(code, ui, true)
      }
      return fail(`${r.product.name} no tiene stock`)
    case 'not-found':
      // Puede ser un producto cargado recién en la web: se busca una vez en el servidor antes de avisar.
      if (!retried && (await fetchProductByCode(r.code))) return addByCode(code, ui, true)
      return fail(products.length ? `No encontramos el código ${r.code}` : 'Todavía no hay productos cargados. Actualizalos desde el menú.')
    case 'error':
      return fail(r.message)
  }
}
