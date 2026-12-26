import { getLocalTerminal } from '@/lib/device/terminal-api'

// Identidad de este equipo para la caja (no se proxea). La carpeta se llama `%5Flocal`: la URL es /api/_local/terminal.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  return getLocalTerminal()
}
