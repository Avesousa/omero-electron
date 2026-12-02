/** Carga de un importe de caja con el teclado numérico (fondo inicial, y los montos del cierre). */

/** Tope razonable: evita que un código de barras escaneado con el modal abierto quede como importe. */
export const MAX_CASH_AMOUNT = 99_999_999
const MAX_INPUT_LENGTH = 14

/** Texto tras pulsar `key` (dígito, `.` o `Backspace`): un solo punto y hasta 2 decimales. */
export function typeCashAmount(input: string, key: string): string {
  if (key === 'Backspace') return input.slice(0, -1)
  if (key === '.') return input.includes('.') || input.length >= MAX_INPUT_LENGTH ? input : `${input || '0'}.`
  if (!/^\d$/.test(key) || input.length >= MAX_INPUT_LENGTH) return input
  const decimals = input.split('.')[1]
  return decimals !== undefined && decimals.length >= 2 ? input : input + key
}

/** Importe escrito: undefined = no se escribió nada; null = no es válido (o es demasiado grande). */
export function parseCashAmount(input: string): number | null | undefined {
  if (input === '') return undefined
  const value = Number(input)
  return Number.isFinite(value) && value >= 0 && value <= MAX_CASH_AMOUNT ? value : null
}
