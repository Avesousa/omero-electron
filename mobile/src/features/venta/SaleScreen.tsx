import { cartTotal, useCart } from '../../state/cart'
import { formatMoney } from '../../domain/money'

/** Pantalla de venta (frente "Venta": escáner, teclado propio y carrito). */
export function SaleScreen() {
  const items = useCart(s => s.items)
  return (
    <div className="p-4">
      <h1 className="text-xl font-bold">Venta</h1>
      <p className="mt-2 text-slate-600">{items.length} productos · {formatMoney(cartTotal(items))}</p>
    </div>
  )
}
