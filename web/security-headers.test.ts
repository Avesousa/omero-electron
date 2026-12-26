// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  POS_CONNECT_ORIGINS,
  SECURITY_HEADER_SOURCE,
  buildContentSecurityPolicy,
  buildSecurityHeaders,
} from './security-headers'

function headerMap(isDev: boolean): Record<string, string> {
  return Object.fromEntries(buildSecurityHeaders(isDev).map(({ key, value }) => [key, value]))
}

describe('security headers', () => {
  it('cubre todas las rutas', () => {
    expect(SECURITY_HEADER_SOURCE).toBe('/(.*)')
  })

  it('incluye los headers defensivos pedidos para prod', () => {
    const headers = headerMap(false)
    expect(headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains')
    expect(headers['X-Frame-Options']).toBe('DENY')
    expect(headers['X-Content-Type-Options']).toBe('nosniff')
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['Permissions-Policy']).toContain('camera=(self)')
    expect(headers['Content-Security-Policy']).toBe(buildContentSecurityPolicy(false))
  })

  it('el CSP de producción permite el POS same-origin, SSE y la caja local', () => {
    const csp = buildContentSecurityPolicy(false)
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("connect-src")
    for (const origin of POS_CONNECT_ORIGINS) {
      expect(csp).toContain(origin)
    }
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).not.toContain('upgrade-insecure-requests')
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toContain('mercadopago.com')
    expect(csp).not.toContain('mercadolibre.com')
  })

  it('el CSP de desarrollo admite eval y websockets de HMR', () => {
    const csp = buildContentSecurityPolicy(true)
    expect(csp).toContain("'unsafe-eval'")
    expect(csp).toContain('ws:')
    expect(csp).toContain('wss:')
  })
})
