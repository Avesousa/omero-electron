/**
 * Borrador del cierre de caja (lado renderer). Se guarda en cada paso del asistente y se puede retomar cuando sea, también
 * sin conexión y después de cerrar sesión (el logout NUNCA lo borra).
 *
 *   escritorio → tabla `cash_drafts` del outbox SQLite, vía `/api/_local/cash-drafts/{sessionId}`. Si esa base no está
 *                disponible, `localStorage` como respaldo.
 *   navegador  → `localStorage` (`omero_cash_draft:{tenant}:{usuario}`; solo puede haber un cierre pendiente por usuario).
 */
import { authHeaders } from '@/lib/sessionManager'
import type { MovementInput, MpReserveInput, TerminalKind } from './types'

export interface CashClosingDraft {
  sessionId: string
  /** Id del cierre: estable entre reintentos (idempotencia de `POST .../closing`). */
  clientId: string
  /** Paso del asistente donde quedó el cajero. */
  step?: number
  countedCash?: number | null
  /** Cierre a ciegas: ya se mostró la confirmación, el efectivo contado no se puede cambiar desde el POS. */
  countLocked?: boolean
  movements: MovementInput[]
  /** Reservas en Mercado Pago de los fondos (no mueven el cajón). Borradores viejos no las tienen. */
  mpReserves?: MpReserveInput[]
  cashierNote?: string
  updatedAt: string
}

export interface DraftScope {
  tenantId: string
  userId: string
  terminalKind: TerminalKind
}

export const draftStorageKey = (scope: Pick<DraftScope, 'tenantId' | 'userId'>): string =>
  `omero_cash_draft:${scope.tenantId}:${scope.userId}`

/** Respaldo en memoria si no se puede escribir en ningún lado. */
const memory = new Map<string, CashClosingDraft>()

function isDraft(value: unknown, sessionId: string): value is CashClosingDraft {
  const d = value as Partial<CashClosingDraft> | null
  return !!d && typeof d === 'object' && d.sessionId === sessionId && typeof d.clientId === 'string' && Array.isArray(d.movements)
}

function readBrowser(scope: DraftScope, sessionId: string): CashClosingDraft | null {
  const key = draftStorageKey(scope)
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (isDraft(parsed, sessionId)) return parsed
    }
  } catch {
    /* storage ilegible */
  }
  const fromMemory = memory.get(key)
  return fromMemory?.sessionId === sessionId ? fromMemory : null
}

function writeBrowser(scope: DraftScope, draft: CashClosingDraft): void {
  const key = draftStorageKey(scope)
  try {
    localStorage.setItem(key, JSON.stringify(draft))
    memory.delete(key)
  } catch {
    memory.set(key, draft)
  }
}

function removeBrowser(scope: DraftScope, sessionId: string): void {
  if (!readBrowser(scope, sessionId)) return // el guardado es de otra caja: no se toca
  const key = draftStorageKey(scope)
  memory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    /* sin storage */
  }
}

type LocalReply = { available: boolean; draft: unknown } | null

/** Llama al servidor local; null si no respondió o no tiene dónde guardar. */
async function local(sessionId: string, init: RequestInit = {}): Promise<LocalReply> {
  try {
    const res = await fetch(`/api/_local/cash-drafts/${encodeURIComponent(sessionId)}`, {
      ...init,
      cache: 'no-store',
      headers: { ...authHeaders(), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    })
    const body = (await res.json()) as { success?: boolean; data?: { available?: boolean; draft?: unknown } }
    return res.ok && body?.success && body.data?.available ? { available: true, draft: body.data.draft ?? null } : null
  } catch {
    return null
  }
}

export async function loadCashDraft(scope: DraftScope, sessionId: string): Promise<CashClosingDraft | null> {
  if (scope.terminalKind === 'DESKTOP') {
    const reply = await local(sessionId)
    const stored = reply && isDraft(reply.draft, sessionId) ? reply.draft : null
    const fallback = readBrowser(scope, sessionId)
    // Si los dos tienen algo (la base local volvió después de usar el respaldo) gana el más nuevo.
    if (stored && fallback) return fallback.updatedAt > stored.updatedAt ? fallback : stored
    return stored ?? fallback
  }
  return readBrowser(scope, sessionId)
}

export async function saveCashDraft(scope: DraftScope, draft: CashClosingDraft): Promise<void> {
  if (scope.terminalKind === 'DESKTOP' && (await local(draft.sessionId, { method: 'PUT', body: JSON.stringify(draft) }))) {
    removeBrowser(scope, draft.sessionId)
    return
  }
  writeBrowser(scope, draft)
}

export async function deleteCashDraft(scope: DraftScope, sessionId: string): Promise<void> {
  if (scope.terminalKind === 'DESKTOP') await local(sessionId, { method: 'DELETE' })
  removeBrowser(scope, sessionId)
}
