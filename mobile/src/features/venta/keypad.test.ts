import { describe, expect, it } from 'vitest'
import { INITIAL_KEYPAD, keypadKey, mapPhysicalKey, multipliedQuantity, type KeypadState, type LastLine } from './keypad'

const last: LastLine = { id: 'L1', name: 'Coca', quantity: 1, isWeight: false }

/** Aplica varias teclas y devuelve el último estado y efecto. */
function press(keys: string[], lastLine: LastLine | null = last, start: KeypadState = INITIAL_KEYPAD) {
  let state = start
  let effect
  for (const k of keys) ({ state, effect } = keypadKey(state, k, lastLine))
  return { state, effect }
}

describe('keypad: modo código', () => {
  it('los dígitos forman el código; ⌫ borra', () => {
    expect(press(['1', '2', '3']).state.input).toBe('123')
    expect(press(['1', '00', 'Backspace']).state.input).toBe('10')
  })

  it('+ agrega cualquier código y limpia', () => {
    expect(press(['1', '2', '+'])).toEqual({ state: INITIAL_KEYPAD, effect: { type: 'add', code: '12' } })
  })

  it('Enter agrega desde 4 dígitos; con menos avisa; vacío cobra', () => {
    expect(press(['1', '2', '3', '4', 'Enter']).effect).toEqual({ type: 'add', code: '1234' })
    const short = press(['1', '2', 'Enter'])
    expect(short.effect?.type).toBe('info')
    expect(short.state.input).toBe('12')
    expect(press(['Enter']).effect).toEqual({ type: 'checkout' })
  })

  it('000 abre el precio libre (con la tecla 000 o tecleando)', () => {
    expect(press(['000']).effect).toEqual({ type: 'free-price' })
    expect(press(['00', '0']).effect).toEqual({ type: 'free-price' })
    expect(press(['0', '0', '0']).state).toEqual(INITIAL_KEYPAD)
  })

  it('- quita el último; / abre productos; Esc limpia', () => {
    expect(press(['-']).effect).toEqual({ type: 'delete-last' })
    expect(press(['-'], null).effect?.type).toBe('error')
    expect(press(['/']).effect).toEqual({ type: 'open-products' })
    expect(press(['5', 'Escape']).state).toEqual(INITIAL_KEYPAD)
  })

  it('letras de un teclado físico se suman en mayúscula; otras teclas se ignoran', () => {
    expect(press(['a', 'b', '1']).state.input).toBe('AB1')
    expect(press(['1', 'Tab', '%']).state.input).toBe('1')
  })
})

describe('keypad: × cantidad del último', () => {
  it('sin carrito avisa', () => {
    expect(press(['*'], null).effect).toEqual({ type: 'error', message: 'No hay productos en el carrito' })
  })

  it('en una pesada pide corregir el peso', () => {
    expect(press(['*'], { ...last, isWeight: true }).effect).toEqual({ type: 'edit-weight', lineId: 'L1' })
  })

  it('entra en modo cantidad y + confirma', () => {
    const q = press(['*'])
    expect(q.state.mode).toBe('quantity')
    expect(q.state.target).toEqual({ lineId: 'L1', name: 'Coca', quantity: 1 })
    expect(press(['5', '+'], last, q.state).effect).toEqual({ type: 'set-quantity', lineId: 'L1', quantity: 5 })
    expect(press(['1', '2', 'Enter'], last, q.state).state).toEqual(INITIAL_KEYPAD)
  })

  it('sobre una línea con 5 unidades, ×3 deja 4 + 3', () => {
    const q = press(['*'], { ...last, quantity: 5 })
    expect(press(['3', 'Enter'], last, q.state).effect).toEqual({ type: 'set-quantity', lineId: 'L1', quantity: 7 })
  })

  it('Esc, × otra vez o ⌫ sin número vuelven al código', () => {
    const q = press(['*']).state
    expect(press(['Escape'], last, q).state).toEqual(INITIAL_KEYPAD)
    expect(press(['*'], last, q).state).toEqual(INITIAL_KEYPAD)
    expect(press(['Backspace'], last, q).state).toEqual(INITIAL_KEYPAD)
    expect(press(['4', 'Backspace'], last, q).state.mode).toBe('quantity')
  })

  it('cantidad hasta 4 dígitos', () => {
    const q = press(['*']).state
    expect(press(['1', '2', '3', '4', '5'], last, q).state.input).toBe('1234')
  })
})

describe('multipliedQuantity', () => {
  it.each([
    [1, '5', 5], [5, '3', 7], [1, '', 1], [3, '0', 3], [0, '2', 2],
  ])('línea %i, tipeado "%s" → %i', (current, typed, expected) => {
    expect(multipliedQuantity(current, typed)).toBe(expected)
  })
})

describe('mapPhysicalKey', () => {
  it.each([
    ['Numpad7', 'Home', '7'],
    ['NumpadAdd', '+', '+'],
    ['NumpadMultiply', '*', '*'],
    ['NumpadEnter', 'Enter', 'Enter'],
    ['Digit8', '*', '*'],
    ['Digit3', '3', '3'],
    ['Slash', '/', '/'],
    ['Backspace', 'Backspace', 'Backspace'],
    ['KeyA', 'a', 'a'],
    ['ShiftLeft', 'Shift', null],
    ['Tab', 'Tab', null],
  ])('%s / %s → %s', (code, key, expected) => {
    expect(mapPhysicalKey(code, key)).toBe(expected)
  })
})
