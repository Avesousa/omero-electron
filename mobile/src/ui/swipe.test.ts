import { describe, expect, it } from 'vitest'
import { swipeDirection } from './swipe'

describe('deslizar para pasar de paso', () => {
  it('a la izquierda es siguiente y a la derecha es anterior', () => {
    expect(swipeDirection(-120, 10, 200)).toBe('left')
    expect(swipeDirection(120, -5, 200)).toBe('right')
  })
  it('un movimiento corto o un scroll vertical no cuentan', () => {
    expect(swipeDirection(-40, 0, 100)).toBeNull()
    expect(swipeDirection(-90, 120, 200)).toBeNull()
  })
  it('un gesto muy lento no cuenta', () => {
    expect(swipeDirection(-150, 0, 1500)).toBeNull()
  })
})
