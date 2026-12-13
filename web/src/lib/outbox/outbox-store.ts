import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { LATEST_OUTBOX_SCHEMA_VERSION, OUTBOX_MIGRATIONS } from './outbox-migrations'
import type {
  EnqueueInput,
  ListOptions,
  OutboxCounts,
  OutboxRow,
  OutboxStatus,
  OutboxType,
  SendResultSent,
} from './types'

/**
 * Outbox durable de ventas, gastos, cobros y caja (una base SQLite por tenant: `<dataDir>/<tenantId>.outbox.sqlite`).
 *
 * A diferencia de la caché del catálogo (prescindible):
 * - `synchronous = FULL`: una venta confirmada al cajero NO se pierde ante un corte de luz.
 * - NUNCA se borra una base dañada o de esquema más nuevo: contiene ventas sin subir. Se APARTA
 *   (`.corrupt-<timestamp>`) y se crea una nueva, para poder recuperarla a mano.
 * - No se borra al cerrar sesión (las ventas pendientes pertenecen al tenant).
 */

type DatabaseConstructor = typeof import('better-sqlite3')
type Db = InstanceType<DatabaseConstructor>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** SENT se conserva 7 días (ajuste de stock local y auditoría); REVIEW y los FAILED descartados, 30 días (se ven en la lista del POS). */
export const SENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const DISMISSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
/** Margen al comparar `sent_at` contra la fecha del snapshot de la caché (reloj y latencia). */
export const SNAPSHOT_MARGIN_MS = 2000

export interface OutboxOpenOptions {
  dataDir: string
  tenantId: string
  Database: DatabaseConstructor
  nativeBinding?: string | null
  log?: (message: string) => void
}

/** Ruta del outbox de un tenant; lanza si el tenantId no es UUID o la ruta escapa de `dataDir`. */
export function resolveOutboxPath(dataDir: string, tenantId: string): string {
  if (!UUID.test(tenantId)) throw new Error('tenantId inválido para el outbox')
  const root = path.resolve(dataDir)
  const file = path.resolve(root, `${tenantId.toLowerCase()}.outbox.sqlite`)
  if (!file.startsWith(root + path.sep)) throw new Error('Ruta de outbox fuera del directorio de datos')
  return file
}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code
}

function isCorruption(err: unknown): boolean {
  const code = errorCode(err)
  return code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB' || code === 'SQLITE_CANTOPEN_CORRUPT'
}

interface RawRow {
  seq: number
  client_id: string
  type: OutboxType
  payload: string
  created_at: string
  source_user_id: string | null
  status: OutboxStatus
  attempts: number
  last_attempt_at: string | null
  sent_at: string | null
  server_id: string | null
  review_json: string | null
  error: string | null
  dismissed_at: string | null
  local_meta: string | null
}

/** Orden de envío: hora de la caja; ante empate, la apertura va antes que los movimientos y el cierre después. */
const SEND_ORDER = `created_at ASC,
  CASE type WHEN 'CASH_SESSION_OPEN' THEN 0 WHEN 'CASH_SESSION_CLOSING_START' THEN 2 WHEN 'CASH_SESSION_CLOSE' THEN 3 ELSE 1 END ASC,
  seq ASC`
const CASH_TYPES = `('CASH_SESSION_OPEN','CASH_SESSION_CLOSING_START','CASH_SESSION_CLOSE')`

const toRow = (r: RawRow): OutboxRow => ({
  seq: r.seq,
  clientId: r.client_id,
  type: r.type,
  payload: r.payload,
  createdAt: r.created_at,
  sourceUserId: r.source_user_id,
  status: r.status,
  attempts: r.attempts,
  lastAttemptAt: r.last_attempt_at,
  sentAt: r.sent_at,
  serverId: r.server_id,
  reviewJson: r.review_json,
  error: r.error,
  dismissedAt: r.dismissed_at,
  localMeta: r.local_meta,
})

