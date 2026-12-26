/**
 * Avisos del servidor que hablan del plan o del pago de la suscripción. Google Play y la App Store rechazan apps que
 * invitan a pagar por fuera de la tienda, así que la app no los muestra tal cual: muestra un aviso neutro y lleva a
 * la ayuda de Omero. La web los sigue mostrando como siempre.
 */
const CODES = new Set([
  'SUBSCRIPTION_INACTIVE',
  'SUBSCRIPTION_READ_ONLY',
  'PLAN_LIMIT_PRODUCTS',
  'PLAN_LIMIT_USERS',
  'PLAN_LIMIT_CASH_REGISTERS',
  'PLAN_LIMIT_PROMOTIONS',
  'PLAN_FEATURE_LABELS',
  'PLAN_FEATURE_MERCADOPAGO',
])

export const ACCOUNT_NOTICE_MSG = 'No se pudo completar. Hay un tema con la cuenta del negocio: mirá la ayuda de Omero.'

export const isAccountNotice = (code: string | null | undefined): boolean =>
  !!code && (CODES.has(code) || code.startsWith('PLAN_LIMIT_') || code.startsWith('PLAN_FEATURE_') || code.startsWith('SUBSCRIPTION_'))
