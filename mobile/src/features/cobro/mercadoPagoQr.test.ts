import { describe, expect, it } from 'vitest'
import { MSG_MP_NOT_CONNECTED, classifyCreateError, isFailedStatus, nameFromConfig } from './mercadoPagoQr'

describe('classifyCreateError', () => {
  it('sin señal', () => {
    expect(classifyCreateError({ status: 0, error: 'x', offline: true }).kind).toBe('offline')
  })
  it('códigos de MP no configurado / no conectado', () => {
    for (const code of ['MP_NOT_CONFIGURED', 'MERCADOPAGO_NOT_CONNECTED', 'MP_CREDENTIALS_MISSING', 'MP_DISABLED']) {
      const r = classifyCreateError({ status: 400, error: 'x', code })
      expect(r.kind).toBe('not-connected')
      expect(r.message).toBe(MSG_MP_NOT_CONNECTED)
    }
  })
  it('mensaje que dice que MP no está configurado', () => {
    expect(classifyCreateError({ status: 409, error: 'Mercado Pago no está configurado para este negocio' }).kind).toBe('not-connected')
  })
  it('404 sin código: el endpoint todavía no está desplegado', () => {
    expect(classifyCreateError({ status: 404, error: 'Error 404' }).kind).toBe('not-connected')
  })
  it('otros errores', () => {
    expect(classifyCreateError({ status: 500, error: 'El servidor tuvo un problema. Reintentá.' }).kind).toBe('other')
    expect(classifyCreateError({ status: 404, error: 'Orden no encontrada', code: 'MP_QR_ORDER_NOT_FOUND' }).kind).toBe('other')
  })
})

describe('estados del QR', () => {
  it('finales sin cobro', () => {
    expect(['canceled', 'expired', 'failed', 'refunded'].every(s => isFailedStatus(s as never))).toBe(true)
    expect(isFailedStatus('created')).toBe(false)
    expect(isFailedStatus('processed')).toBe(false)
  })
})

describe('nameFromConfig', () => {
  it('toma la primera clave con nombre', () => {
    expect(nameFromConfig([{ key: 'timezone', value: 'America/Argentina/Buenos_Aires' }, { key: 'business_name', value: ' Almacén Don Pepe ' }])).toBe('Almacén Don Pepe')
  })
  it('sin clave de nombre', () => {
    expect(nameFromConfig([{ key: 'currency', value: 'ARS' }])).toBeNull()
    expect(nameFromConfig(null)).toBeNull()
  })
})
