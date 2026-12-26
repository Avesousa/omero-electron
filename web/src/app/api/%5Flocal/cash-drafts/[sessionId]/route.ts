import { deleteDraft, getDraft, putDraft } from '@/lib/outbox/cash-drafts-api'

// Borrador del cierre de caja (solo local, no se proxea). La carpeta se llama `%5Flocal`: la URL es /api/_local/cash-drafts/{id}.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ sessionId: string }> }

export async function GET(request: Request, ctx: Ctx) {
  return getDraft(request, (await ctx.params).sessionId)
}

export async function PUT(request: Request, ctx: Ctx) {
  return putDraft(request, (await ctx.params).sessionId)
}

export async function DELETE(request: Request, ctx: Ctx) {
  return deleteDraft(request, (await ctx.params).sessionId)
}