/** Aparta la base (y su -wal/-shm) sin borrarla. */
function quarantine(file: string): string {
  const suffix = `.corrupt-${Date.now()}`
  for (const ext of ['', '-wal', '-shm']) {
    if (fs.existsSync(file + ext)) fs.renameSync(file + ext, file + suffix + ext)
  }
  return file + suffix
}

export class OutboxStore {
  readonly tenantId: string
  readonly file: string
  private db: Db | null

  private constructor(tenantId: string, file: string, db: Db) {
    this.tenantId = tenantId
    this.file = file
    this.db = db
  }

  /** Abre (o crea) el outbox del tenant y aplica migraciones. Lanza en errores de I/O/permisos. */
  static open(options: OutboxOpenOptions): OutboxStore {
    const { dataDir, Database, nativeBinding } = options
    const tenantId = options.tenantId.toLowerCase()
    const log = options.log ?? ((m: string) => console.warn(`[outbox] ${m}`))
    const file = resolveOutboxPath(dataDir, tenantId)
    fs.mkdirSync(path.dirname(file), { recursive: true })

    const attempt = (): Db => {
      const db = new Database(file, nativeBinding ? { nativeBinding } : undefined)
      try {
        db.pragma('journal_mode = WAL')
        db.pragma('synchronous = FULL')
        db.pragma('busy_timeout = 3000')

        const current = db.pragma('user_version', { simple: true }) as number
        if (current > LATEST_OUTBOX_SCHEMA_VERSION) {
          const error = new Error(`Esquema ${current} más nuevo que el soportado (${LATEST_OUTBOX_SCHEMA_VERSION})`)
          Object.assign(error, { code: 'OMERO_SCHEMA_TOO_NEW' })
          throw error
        }
        const pending = OUTBOX_MIGRATIONS.filter((m) => m.version > current)
        if (pending.length > 0) {
          db.transaction(() => {
            for (const m of pending) {
              db.exec(m.sql)
              db.pragma(`user_version = ${m.version}`)
            }
          })()
        }
        return db
      } catch (err) {
        try {
          db.close()
        } catch {
          /* ya cerrada */
        }
        throw err
      }
    }

    let db: Db
    try {
      db = attempt()
    } catch (err) {
      if (!isCorruption(err) && errorCode(err) !== 'OMERO_SCHEMA_TOO_NEW') throw err
      const moved = quarantine(file)
      log(`outbox de ${tenantId} dañado o de esquema más nuevo (${errorCode(err)}): se apartó en ${path.basename(moved)} y se crea uno nuevo`)
      db = attempt()
    }
    return new OutboxStore(tenantId, file, db)
  }

  private get conn(): Db {
    if (!this.db) throw new Error('El outbox está cerrado')
    return this.db
  }

  /**
   * Inserta una venta/gasto. Se confirma en disco (synchronous=FULL) antes de retornar: recién ahí el POS
   * recibe su 201. Si el `clientId` ya existe (importación de la cola vieja) devuelve la fila existente.
   */
  enqueue(input: EnqueueInput): { row: OutboxRow; inserted: boolean } {
    const clientId = input.clientId ?? randomUUID()
    const info = this.conn
      .prepare(
        `INSERT INTO outbox (client_id, type, payload, created_at, source_user_id, local_meta)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(client_id) DO NOTHING`,
      )
      .run(clientId, input.type, input.payload, input.createdAt ?? new Date().toISOString(), input.sourceUserId ?? null, input.localMeta ?? null)
    const row = this.getByClientId(clientId)
    if (!row) throw new Error('No se pudo leer la fila recién insertada del outbox')
    return { row, inserted: info.changes > 0 }
  }

  /** Agrupa varias escrituras en una sola transacción (un único fsync en vez de uno por fila). */
  runInTransaction<T>(fn: () => T): T {
    return this.conn.transaction(fn)()
  }

