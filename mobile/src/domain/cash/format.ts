/** Textos de caja que se repiten en las pantallas (fechas en la hora del celular). */
import { formatMoney } from '../money'
import type { CashSession } from './types'

const pad = (n: number) => String(n).padStart(2, '0')

/** «08:12» si fue hoy; si no, «21/11 08:12». */
export function sinceLabel(instant: string, now: Date = new Date()): string {
  const d = new Date(instant)
  if (Number.isNaN(d.getTime())) return ''
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return today ? time : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`
}

/** «la caja del 21/11 08:12». */
export function cashSessionLabel(session: Pick<CashSession, 'openedAt'>): string {
  const d = new Date(session.openedAt)
  if (Number.isNaN(d.getTime())) return 'la caja anterior'
  return `la caja del ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Bloqueo R3: un solo cierre pendiente por equipo y usuario. */
export const pendingClosingMessage = (session: Pick<CashSession, 'openedAt'>): string =>
  `Primero terminá el cierre de ${cashSessionLabel(session)}`

export const openingLabel = (amount: number | null): string => (amount === null ? 'Fondo a definir' : `Fondo ${formatMoney(amount)}`)

/** ¿Supera el aviso configurado? `limitHours` null = sin aviso. */
export function openTooLong(session: Pick<CashSession, 'openedAt'>, limitHours: number | null, now: number = Date.now()): boolean {
  return limitHours !== null && (now - Date.parse(session.openedAt)) / 3_600_000 > limitHours
}

export const signedMoney = (n: number): string => (n < 0 ? `−${formatMoney(-n)}` : formatMoney(n))

/** «Sobrante $ 100,00» / «Faltante $ 500,00» / «Sin diferencia». */
export function differenceLabel(difference: number): string {
  if (difference > 0) return `Sobrante ${formatMoney(difference)}`
  if (difference < 0) return `Faltante ${formatMoney(-difference)}`
  return 'Sin diferencia'
}
