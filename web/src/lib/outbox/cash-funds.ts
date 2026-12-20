import type { CashFund } from '../cash/types'
import { CASH_FUNDS_SETTING } from '../catalog/snapshot'
import { getCatalogStore } from '../catalog/store-registry'

/**
 * Fondos de caja en el outbox. Un retiro del cierre lleva `fundId` (ausente = fondo General). Los retiros encolados por
 * versiones anteriores traían `withdrawalKind` y, en un apartado, `setAsideRuleId`: las reglas se convirtieron en fondos
 * conservando el id, así que `setAsideRuleId` pasa a `fundId`; el retiro «Casa» (`HOME`) va al fondo Casa si se conoce.
 * El outbox NUNCA rechaza un cierre por un fondo: lo que no se pueda resolver lo reasigna el backend a General.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Body = Record<string, unknown>

const uuidOf = (value: unknown): string | undefined => (typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : undefined)

/** Fondos cacheados del negocio (`GET /api/cash-funds`); null = nunca se leyeron. */
export function cachedFunds(tenantId: string): CashFund[] | null {
  try {
    const setting = getCatalogStore(tenantId)?.getSetting(CASH_FUNDS_SETTING)
    const funds: unknown = setting ? JSON.parse(setting.json) : null
    return Array.isArray(funds) ? (funds as CashFund[]).filter((f) => typeof f?.id === 'string') : null
  } catch (err) {
    console.warn(`[caja] no se pudieron leer los fondos: ${(err as Error).message}`)
    return null
  }
}

/** Fondo al que va un retiro: `fundId`, o lo que corresponda a uno de una versión anterior; undefined = General. */
export function withdrawalFundId(raw: Body, funds: readonly CashFund[] | null): string | undefined {
  const direct = uuidOf(raw.fundId)
  if (direct) return direct
  if (raw.withdrawalKind === 'HOME') {
    const home = funds?.find((f) => f.systemKey === 'HOME')
    return home ? uuidOf(home.id) : undefined
  }
  return uuidOf(raw.setAsideRuleId)
}

/**
 * Lleva a la forma actual el cierre guardado en el outbox (se aplica al enviarlo, así también los que ya estaban
 * encolados con `withdrawalKind`/`setAsideRuleId`). No modifica el original.
 */
export function upgradeCashClose(payload: Body, funds: readonly CashFund[] | null): Body {
  if (!Array.isArray(payload.movements)) return payload
  const movements = (payload.movements as unknown[]).map((m) => {
    if (m === null || typeof m !== 'object' || (m as Body).type !== 'WITHDRAWAL') return m
    const { withdrawalKind: _kind, setAsideRuleId: _rule, fundId: _fund, ...rest } = m as Body
    const fundId = withdrawalFundId(m as Body, funds)
    return fundId ? { ...rest, fundId } : rest
  })
  return { ...payload, movements }
}
