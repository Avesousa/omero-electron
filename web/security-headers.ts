/**
 * Headers de seguridad del POS (Railway y Next local de Electron).
 *
 * El renderer solo habla con su propio origen: `/api/*` (proxy al backend), SSE de
 * MercadoPago (`EventSource` a `/api/mercadopago/events`) y polling relativo.
 * `NEXT_PUBLIC_API_URL` no se define en producción, así que esas URLs quedan same-origin.
 *
 * `'unsafe-inline'` en script/style es deliberado: el layout inyecta un script de tema y
 * Next/React usan estilos inline. Un CSP con nonce exigiría tocar el middleware de sesión.
 *
 * No se usa `upgrade-insecure-requests`: Electron sirve el POS por HTTP en localhost.
 */

export const SECURITY_HEADER_SOURCE = '/(.*)'

/** Orígenes desde los que se sirve el POS (web pública y caja local). */
export const POS_CONNECT_ORIGINS = [
  "'self'",
  'https://pos.omero.ar',
  'https://pos-beta.omero.ar',
  'http://localhost:*',
  'http://127.0.0.1:*',
  'ws://localhost:*',
  'ws://127.0.0.1:*',
] as const

export type SecurityHeader = { key: string; value: string }

export function buildContentSecurityPolicy(isDev = process.env.NODE_ENV !== 'production'): string {
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'"

  const connectSrc = isDev
    ? `connect-src ${POS_CONNECT_ORIGINS.join(' ')} ws: wss:`
    : `connect-src ${POS_CONNECT_ORIGINS.join(' ')}`

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    connectSrc,
    "media-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ].join('; ')
}

export function buildSecurityHeaders(isDev = process.env.NODE_ENV !== 'production'): SecurityHeader[] {
  return [
    { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    {
      key: 'Permissions-Policy',
      // El POS web de prod lee el código de barras por teclado, no por getUserMedia.
      // camera=(self) deja margen si más adelante el escáner usa la cámara del mismo origen.
      value: 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=()',
    },
    { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(isDev) },
  ]
}
