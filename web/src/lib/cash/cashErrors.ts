import { friendlyError } from '@/lib/apiErrors'
import { isConnectionError } from '@/lib/creditErrors'

/** Códigos estables de caja (contrato §7) → texto en español. Nunca se muestra el texto crudo del servidor. */
export const CASH_CODE_MESSAGES: Record<string, string> = {
  CASH_CONTROL_DISABLED: 'El control de caja está desactivado para este negocio.',
  CASH_SESSION_NOT_FOUND: 'No encontramos esa caja. Esperá unos segundos y probá de nuevo.',
  CASH_SESSION_CONFLICT: 'Esa caja pertenece a otro equipo o a otro usuario.',
  CASH_SESSION_NOT_CLOSING: 'La caja no está en cierre. Esperá unos segundos y probá de nuevo.',
  CASH_CLOSING_PENDING: 'Primero terminá el cierre de la caja pendiente.',
  CASH_REMAINING_NEGATIVE: 'El restante no puede quedar negativo: revisá los gastos, las compras y los retiros.',
  CASH_REVIEW_NOT_PENDING: 'Ese cierre ya no está pendiente de revisión.',
  CASH_REVIEW_NOTE_REQUIRED: 'Escribí una observación.',
  CASH_CORRECTION_REASON_REQUIRED: 'Escribí el motivo de la corrección.',
  CASH_ALLOCATION_EXCEEDS: 'El monto supera el saldo disponible de la caja.',
  CASH_SOURCE_REQUIRED: 'Indicá de qué caja salió el dinero.',
  FUND_INVALID: 'Uno de los fondos no es válido. Revisá los retiros.',
  FUNDS_DISABLED: 'Los fondos están desactivados: todo el retiro va a un solo lugar. Volvé a cargar el cierre.',
  FUND_INACTIVE: 'Uno de los fondos está desactivado. Revisá los retiros.',
  FUND_NOT_AT_CLOSING: 'Uno de los fondos ya no se aparta en el cierre. Revisá los retiros.',
  FUND_MP_NOT_ENABLED: 'Uno de los fondos no reserva en Mercado Pago. Revisá los retiros.',
  CASH_TERMINAL_NOT_RENAMABLE: 'Ese equipo no se puede renombrar.',
}

export const CASH_OFFLINE_MESSAGE = 'Sin conexión con el servidor. Probá de nuevo cuando vuelva la conexión.'

/** Texto en español para un error de caja: por `code`; si no, conexión o `friendlyError`. */
export function cashError(r: { error?: string; code?: string }, fallback: string): string {
  if (r.code && Object.hasOwn(CASH_CODE_MESSAGES, r.code)) return CASH_CODE_MESSAGES[r.code]
  if (isConnectionError(r.error)) return CASH_OFFLINE_MESSAGE
  return friendlyError(r.error, fallback)
}
