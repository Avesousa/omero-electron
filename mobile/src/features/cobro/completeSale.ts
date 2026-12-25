import type { PaymentLine } from '../../domain/payments'
import type { CartItem } from '../../domain/types'
import { success } from '../../native/haptics'
import { outbox } from '../../outbox'
import { useCart } from '../../state/cart'
import { cashFieldsForSale } from '../../state/cashSession'
import { useSession } from '../../state/session'
import { toast } from '../../ui/Toast'
import { buildSaleOutboxItem } from './checkoutSale'

/**
 * Registra la venta: la guarda en la cola del celular (no necesita señal) y dispara el envío. Después vacía el carrito
 * y avisa. Devuelve el cambio para que la pantalla lo muestre si hace falta.
 */
export async function completeSale(args: { clientId: string; items: CartItem[]; total: number; lines: PaymentLine[] }) {
  // Solo una caja ABIERTA: una caja en cierre no recibe ventas nuevas (desarmaría el arqueo).
  const cash = cashFieldsForSale()
  const item = buildSaleOutboxItem({
    clientId: args.clientId,
    createdAt: new Date(),
    sourceUserId: useSession.getState().user?.id ?? null,
    items: args.items,
    total: args.total,
    lines: args.lines,
    cashSession: cash.cashSessionId && cash.cashTerminalKey ? { id: cash.cashSessionId, terminalKey: cash.cashTerminalKey } : null,
  })
  await outbox.enqueue(item)
  void outbox.flush()
  useCart.getState().clear()
  success()
  toast('Venta cobrada', 'success')
  return item
}
