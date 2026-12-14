/**
 * Número que se carga con el teclado propio (cantidad de una línea, importe de precio libre).
 * Lógica pura: tecla → texto nuevo.
 */

export interface NumberInputOptions {
  /** Decimales permitidos (0 = entero). */
  decimals: number
  /** Dígitos enteros máximos. */
  maxInteger: number
}

export function numberInputKey(input: string, key: string, { decimals, maxInteger }: NumberInputOptions): string {
  if (key === 'Backspace') return input.slice(0, -1)
  if (key === 'Escape') return ''
  if (key === '.' || key === ',') {
    if (decimals === 0 || input.includes('.')) return input
    return (input === '' ? '0' : input) + '.'
  }
  if (!/^\d+$/.test(key)) return input
  let next = input
  for (const digit of key) {
    const dot = next.indexOf('.')
    if (dot >= 0) {
      if (next.length - dot - 1 >= decimals) break
      next += digit
    } else {
      const candidate = next === '0' ? digit : next + digit
      if (candidate.length > maxInteger) break
      next = candidate
    }
  }
  return next
}

/** Valor de lo cargado (`null` si está vacío o no es mayor a 0). */
export function numberInputValue(input: string): number | null {
  const n = Number(input)
  return input !== '' && Number.isFinite(n) && n > 0 ? n : null
}
