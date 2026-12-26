import { tenantFromAuthHeader, userIdFromAuthHeader } from '../catalog/tenant'
import { getOutboxStore } from './outbox-registry'
import type { OutboxStore } from './outbox-store'

/**
 * Borrador del cierre de caja en el POS de escritorio (`/api/_local/cash-drafts/{sessionId}`, no se proxea). Vive en la
 * base del outbox (tenant del JWT, y solo lo ve el usuario que lo guardó). El logout NUNCA lo borra. En web o sin outbox
 * responde `available:false` y el POS usa `localStorage`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const MAX_DRAFT_BYTES = 256 * 1024

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

const unavailable = () => json(200, { success: true, data: { available: false, draft: null } })

interface Ctx {
  store: OutboxStore
  userId: string
  /** Id vigente de la caja (el backend puede haber asignado otro al sincronizar la apertura). */
  sessionId: string
  requested: string
}

function context(request: Request, sessionId: string): Ctx | Response {
  const authorization = request.headers.get('authorization')
  const tenantId = tenantFromAuthHeader(authorization)
  const userId = userIdFromAuthHeader(authorization)
  if (!tenantId || !userId) return unavailable()
  const store = getOutboxStore(tenantId)
  if (!store) return unavailable()
  if (!UUID.test(sessionId)) return json(400, { success: false, error: 'Id de caja inválido' })
  const requested = sessionId.toLowerCase()
  return { store, userId, requested, sessionId: store.resolveCashSessionId(requested) }
}

export function getDraft(request: Request, sessionId: string): Response {
  const ctx = context(request, sessionId)
  if (ctx instanceof Response) return ctx
  const row = ctx.store.getCashDraft(ctx.sessionId)
  let draft: unknown = null
  if (row && row.userId === ctx.userId) {
    try {
      draft = { ...(JSON.parse(row.payload) as object), sessionId: ctx.requested }
    } catch {
      draft = null // ilegible: como si no hubiera
    }
  }
  return json(200, { success: true, data: { available: true, draft } })
}

export async function putDraft(request: Request, sessionId: string): Promise<Response> {
  const ctx = context(request, sessionId)
  if (ctx instanceof Response) return ctx
  let text: string
  try {
    text = await request.text()
  } catch {
    return json(400, { success: false, error: 'Cuerpo ilegible' })
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_DRAFT_BYTES) return json(413, { success: false, error: 'El borrador es demasiado grande' })
  let draft: { sessionId?: unknown; clientId?: unknown; movements?: unknown } | null
  try {
    draft = JSON.parse(text) as typeof draft
  } catch {
    return json(400, { success: false, error: 'JSON inválido' })
  }
  if (!draft || draft.sessionId !== ctx.requested || typeof draft.clientId !== 'string' || !Array.isArray(draft.movements)) {
    return json(400, { success: false, error: 'Borrador inválido' })
  }
  ctx.store.saveCashDraft(ctx.sessionId, ctx.userId, JSON.stringify({ ...draft, sessionId: ctx.sessionId }))
  return json(200, { success: true, data: { available: true, draft } })
}

export function deleteDraft(request: Request, sessionId: string): Response {
  const ctx = context(request, sessionId)
  if (ctx instanceof Response) return ctx
  if (ctx.store.getCashDraft(ctx.sessionId)?.userId === ctx.userId) ctx.store.deleteCashDraft(ctx.sessionId)
  return json(200, { success: true, data: { available: true, draft: null } })
}
