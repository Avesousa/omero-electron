import { useCallback, useState } from 'react'
import { findByCode } from '../../domain/catalog'
import type { CartItem, Product } from '../../domain/types'
import {
  loadWeightPrefs, openWeightEntry, resolveWeightEntry, saveWeightPrefs, weightEntryKey, type WeightEntryState,
} from '../../domain/weightEntry'
import { failure, success } from '../../native/haptics'
import { useCart } from '../../state/cart'
import { useCatalog } from '../../state/catalog'
import { toast } from '../../ui/Toast'
import { availableStock, stockLabel } from './saleLogic'

/**
 * Carga de peso (o de unidades en un producto por unidad y peso) con las teclas del escritorio, y su confirmación:
 * agrega la pesada, las unidades o corrige el peso de una línea.
 */
export function useWeightEntry() {
  const [state, setState] = useState<WeightEntryState | null>(null)

  const open = useCallback((product: Product) => {
    // Si el teclado del celular estaba abierto (por ejemplo, en la búsqueda), se cierra para que se vea el teclado del peso.
    const el = document.activeElement
    if (el instanceof HTMLElement) el.blur()
    setState(openWeightEntry(product, loadWeightPrefs(product)))
  }, [])

  const openEdit = useCallback((line: CartItem) => {
    const product = findByCode(useCatalog.getState().products, line.code)
    if (!product) {
      failure()
      toast('Ese producto ya no está en la lista: quitalo y cargalo de nuevo', 'error')
      return
    }
    setState(openWeightEntry(product, loadWeightPrefs(product), { lineId: line.id, weightKg: line.quantity }))
  }, [])

  const close = useCallback(() => setState(null), [])

  const confirm = (s: WeightEntryState) => {
    const cart = useCart.getState()
    const product = findByCode(useCatalog.getState().products, s.product.code) ?? s.product
    const result = resolveWeightEntry(s, availableStock(product, cart.items, s.editLineId))
    if (result.kind === 'empty') {
      failure()
      toast(s.tab === 'KG' ? 'Ingresá el peso para agregar el producto' : 'Ingresá la cantidad de unidades', 'error')
      return
    }
    if (result.kind === 'warn-large') {
      setState({ ...s, largeWeightWarning: true })
      return
    }
    if (result.kind === 'no-stock') {
      failure()
      toast(`Stock insuficiente de ${product.name}. Disponible: ${stockLabel(product, result.available)}`, 'error')
      return
    }
    saveWeightPrefs(s)
    if (s.editLineId) cart.setQuantity(s.editLineId, result.quantity)
    else if (result.unit === 'KG') cart.addWeight(product, result.quantity)
    else cart.add(product, result.quantity)
    success()
    toast(s.editLineId ? `Corregiste el peso de ${product.name}` : `Agregaste ${product.name}`, 'success')
    setState(null)
  }

  const key = (k: string) => {
    if (!state) return
    const next = weightEntryKey(state, k)
    if (next === 'cancel') setState(null)
    else if (next === 'confirm') confirm(state)
    else setState(next)
  }

  return { state, open, openEdit, close, key }
}

export type WeightEntryFlow = ReturnType<typeof useWeightEntry>
