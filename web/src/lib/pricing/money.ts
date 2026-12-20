/** Redondeo half-up, también para ajustes negativos. */
export function roundCents(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value))
}
export function toCents(value: number): number {
  return roundCents((value + Math.sign(value) * Number.EPSILON) * 100)
}
export const fromCents = (value: number): number => value / 100

/** El porcentaje viene con hasta dos decimales. Para montos en centavos se opera en puntos básicos. */
export function afterDiscount(cents: number, percent: number): number {
  return roundCents(cents * (10_000 - toCents(percent)) / 10_000)
}

