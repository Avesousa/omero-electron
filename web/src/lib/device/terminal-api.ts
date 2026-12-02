import { getRuntime } from '../runtime'
import { getDeviceState } from './device-state'

/**
 * `GET /api/_local/terminal`: identidad de este equipo para la caja (`terminalKey`). En el POS de escritorio es el id de la
 * caja registrada (el mismo `deviceId` que se manda al login: `client_device_id` en el backend). No es secreto y no
 * requiere sesión: tiene que responder también sin conexión y con el JWT vencido. En web: sin identidad.
 */
export function getLocalTerminal(): Response {
  let desktop = false
  try {
    desktop = getRuntime() === 'desktop'
  } catch {
    /* runtime inválido: se trata como web */
  }
  const identity = desktop ? getDeviceState().identity : null
  return new Response(
    JSON.stringify({ success: true, data: { desktop, deviceId: identity?.deviceId ?? null, name: identity?.name || null } }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
  )
}
