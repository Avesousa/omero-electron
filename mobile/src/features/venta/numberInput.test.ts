import { describe, expect, it } from 'vitest'
import { numberInputKey, numberInputValue } from './numberInput'

const money = { decimals: 2, maxInteger: 9 }
const units = { decimals: 0, maxInteger: 4 }
const type = (keys: string[], opts = money) => keys.reduce((s, k) => numberInputKey(s, k, opts), '')

describe('numberInput', () => {
  it('importe con hasta 2 decimales', () => {
    expect(type(['1', '2', '.', '5', '0', '9'])).toBe('12.50')
    expect(type([',', '5'])).toBe('0.5')
    expect(type(['1', '.', '.', '2'])).toBe('1.2')
  })

  it('cero a la izquierda se reemplaza; 00 y 000 suman ceros', () => {
    expect(type(['0', '5'])).toBe('5')
    expect(type(['1', '000'])).toBe('1000')
    expect(type(['1', '.', '000'])).toBe('1.00')
  })

  it('enteros: sin decimales y con tope', () => {
    expect(type(['1', '.', '2'], units)).toBe('12')
    expect(type(['9', '9', '9', '9', '9'], units)).toBe('9999')
    expect(type(['5', '000'], units)).toBe('5000')
    expect(type(['5', '0', '000'], units)).toBe('5000')
  })

  it('⌫ y Esc', () => {
    expect(type(['1', '2', 'Backspace'])).toBe('1')
    expect(type(['1', '2', 'Escape'])).toBe('')
  })

  it('valor', () => {
    expect(numberInputValue('12.50')).toBe(12.5)
    expect(numberInputValue('')).toBeNull()
    expect(numberInputValue('0')).toBeNull()
    expect(numberInputValue('0.')).toBeNull()
  })
})
