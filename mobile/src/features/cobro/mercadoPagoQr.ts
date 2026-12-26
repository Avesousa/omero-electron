import { api } from '../../api/client'
import type { ApiResult } from '../../api/types'

/**
 * Cobro con QR dinámico de Mercado Pago. Contrato del omero-backend:
 *  - POST /api/mercadopago/qr-orders {amount, clientRef} → {id, qrData, amount, status:'created', expiresAt}
 *  - GET  /api/mercadopago/qr-orders/{id}               → {id, status, amount, paymentId?}
 *  - POST /api/mercadopago/qr-orders/{id}/cancel        → {id, status}
 * `clientRef` = clientId de la venta: reintentar el mismo cobro no genera un segundo cargo.
 */

export type QrOrderStatus = 'created' | 'processed' | 'canceled' | 'expired' | 'refunded' | 'failed'

export interface QrOrder {
  id: string
  qrData: string
  amount: number
  status: QrOrderStatus
  expiresAt: string
}

export interface QrOrderState {
  id: string
  status: QrOrderStatus
  amount?: number
  paymentId?: string | null
}

export const MSG_MP_NOT_CONNECTED = 'Mercado Pago no está conectado en este negocio. Conectalo desde el panel de Omero.'
export const MSG_MP_OFFLINE = 'Sin conexión: el QR de Mercado Pago necesita internet. Elegí otro medio o probá de nuevo.'
export const MSG_MP_GENERIC = 'No se pudo generar el QR de Mercado Pago. Probá de nuevo o elegí otro medio.'

/** Estados finales en los que el cobro NO se hizo (se puede reintentar o elegir otro medio). */
export const isFailedStatus = (s: QrOrderStatus): boolean => s === 'canceled' || s === 'expired' || s === 'failed' || s === 'refunded'

export function statusMessage(s: QrOrderStatus): string {
  switch (s) {
    case 'canceled':
      return 'El cobro se canceló.'
    case 'expired':
      return 'El QR venció sin que se pagara.'
    case 'refunded':
      return 'El pago se devolvió.'
    case 'failed':
      return 'El pago no se pudo completar.'
    default:
      return ''
  }
}

export type QrCreateError = { kind: 'not-connected' | 'offline' | 'other'; message: string }

/**
 * Clasifica el error de crear el QR. "No conectado": un código del backend que hable de configuración/conexión/
 * credenciales de MP, un mensaje en ese sentido, o un 404 sin código (endpoint todavía no desplegado).
 */
export function classifyCreateError(r: { status: number; error?: string; code?: string; offline?: boolean }): QrCreateError {
  if (r.offline || r.status === 0) return { kind: 'offline', message: MSG_MP_OFFLINE }
  const code = (r.code ?? '').toUpperCase()
  const msg = (r.error ?? '').toLowerCase()
  const codeSaysNotConnected =
    /(MP|MERCADO_?PAGO)/.test(code) && /(NOT_CONFIGURED|NOT_CONNECTED|DISCONNECTED|DISABLED|CREDENTIALS|NO_TOKEN|NOT_ENABLED|MISSING)/.test(code)
  const msgSaysNotConnected = /mercado ?pago/.test(msg) && /(no est[aá] (configurad|conectad|habilitad)|sin configurar|sin conectar|credenciales)/.test(msg)
  const notDeployed = r.status === 404 && !r.code
  if (codeSaysNotConnected || msgSaysNotConnected || notDeployed) return { kind: 'not-connected', message: MSG_MP_NOT_CONNECTED }
  return { kind: 'other', message: MSG_MP_GENERIC }
}

export function createQrOrder(amount: number, clientRef: string): Promise<ApiResult<QrOrder>> {
  return api<QrOrder>('/api/mercadopago/qr-orders', { method: 'POST', body: { amount, clientRef } })
}

export function getQrOrder(id: string): Promise<ApiResult<QrOrderState>> {
  return api<QrOrderState>(`/api/mercadopago/qr-orders/${encodeURIComponent(id)}`, { timeoutMs: 10_000 })
}

export function cancelQrOrder(id: string): Promise<ApiResult<QrOrderState>> {
  return api<QrOrderState>(`/api/mercadopago/qr-orders/${encodeURIComponent(id)}/cancel`, { method: 'POST', timeoutMs: 10_000 })
}

// ── Nombre del negocio (pantalla del QR) ─────────────────────────────────────

/** Claves de `business_config` que podrían guardar el nombre del negocio (hoy el backend no define ninguna). */
const NAME_KEYS = ['business_name', 'businessName', 'business_display_name', 'name']

export interface ConfigEntry {
  key: string
  value: string | null
}

/** Del listado de `/api/business/config`, el nombre del negocio si alguna clave lo trae. */
export function nameFromConfig(entries: ConfigEntry[] | null | undefined): string | null {
  if (!Array.isArray(entries)) return null
  for (const key of NAME_KEYS) {
    const v = entries.find(e => e?.key === key)?.value?.trim()
    if (v) return v
  }
  return null
}
