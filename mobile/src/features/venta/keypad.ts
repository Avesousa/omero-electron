/**
 * Teclado de la venta: estado y teclas, con el mismo significado que el teclado del POS de escritorio.
 *
 *   0-9 00 000  escribir el código            +      agregar el código
 *   Enter       agregar (código de 4+ dígitos); sin código, cobrar
 *   ×  (*)      cantidad del último producto (en una pesada, corregir el peso)
 *   −  (-)      quitar el último producto     /      lista de productos
 *   ⌫           borrar un carácter            Esc    limpiar / volver al código
 *   000         producto de precio libre (pide el importe)
 *
 * Lógica pura: la pantalla aplica el efecto que devuelve cada tecla.
 */

export type KeypadMode = 'code' | 'quantity'

export interface KeypadState {
  mode: KeypadMode
  input: string
  /** Modo cantidad: la línea a la que se le carga la cantidad. */
  target?: { lineId: string; name: string; quantity: number }
}

/** Lo que la tecla necesita saber del carrito: la última línea. */
export interface LastLine {
  id: string
  name: string
  quantity: number
  isWeight: boolean
}

export type KeypadEffect =
  | { type: 'add'; code: string }
  | { type: 'free-price' }
  | { type: 'set-quantity'; lineId: string; quantity: number }
  | { type: 'edit-weight'; lineId: string }
  | { type: 'delete-last' }
  | { type: 'checkout' }
  | { type: 'open-products' }
  | { type: 'error'; message: string }
  | { type: 'info'; message: string }

export interface KeypadResult {
  state: KeypadState
  effect?: KeypadEffect
}

export const FREE_PRICE_CODE = '000'
/** Enter agrega solo códigos de esta longitud o más (los cortos van con +), como en el escritorio. */
export const ENTER_MIN_LENGTH = 4
const MAX_CODE_LENGTH = 32
const MAX_QUANTITY_LENGTH = 4

export const INITIAL_KEYPAD: KeypadState = { mode: 'code', input: '' }

const DIGITS = /^\d+$/

export function keypadKey(state: KeypadState, key: string, lastLine: LastLine | null): KeypadResult {
  return state.mode === 'quantity' ? quantityKey(state, key) : codeKey(state, key, lastLine)
}

function codeKey(state: KeypadState, key: string, lastLine: LastLine | null): KeypadResult {
  const { input } = state
  if (DIGITS.test(key) && key.length <= 3) {
    const next = (input + key).slice(0, MAX_CODE_LENGTH)
    if (next === FREE_PRICE_CODE) return { state: INITIAL_KEYPAD, effect: { type: 'free-price' } }
    return { state: { ...state, input: next } }
  }
  switch (key) {
    case 'Backspace':
      return { state: { ...state, input: input.slice(0, -1) } }
    case 'Escape':
      return { state: INITIAL_KEYPAD }
    case '+':
      if (!input) return { state, effect: { type: 'info', message: 'Escribí o escaneá un código' } }
      return { state: INITIAL_KEYPAD, effect: { type: 'add', code: input } }
    case 'Enter':
      if (!input) return { state, effect: { type: 'checkout' } }
      if (input.length >= ENTER_MIN_LENGTH) return { state: INITIAL_KEYPAD, effect: { type: 'add', code: input } }
      return { state, effect: { type: 'info', message: 'Los códigos cortos se agregan con +' } }
    case '*':
      if (!lastLine) return { state, effect: { type: 'error', message: 'No hay productos en el carrito' } }
      if (lastLine.isWeight) return { state: INITIAL_KEYPAD, effect: { type: 'edit-weight', lineId: lastLine.id } }
      return {
        state: { mode: 'quantity', input: '', target: { lineId: lastLine.id, name: lastLine.name, quantity: lastLine.quantity } },
      }
    case '-':
      if (!lastLine) return { state, effect: { type: 'error', message: 'No hay productos en el carrito' } }
      return { state: INITIAL_KEYPAD, effect: { type: 'delete-last' } }
    case '/':
      return { state, effect: { type: 'open-products' } }
    default:
      // Letras (códigos alfanuméricos tipeados en un teclado físico).
      if (/^[A-Za-z]$/.test(key)) return { state: { ...state, input: (input + key.toUpperCase()).slice(0, MAX_CODE_LENGTH) } }
      return { state }
  }
}

function quantityKey(state: KeypadState, key: string): KeypadResult {
  const { input, target } = state
  if (!target) return { state: INITIAL_KEYPAD }
  if (DIGITS.test(key) && key.length <= 3) {
    const next = input + key
    return { state: next.length > MAX_QUANTITY_LENGTH ? state : { ...state, input: next } }
  }
  switch (key) {
    case 'Backspace':
      return { state: input ? { ...state, input: input.slice(0, -1) } : INITIAL_KEYPAD }
    case 'Escape':
    case '*':
      return { state: INITIAL_KEYPAD, effect: { type: 'info', message: 'Volviste al código' } }
    case '+':
    case 'Enter':
      return { state: INITIAL_KEYPAD, effect: { type: 'set-quantity', lineId: target.lineId, quantity: multipliedQuantity(target.quantity, input) } }
    default:
      return { state }
  }
}

/**
 * Cantidad nueva con × (regla del escritorio): la última unidad agregada se reemplaza por lo tipeado.
 * Línea con 1 → queda lo tipeado; línea con 5 y se tipea 3 → 4 + 3 = 7. Sin número (o 0) cuenta como 1.
 */
export function multipliedQuantity(current: number, typed: string): number {
  const n = parseInt(typed, 10) || 1
  return Math.max(0, current - 1) + n
}

/**
 * Tecla física (teclado o lector) → tecla lógica del POS, como `useKeyboard.electron` del escritorio.
 * `null` si la tecla no le interesa a la caja.
 */
export function mapPhysicalKey(code: string, key: string): string | null {
  const byCode: Record<string, string> = {
    NumpadAdd: '+', NumpadSubtract: '-', NumpadMultiply: '*', NumpadDivide: '/', NumpadEnter: 'Enter', NumpadDecimal: '.',
  }
  if (byCode[code]) return byCode[code]
  if (/^Numpad\d$/.test(code)) return code.slice(-1)
  if (key === 'Enter' || key === 'Backspace' || key === 'Escape') return key
  if (key.length === 1 && /[0-9A-Za-z+\-*/.,]/.test(key)) return key
  return null
}
