/**
 * Configuración de caja del negocio (claves `cash_*`, contrato §8). Se lee clave por clave
 * (`GET /api/business/config/{key}`) porque así el servidor local del POS de escritorio las sirve desde su caché SQLite
 * cuando no hay conexión (igual que `mp_offline` y las de balanza).
 */
export const CASH_ENABLED_KEY = 'cash_control_enabled'

export const CASH_CONFIG_KEYS = [
  CASH_ENABLED_KEY,
  'cash_show_expected',
  'cash_difference_check_enabled',
  'cash_shortage_threshold',
  'cash_surplus_threshold',
  'cash_open_warning_hours',
  'cash_home_label',
  // Fondos: sin conexión el servidor local lo lee de su caché para saber si el cierre divide el retiro por fondo.
  'cash_funds_enabled',
] as const
export type CashConfigKey = (typeof CASH_CONFIG_KEYS)[number]

export interface CashConfig {
  /** Control de caja activado. Apagado, el POS funciona como siempre. */
  enabled: boolean
  /** Mostrar el efectivo esperado al cajero (apagado = cierre a ciegas). */
  showExpected: boolean
  differenceCheckEnabled: boolean
  /** null = no se controla ese signo; 0 = cualquier diferencia. */
  shortageThreshold: number | null
  surplusThreshold: number | null
  /** Aviso de caja abierta hace más de estas horas; null (clave vacía) = sin aviso. */
  openWarningHours: number | null
  homeLabel: string
}

export const DEFAULT_CASH_CONFIG: CashConfig = {
  enabled: false,
  showExpected: true,
  differenceCheckEnabled: false,
  shortageThreshold: null,
  surplusThreshold: null,
  openWarningHours: 24,
  homeLabel: 'Casa',
}

function flag(value: string | null | undefined, fallback: boolean): boolean {
  const v = value?.trim().toLowerCase()
  return v === 'true' ? true : v === 'false' ? false : fallback
}

/** Número >= 0, o null si está vacío o no es válido. */
function amount(value: string | null | undefined): number | null {
  const v = value?.trim()
  if (!v) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function cashConfigFromEntries(entries: Partial<Record<CashConfigKey, string | null>>): CashConfig {
  const d = DEFAULT_CASH_CONFIG
  return {
    enabled: flag(entries.cash_control_enabled, d.enabled),
    showExpected: flag(entries.cash_show_expected, d.showExpected),
    differenceCheckEnabled: flag(entries.cash_difference_check_enabled, d.differenceCheckEnabled),
    shortageThreshold: amount(entries.cash_shortage_threshold),
    surplusThreshold: amount(entries.cash_surplus_threshold),
    // Sin la clave: 24 h. Guardada vacía: sin aviso. Un valor ilegible: 24 h.
    openWarningHours: entries.cash_open_warning_hours?.trim() === ''
      ? null
      : amount(entries.cash_open_warning_hours) ?? d.openWarningHours,
    homeLabel: entries.cash_home_label?.trim() || d.homeLabel,
  }
}
