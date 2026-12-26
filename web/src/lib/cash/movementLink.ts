/**
 * Vínculo entre una venta / gasto / cobro de crédito y la caja en la que ocurre. Lo arma `useCashSession` y lo consumen
 * `useSales`, `useExpenses` y `useCreditCollection`.
 */
import type { CashMovementFields } from './types'

export interface CashLink {
  /** Campos a sumar al movimiento. `{}` con el control apagado: el cuerpo queda idéntico al de siempre. */
  getFields: () => Promise<CashMovementFields>
  /** El backend no conoce la caja que se mandó: refrescar el estado. */
  onStale?: () => void
}

/**
 * Envía el movimiento con los campos de caja. **Nunca se pierde un movimiento por la caja**: si averiguarla falla se
 * manda sin ella, y si el backend responde `CASH_SESSION_NOT_FOUND` se reintenta una vez sin ella (el backend lo asigna
 * a la caja automática del día).
 */
export async function sendWithCash<R extends { success: boolean }>(
  link: CashLink | undefined,
  send: (fields: CashMovementFields) => Promise<R>,
): Promise<R> {
  let fields: CashMovementFields = {}
  if (link) {
    try {
      fields = await link.getFields()
    } catch {
      /* sin caja */
    }
  }
  const result = await send(fields)
  if (!result.success && fields.cashSessionId && (result as { code?: string }).code === 'CASH_SESSION_NOT_FOUND') {
    link?.onStale?.()
    return send({})
  }
  return result
}
