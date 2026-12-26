/**
 * Terminal de caja (lado renderer): identifica el "dónde" de una caja (contrato: `terminalKey` UUID, decisión D2).
 *
 *   escritorio → identidad de la caja ya registrada (`client_device_id` = `OMERO_DEVICE_ID` que genera Electron), que
 *                informa el servidor local en `/api/_local/terminal`.
 *   navegador  → id propio guardado en `localStorage` (`omero_terminal_id`); si el storage falla, vive en memoria.
 */
import { newClientId } from '@/app/pos/utils/credit'
import type { TerminalKind } from './types'

export const TERMINAL_ID_KEY = 'omero_terminal_id'
export const WEB_TERMINAL_LABEL = 'Terminal web'
export const DESKTOP_TERMINAL_LABEL = 'Caja'
/** Largo máximo del nombre visible (columna `terminal_label`). */
export const MAX_TERMINAL_LABEL = 80

export interface CashTerminal {
  terminalKey: string
  terminalKind: TerminalKind
  terminalLabel: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let memoryWebId: string | null = null
let cached: Promise<CashTerminal | null> | null = null

/** Id de la terminal web: el guardado, o uno nuevo. Nunca lanza. */
export function webTerminalId(): string {
  try {
    const stored = localStorage.getItem(TERMINAL_ID_KEY)
    if (stored && UUID.test(stored)) return stored.toLowerCase()
  } catch {
    /* storage bloqueado: se usa la memoria */
  }
  const id = memoryWebId ?? newClientId().toLowerCase()
  memoryWebId = id
  try {
    localStorage.setItem(TERMINAL_ID_KEY, id)
  } catch {
    /* sin storage: el id dura lo que dure la pestaña */
  }
  return id
}

async function askLocalServer(): Promise<CashTerminal | null> {
  try {
    const res = await fetch('/api/_local/terminal', { cache: 'no-store' })
    const body = (await res.json()) as { success?: boolean; data?: { desktop?: boolean; deviceId?: unknown; name?: unknown } }
    if (!res.ok || !body?.success || !body.data) return null
    const { desktop, deviceId, name } = body.data
    if (desktop && typeof deviceId === 'string' && UUID.test(deviceId)) {
      const label = (typeof name === 'string' ? name.trim() : '').slice(0, MAX_TERMINAL_LABEL)
      return { terminalKey: deviceId.toLowerCase(), terminalKind: 'DESKTOP', terminalLabel: label || DESKTOP_TERMINAL_LABEL }
    }
    // Navegador (o escritorio de desarrollo sin identidad de Electron): terminal web.
    return { terminalKey: webTerminalId(), terminalKind: 'WEB', terminalLabel: WEB_TERMINAL_LABEL }
  } catch {
    return null
  }
}

/**
 * Terminal de este equipo, o null si todavía no se pudo averiguar (el servidor local no respondió): no se inventa un id,
 * porque en una caja de escritorio dejaría cajas a nombre de una terminal que no existe. Se reintenta en la próxima llamada.
 */
export function resolveTerminal(): Promise<CashTerminal | null> {
  if (!cached) {
    const attempt = askLocalServer().then((terminal) => {
      if (!terminal && cached === attempt) cached = null
      return terminal
    })
    cached = attempt
  }
  return cached
}

/** Olvida lo resuelto (tests). */
export function resetTerminalCache(): void {
  cached = null
  memoryWebId = null
}
