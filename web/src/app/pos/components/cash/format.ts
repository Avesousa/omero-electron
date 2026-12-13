import type { CashSession } from '@/lib/cash/types'
import { formatDateTimeTz, isoDateIn, todayISO } from '@/lib/tenantTime'
import { formatMoney } from '@/lib/money'

/** «08:12» si fue hoy; si no, «21/11 08:12» (hora del negocio). */
export function sinceLabel(instant: string): string {
  const time = formatDateTimeTz(instant, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  if (isoDateIn(instant) === todayISO()) return time
  return `${formatDateTimeTz(instant, { day: '2-digit', month: '2-digit' })} ${time}`
}

export const openingLabel = (amount: number | null): string => (amount === null ? 'Fondo a definir' : `Fondo ${formatMoney(amount)}`)

/** Horas completas desde la apertura. */
export function hoursOpen(session: Pick<CashSession, 'openedAt'>, now: number = Date.now()): number {
  return (now - Date.parse(session.openedAt)) / 3_600_000
}

/** ¿Supera el aviso configurado? `limit` null = sin aviso. */
export function openTooLong(session: Pick<CashSession, 'openedAt'>, limit: number | null, now: number = Date.now()): boolean {
  return limit !== null && hoursOpen(session, now) > limit
}

export const signedMoney = (n: number): string => (n < 0 ? `−${formatMoney(-n)}` : formatMoney(n))

/** «Sobrante $ 100,00» / «Faltante $ 500,00» / «Sin diferencia». */
export function differenceLabel(difference: number): string {
  if (difference > 0) return `Sobrante ${formatMoney(difference)}`
  if (difference < 0) return `Faltante ${formatMoney(-difference)}`
  return 'Sin diferencia'
}
