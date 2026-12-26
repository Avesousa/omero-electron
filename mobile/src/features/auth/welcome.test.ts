import { describe, expect, it } from 'vitest'
import { welcomeTitle } from './welcome'

describe('saludo del login', () => {
  it('usa el primer nombre de la última persona que entró', () => {
    expect(welcomeTitle('Avelino Sousa')).toBe('¡Bienvenido, Avelino!')
  })
  it('sin nombre guardado, saludo general', () => {
    expect(welcomeTitle(null)).toBe('Bienvenido de vuelta')
    expect(welcomeTitle('   ')).toBe('Bienvenido de vuelta')
  })
})
