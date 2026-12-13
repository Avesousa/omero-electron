import { describe, expect, it } from 'vitest'
import { parseCashAmount, typeCashAmount } from '../cashAmount'

const type = (keys: string) => keys.split('').reduce((acc, k) => typeCashAmount(acc, k), '')

describe('importe de caja con el teclado numérico', () => {
  it('un solo punto y dos decimales', () => {
    expect(type('12.3.45')).toBe('12.34')
    expect(type('.5')).toBe('0.5')
    expect(typeCashAmount('12', 'Backspace')).toBe('1')
    expect(typeCashAmount('12', 'Tab')).toBe('12')
    expect(typeCashAmount('12', '+')).toBe('12')
  })

  it('tiene un largo máximo', () => {
    expect(type('1'.repeat(30))).toHaveLength(14)
    expect(typeCashAmount('1'.repeat(14), '.')).toHaveLength(14)
  })

  it('vacío = sin monto; un código de barras escaneado no es un fondo válido', () => {
    expect(parseCashAmount('')).toBeUndefined()
    expect(parseCashAmount('0')).toBe(0)
    expect(parseCashAmount('1500.50')).toBe(1500.5)
    expect(parseCashAmount('7790001000019')).toBeNull()
    expect(parseCashAmount('x')).toBeNull()
  })
})