  getByClientId(clientId: string): OutboxRow | null {
    const r = this.conn.prepare('SELECT * FROM outbox WHERE client_id = ?').get(clientId) as RawRow | undefined
    return r ? toRow(r) : null
  }

  /**
   * Próximos ítems por enviar, del más viejo al más nuevo (ver `SEND_ORDER`). `skip` = ids que ya se intentaron en esta
   * pasada y quedaron esperando: se saltean para que lo demás suba. `movementsOnly` deja afuera las operaciones de caja
   * (una trabada no puede ser adelantada por las que vienen después).
   */
  nextBatch(limit: number, skip: ReadonlySet<string> = new Set(), movementsOnly = false): OutboxRow[] {
    return (
      this.conn
        .prepare(
          `SELECT * FROM outbox WHERE status = 'PENDING' AND client_id NOT IN (SELECT value FROM json_each(?))
             ${movementsOnly ? `AND type NOT IN ${CASH_TYPES}` : ''}
           ORDER BY ${SEND_ORDER} LIMIT ?`,
        )
        .all(JSON.stringify([...skip]), limit) as RawRow[]
    ).map(toRow)
  }

  /** Operaciones de caja todavía sin enviar, en orden de envío. */
  pendingCashRows(): OutboxRow[] {
    return (
      this.conn
        .prepare(`SELECT * FROM outbox WHERE status = 'PENDING' AND type IN ${CASH_TYPES} ORDER BY ${SEND_ORDER}`)
        .all() as RawRow[]
    ).map(toRow)
  }

  /** Operaciones de caja que el backend aceptó a partir de `since` (ISO), en orden. */
  cashRowsSentSince(since: string): OutboxRow[] {
    return (
      this.conn
        .prepare(
          `SELECT * FROM outbox WHERE status IN ('SENT','REVIEW') AND sent_at >= ? AND type IN ${CASH_TYPES} ORDER BY ${SEND_ORDER}`,
        )
        .all(since) as RawRow[]
    ).map(toRow)
  }

  /**
   * Ventas, gastos y cobros de una caja que un resumen del backend pedido en `since` puede no incluir: los PENDIENTES y
   * los aceptados desde entonces. `since` null (no hay resumen del backend): todos los que no fueron rechazados.
   */
  cashMovementRows(sessionId: string, since: string | null): OutboxRow[] {
    return (
      this.conn
        .prepare(
          `SELECT * FROM outbox
           WHERE type IN ('SALE','EXPENSE','CREDIT_COLLECTION')
             AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.cashSessionId') END = ?
             AND (status = 'PENDING' OR (status IN ('SENT','REVIEW') AND (? IS NULL OR sent_at >= ?)))
           ORDER BY created_at ASC, seq ASC`,
        )
        .all(sessionId, since, since) as RawRow[]
    ).map(toRow)
  }

  /** Vuelve a poner en cola un envío RECHAZADO que el POS reintenta con el mismo id (p. ej. el mismo cierre). */
  requeueFailed(clientId: string, input: { payload: string; createdAt: string; localMeta?: string | null }): boolean {
    return (
      this.conn
        .prepare(
          `UPDATE outbox SET status = 'PENDING', payload = ?, created_at = ?, local_meta = ?, attempts = 0,
             last_attempt_at = NULL, error = NULL, dismissed_at = NULL
           WHERE client_id = ? AND status = 'FAILED'`,
        )
        .run(input.payload, input.createdAt, input.localMeta ?? null, clientId).changes > 0
    )
  }

  /* ── Estado de las cajas ─────────────────────────────────────────────── */

  getCashState(userId: string, terminalKey: string): string | null {
    const r = this.conn.prepare('SELECT payload FROM cash_state WHERE user_id = ? AND terminal_key = ?').get(userId, terminalKey) as
      | { payload: string }
      | undefined
    return r ? r.payload : null
  }

