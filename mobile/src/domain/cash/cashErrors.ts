/** Códigos estables de caja (contrato §7) → texto en español. Nunca se muestra el texto crudo del servidor. */
export const CASH_CODE_MESSAGES: Record<string, string> = {
  CASH_CONTROL_DISABLED: 'El control de caja está desactivado para este negocio.',
  CASH_SESSION_NOT_FOUND: 'No encontramos esa caja. Esperá unos segundos y probá de nuevo.',
  CASH_SESSION_CONFLICT: 'Esa caja pertenece a otro equipo o a otro usuario.',
  CASH_SESSION_NOT_CLOSING: 'La caja no está en cierre. Esperá unos segundos y probá de nuevo.',
  CASH_CLOSING_PENDING: 'Primero terminá el cierre de la caja pendiente.',
  CASH_REMAINING_NEGATIVE: 'El restante no puede quedar negativo: revisá los gastos, las compras y los retiros.',
  CASH_SET_ASIDE_RULE_INVALID: 'Uno de los apartados no es válido. Revisá los retiros.',
  PAYMENT_METHOD_NOT_FOUND: 'Uno de los medios de pago ya no existe. Revisá los gastos.',
}

/** Texto en español para un error de caja: por `code`; si no, el del servidor o `fallback`. */
export function cashError(r: { error?: string; code?: string; status?: number }, fallback: string): string {
  if (r.code && Object.hasOwn(CASH_CODE_MESSAGES, r.code)) return CASH_CODE_MESSAGES[r.code]
  if (r.status === 403) return 'No tenés permiso para esta operación de caja.'
  return r.error || fallback
}
