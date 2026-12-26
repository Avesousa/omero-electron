import { describe, expect, it } from 'vitest'
import { isAccountNotice } from './accountNotice'

describe('isAccountNotice', () => {
  it('reconoce los avisos de plan y de suscripción', () => {
    expect(isAccountNotice('SUBSCRIPTION_READ_ONLY')).toBe(true)
    expect(isAccountNotice('PLAN_LIMIT_CASH_REGISTERS')).toBe(true)
    expect(isAccountNotice('PLAN_FEATURE_MERCADOPAGO')).toBe(true)
    expect(isAccountNotice('PLAN_FEATURE_NUEVO')).toBe(true)
  })
  it('deja pasar los demás errores', () => {
    expect(isAccountNotice('SCOPE_FORBIDDEN')).toBe(false)
    expect(isAccountNotice(undefined)).toBe(false)
    expect(isAccountNotice('')).toBe(false)
  })
})