  setCashState(userId: string, terminalKey: string, payload: string, now: Date = new Date()): void {
    this.conn
      .prepare(
        `INSERT INTO cash_state (user_id, terminal_key, payload, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, terminal_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      )
      .run(userId, terminalKey, payload, now.toISOString())
  }

  /** Terminales de las que se guardó estado para el usuario. */
  cashStateTerminals(userId: string): string[] {
    return (this.conn.prepare('SELECT terminal_key FROM cash_state WHERE user_id = ?').all(userId) as { terminal_key: string }[]).map(
      (r) => r.terminal_key,
    )
  }

  /**
   * El backend asignó otra caja a una apertura (ya había una abierta para ese equipo y usuario): lo PENDIENTE que
   * apuntaba a la caja local pasa a la del backend, igual que el borrador. El cambio queda anotado para traducir lo que
   * el POS siga mandando con el id viejo.
   */
  remapCashSession(from: string, to: string): void {
    this.conn.transaction(() => {
      const rows = this.conn.prepare(`SELECT client_id, payload FROM outbox WHERE status = 'PENDING'`).all() as {
        client_id: string
        payload: string
      }[]
      const update = this.conn.prepare('UPDATE outbox SET payload = ? WHERE client_id = ?')
      for (const row of rows) {
        let payload: Record<string, unknown>
        try {
          payload = JSON.parse(row.payload) as Record<string, unknown>
        } catch {
          continue
        }
        let changed = false
        for (const key of ['cashSessionId', 'sessionId', 'cutSessionId']) {
          if (payload[key] === from) {
            payload[key] = to
            changed = true
          }
        }
        if (changed) update.run(JSON.stringify(payload), row.client_id)
      }
      this.conn.prepare('UPDATE OR IGNORE cash_drafts SET session_id = ? WHERE session_id = ?').run(to, from)
      this.setMeta(`cash_remap:${from}`, to)
    })()
  }

  resolveCashSessionId(sessionId: string): string {
    return this.getMeta(`cash_remap:${sessionId}`) ?? sessionId
  }

  /* ── Borrador del cierre ─────────────────────────────────────────────── */

  getCashDraft(sessionId: string): { userId: string; payload: string; updatedAt: string } | null {
    const r = this.conn.prepare('SELECT user_id, payload, updated_at FROM cash_drafts WHERE session_id = ?').get(sessionId) as
      | { user_id: string; payload: string; updated_at: string }
      | undefined
    return r ? { userId: r.user_id, payload: r.payload, updatedAt: r.updated_at } : null
  }

  saveCashDraft(sessionId: string, userId: string, payload: string, now: Date = new Date()): void {
    this.conn
      .prepare(
        `INSERT INTO cash_drafts (session_id, user_id, payload, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, payload = excluded.payload, updated_at = excluded.updated_at`,
      )
      .run(sessionId, userId, payload, now.toISOString())
  }

  deleteCashDraft(sessionId: string): boolean {
    return this.conn.prepare('DELETE FROM cash_drafts WHERE session_id = ?').run(sessionId).changes > 0
  }

  /** Cuenta un intento de envío (fallo o no) para los ítems del lote. */
  markAttempt(clientIds: string[], now: Date = new Date()): void {
    const stmt = this.conn.prepare(`UPDATE outbox SET attempts = attempts + 1, last_attempt_at = ? WHERE client_id = ?`)
    this.conn.transaction(() => {
      for (const id of clientIds) stmt.run(now.toISOString(), id)
    })()
  }

  /** El backend lo creó (o ya lo tenía). Solo transiciona desde PENDING (idempotente). */
  markSent(clientId: string, result: SendResultSent): boolean {
    return (
      this.conn
        .prepare(
          `UPDATE outbox SET status = 'SENT', server_id = ?, sent_at = ?, error = NULL WHERE client_id = ? AND status = 'PENDING'`,
        )
        .run(result.serverId, result.sentAt, clientId).changes > 0
    )
  }

  /** El backend lo creó pero lo marcó para revisión. */
  markReview(clientId: string, result: SendResultSent, reviewJson: string): boolean {
    return (
      this.conn
        .prepare(
          `UPDATE outbox SET status = 'REVIEW', server_id = ?, sent_at = ?, review_json = ?, error = NULL
           WHERE client_id = ? AND status = 'PENDING'`,
        )
        .run(result.serverId, result.sentAt, reviewJson, clientId).changes > 0
    )
  }

  /** El backend lo rechazó de forma definitiva: el dato se conserva, no se reintenta. */
  markFailed(clientId: string, error: string): boolean {
    return (
      this.conn.prepare(`UPDATE outbox SET status = 'FAILED', error = ? WHERE client_id = ? AND status = 'PENDING'`).run(error, clientId)
        .changes > 0
    )
  }

  /** El usuario ya vio un FAILED: deja de contarse (queda auditable 30 días). */
  dismiss(clientId: string, now: Date = new Date()): boolean {
    return (
      this.conn
        .prepare(`UPDATE outbox SET dismissed_at = ? WHERE client_id = ? AND status = 'FAILED' AND dismissed_at IS NULL`)
        .run(now.toISOString(), clientId).changes > 0
    )
  }

  counts(): OutboxCounts {
    const rows = this.conn
      .prepare(
        `SELECT status, COUNT(*) AS n FROM outbox
         WHERE NOT (status = 'FAILED' AND dismissed_at IS NOT NULL) GROUP BY status`,
      )
      .all() as { status: OutboxStatus; n: number }[]
    const out: OutboxCounts = { pending: 0, sent: 0, review: 0, failed: 0 }
    for (const r of rows) out[r.status.toLowerCase() as keyof OutboxCounts] = r.n
    return out
  }

  list(options: ListOptions = {}): OutboxRow[] {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
    const offset = Math.max(options.offset ?? 0, 0)
    const where: string[] = []
    const params: unknown[] = []
    if (options.statuses?.length) {
      where.push(`status IN (${options.statuses.map(() => '?').join(',')})`)
      params.push(...options.statuses)
    }
    if (!options.includeDismissed) where.push(`NOT (status = 'FAILED' AND dismissed_at IS NOT NULL)`)
    const sql = `SELECT * FROM outbox ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ? OFFSET ?`
    return (this.conn.prepare(sql).all(...params, limit, offset) as RawRow[]).map(toRow)
  }

  /**
   * Cantidad vendida por código de producto que el stock mostrado todavía NO refleja:
   * - siempre los PENDING (el backend aún no los conoce);
   * - si se le pasa `since` (fecha del snapshot de la caché de la que sale el stock), también los SENT/REVIEW
   *   enviados DESPUÉS de ese snapshot (el backend ya los descontó, pero el snapshot es anterior).
   * Con una respuesta "en vivo" del backend (`since` indefinido) solo cuentan los PENDING.
   * El código `000` (precio libre) no maneja stock y se ignora.
   */
  activeSaleQuantities(options: { since?: string | null } = {}): Map<string, number> {
    const rows = this.conn
      .prepare(
        `SELECT payload, status, sent_at FROM outbox
         WHERE type = 'SALE' AND (status = 'PENDING' OR (status IN ('SENT','REVIEW') AND sent_at IS NOT NULL))`,
      )
      .all() as { payload: string; status: OutboxStatus; sent_at: string | null }[]

    const sinceMs = options.since ? Date.parse(options.since) : null
    const totals = new Map<string, number>()
    for (const r of rows) {
      if (r.status !== 'PENDING') {
        if (options.since === undefined) continue // respuesta en vivo: el backend ya los incluye
        if (sinceMs !== null && !Number.isNaN(sinceMs) && Date.parse(r.sent_at!) <= sinceMs - SNAPSHOT_MARGIN_MS) continue
      }
      let items: unknown
      try {
        items = (JSON.parse(r.payload) as { items?: unknown }).items
      } catch {
        continue
      }
      if (!Array.isArray(items)) continue
      for (const item of items as { productId?: unknown; quantity?: unknown; stockQuantity?: unknown }[]) {
        const code = String(item?.productId ?? '')
        // `stockQuantity` = lo que la línea descuenta en la unidad base del producto (una unidad de un producto por
        // unidad y peso descuenta su peso en kg). Las ventas encoladas antes de esa versión solo traen `quantity`.
        const qty = Number(item?.stockQuantity ?? item?.quantity)
        if (!code || code.startsWith('000') || !Number.isFinite(qty) || qty <= 0) continue
        totals.set(code, (totals.get(code) ?? 0) + qty)
      }
    }
    return totals
  }

  /**
   * Payloads (ya parseados) de los ítems de los `types` indicados que el dato cacheado todavía NO refleja: mismas
   * reglas que `activeSaleQuantities` (PENDING siempre; SENT/REVIEW solo si `since` está definido y se enviaron después
   * del snapshot). Lo usa el ajuste local de deuda de clientes.
   */
  activePayloads(types: OutboxType[], options: { since?: string | null } = {}): { type: OutboxType; payload: Record<string, unknown>; createdAt: string }[] {
    const marks = types.map(() => '?').join(',')
    const rows = this.conn
      .prepare(
        `SELECT type, payload, status, sent_at, created_at FROM outbox
         WHERE type IN (${marks}) AND (status = 'PENDING' OR (status IN ('SENT','REVIEW') AND sent_at IS NOT NULL))
         ORDER BY created_at ASC, seq ASC`,
      )
      .all(...types) as { type: OutboxType; payload: string; status: OutboxStatus; sent_at: string | null; created_at: string }[]

    const sinceMs = options.since ? Date.parse(options.since) : null
    const out: { type: OutboxType; payload: Record<string, unknown>; createdAt: string }[] = []
    for (const r of rows) {
      if (r.status !== 'PENDING') {
        if (options.since === undefined) continue
        if (sinceMs !== null && !Number.isNaN(sinceMs) && Date.parse(r.sent_at!) <= sinceMs - SNAPSHOT_MARGIN_MS) continue
      }
      try {
        const payload = JSON.parse(r.payload) as unknown
        if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
          out.push({ type: r.type, payload: payload as Record<string, unknown>, createdAt: r.created_at })
        }
      } catch {
        /* payload ilegible: se ignora */
      }
    }
    return out
  }

  /** Elimina lo que ya cumplió su retención. Devuelve cuántas filas borró. */
  purge(now: Date = new Date()): number {
    const sentBefore = new Date(now.getTime() - SENT_RETENTION_MS).toISOString()
    const dismissedBefore = new Date(now.getTime() - DISMISSED_RETENTION_MS).toISOString()
    return this.conn
      .prepare(
        `DELETE FROM outbox WHERE
           (status = 'SENT'   AND sent_at < ?) OR
           (status = 'REVIEW' AND sent_at < ?) OR
           (status = 'FAILED' AND dismissed_at IS NOT NULL AND dismissed_at < ?)`,
      )
      .run(sentBefore, dismissedBefore, dismissedBefore).changes
  }

  deleteMeta(key: string): void {
    this.conn.prepare('DELETE FROM outbox_meta WHERE key = ?').run(key)
  }

  getMeta(key: string): string | null {
    const r = this.conn.prepare('SELECT value FROM outbox_meta WHERE key = ?').get(key) as { value: string } | undefined
    return r ? r.value : null
  }

  setMeta(key: string, value: string): void {
    this.conn
      .prepare('INSERT INTO outbox_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  close(): void {
    if (!this.db) return
    try {
      this.db.close()
    } finally {
      this.db = null
    }
  }
}
