import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isWeightLine } from '../../domain/cartLines'
import { findByCode } from '../../domain/catalog'
import { formatMoney } from '../../domain/money'
import type { CartItem } from '../../domain/types'
import { failure, success, tap } from '../../native/haptics'
import { useCart } from '../../state/cart'
import { useCatalog } from '../../state/catalog'
import { TotalDropup } from '../../ui/TotalDropup'
import { toast } from '../../ui/Toast'
import { addByCode, addFreePrice, type AddUi } from './actions'
import { scanWithCamera } from './cameraScanner'
import { useCheckout } from './checkout'
import { CartList } from './components/CartList'
import { FreePriceSheet } from './components/FreePriceSheet'
import { QuantitySheet } from './components/QuantitySheet'
import { CodeDisplay, SaleKeypad } from './components/SaleKeypad'
import { WeightSheet } from './components/WeightSheet'
import { INITIAL_KEYPAD, keypadKey, type KeypadEffect, type KeypadState } from './keypad'
import { unitStockProblem } from './saleLogic'
import { useHardwareKeys } from './useHardwareKeys'
import { useWeightEntry } from './useWeightEntry'
import { NoProductsHint } from './NoProductsHint'

const fail = (message: string) => {
  failure()
  toast(message, 'error')
}

/** Cambia la cantidad de una línea por unidad, controlando el stock (las de precio libre no tienen stock). */
function setLineQuantity(lineId: string, quantity: number): boolean {
  const { items, setQuantity } = useCart.getState()
  const line = items.find(i => i.id === lineId)
  if (!line) return false
  const product = findByCode(useCatalog.getState().products, line.code)
  const problem = product ? unitStockProblem(product, items, quantity, lineId) : null
  if (problem) {
    fail(problem)
    return false
  }
  setQuantity(lineId, quantity)
  success()
  return true
}

const removeLine = (item: CartItem) => {
  useCart.getState().remove(item.id)
  tap()
  toast(`Quitaste ${item.name}`, 'info')
}

/** Pantalla de venta: carrito arriba; visor, teclado propio y Cobrar abajo. Escáner con cámara o lector externo. */
export function SaleScreen() {
  const navigate = useNavigate()
  const { items, total } = useCheckout()
  const weight = useWeightEntry()
  const [keypad, setKeypad] = useState<KeypadState>(INITIAL_KEYPAD)
  // Un teclado físico puede mandar varias teclas antes de volver a dibujar: el estado vivo va en una ref.
  const keypadRef = useRef(keypad)
  const [freePrice, setFreePrice] = useState(false)
  const [editing, setEditing] = useState<CartItem | null>(null)
  const [scanning, setScanning] = useState(false)

  const ui: AddUi = { openWeight: weight.open, openFreePrice: () => setFreePrice(true) }
  const sheetOpen = !!weight.state || freePrice || !!editing

  const setKp = (s: KeypadState) => {
    keypadRef.current = s
    setKeypad(s)
  }

  const run = (effect: KeypadEffect) => {
    const cart = useCart.getState()
    switch (effect.type) {
      case 'add':
        return void addByCode(effect.code, ui)
      case 'free-price':
        return setFreePrice(true)
      case 'set-quantity': {
        const name = cart.items.find(i => i.id === effect.lineId)?.name
        if (setLineQuantity(effect.lineId, effect.quantity)) toast(`${name}: ${effect.quantity} u`, 'success')
        return
      }
      case 'edit-weight': {
        const line = cart.items.find(i => i.id === effect.lineId)
        return line && weight.openEdit(line)
      }
      case 'delete-last': {
        const last = cart.items.at(-1)
        return last && removeLine(last)
      }
      case 'checkout':
        if (!cart.items.length) return fail('No hay productos en el carrito')
        return navigate('/cobrar')
      case 'open-products':
        return navigate('/productos')
      case 'error':
        return fail(effect.message)
      case 'info':
        return toast(effect.message, 'info')
    }
  }

  const press = (key: string) => {
    const last = useCart.getState().items.at(-1)
    const lastLine = last ? { id: last.id, name: last.name, quantity: last.quantity, isWeight: isWeightLine(last) } : null
    const { state, effect } = keypadKey(keypadRef.current, key, lastLine)
    setKp(state)
    if (effect) run(effect)
  }

  const onScanned = (code: string) => {
    setKp(INITIAL_KEYPAD)
    void addByCode(code, ui)
  }

  const scanCamera = async () => {
    setScanning(true)
    const r = await scanWithCamera(() => toast('Instalando el escáner, esperá un momento…', 'info'))
    setScanning(false)
    if (r.kind === 'code') onScanned(r.code)
    else if (r.kind === 'unavailable') fail(r.message)
  }

  useHardwareKeys({ onScan: onScanned, onKey: press }, !sheetOpen)

  // Lo que se muestra abajo: las líneas por peso cuentan como un producto.
  const units = items.reduce((n, i) => n + (i.saleUnit === 'KG' ? 1 : i.quantity), 0)

  const openLine = (item: CartItem) => {
    const raw = useCart.getState().items.find(i => i.id === item.id)
    if (!raw) return
    if (isWeightLine(raw)) weight.openEdit(raw)
    else setEditing(raw)
  }

  const noProducts = useCatalog(s => s.products.length === 0 && s.loadedAt !== null && !s.refreshing)
  return (
    <div className="flex h-full flex-col bg-muted">
      <section className="min-h-0 flex-1 overflow-y-auto" aria-label="Carrito">
        {noProducts && items.length === 0 && <NoProductsHint compact />}
        <CartList items={items} onTap={openLine} onRemove={removeLine} />
      </section>

      <section className="space-y-2 rounded-t-3xl bg-surface p-3 shadow-[0_-4px_20px_rgba(15,23,42,0.08)]">
        <CodeDisplay state={keypad} scanning={scanning} onScan={() => void scanCamera()} />
        <SaleKeypad onKey={press} />
        {/* Solo el total: el detalle ya está arriba, en el carrito. */}
        <TotalDropup
          embedded
          expandable={false}
          total={formatMoney(total)}
          count={units === 0 ? 'Sin productos' : `${units} ${units === 1 ? 'producto' : 'productos'}`}
          cta="Cobrar"
          ctaDisabled={!items.length}
          onCta={() => navigate('/cobrar')}
        />
      </section>

      <WeightSheet flow={weight} />
      {freePrice && (
        <FreePriceSheet
          onClose={() => setFreePrice(false)}
          onConfirm={amount => {
            addFreePrice(amount)
            setFreePrice(false)
          }}
        />
      )}
      {editing && (
        <QuantitySheet
          title={editing.name}
          subtitle={`${formatMoney(editing.originalPrice || editing.price)} c/u`}
          unitPrice={editing.originalPrice || editing.price}
          initial={editing.quantity}
          confirmLabel={q => `Dejar ${q} ${q === 1 ? 'unidad' : 'unidades'}`}
          onConfirm={q => setLineQuantity(editing.id, q)}
          onRemove={() => removeLine(editing)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
