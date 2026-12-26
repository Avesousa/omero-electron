/**
 * Migraciones del outbox (una base por tenant, archivo aparte de la caché del catálogo).
 * Igual que en la caché: `PRAGMA user_version`, nunca se edita una migración publicada.
 */
export interface OutboxMigration {
  version: number
  description: string
  sql: string
}

export const OUTBOX_MIGRATIONS: readonly OutboxMigration[] = [
  {
    version: 1,
    description: 'outbox y outbox_meta',
    sql: `
      CREATE TABLE outbox (
        seq             INTEGER PRIMARY KEY AUTOINCREMENT,   -- orden de envío (más viejo primero)
        client_id       TEXT    NOT NULL UNIQUE,             -- UUID: idempotencia en el backend
        type            TEXT    NOT NULL CHECK (type IN ('SALE','EXPENSE')),
        payload         TEXT    NOT NULL,                    -- JSON del request original (sin costo)
        created_at      TEXT    NOT NULL,                    -- ISO UTC, hora de la caja
        source_user_id  TEXT,                                -- cajero (informativo)
        status          TEXT    NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','SENT','REVIEW','FAILED')),
        attempts        INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        sent_at         TEXT,                                -- cuándo el backend lo confirmó
        server_id       TEXT,                                -- id de la venta/gasto creado
        review_json     TEXT,                                -- reasons/detalle devueltos por el backend
        error           TEXT,                                -- motivo de REJECTED / fallo permanente
        dismissed_at    TEXT                                 -- FAILED que el usuario ya vio y descartó
      );
      CREATE INDEX idx_outbox_status ON outbox(status, seq);

      CREATE TABLE outbox_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    description: 'tipo CREDIT_COLLECTION (cobro de crédito offline): se amplía el CHECK de type',
    // SQLite no puede modificar un CHECK: se reconstruye la tabla conservando TODAS las filas (incluidas las PENDING) y su `seq`.
    sql: `
      CREATE TABLE outbox_v2 (
        seq             INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id       TEXT    NOT NULL UNIQUE,
        type            TEXT    NOT NULL CHECK (type IN ('SALE','EXPENSE','CREDIT_COLLECTION')),
        payload         TEXT    NOT NULL,
        created_at      TEXT    NOT NULL,
        source_user_id  TEXT,
        status          TEXT    NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','SENT','REVIEW','FAILED')),
        attempts        INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        sent_at         TEXT,
        server_id       TEXT,
        review_json     TEXT,
        error           TEXT,
        dismissed_at    TEXT
      );
      INSERT INTO outbox_v2 (seq, client_id, type, payload, created_at, source_user_id, status, attempts,
                             last_attempt_at, sent_at, server_id, review_json, error, dismissed_at)
        SELECT seq, client_id, type, payload, created_at, source_user_id, status, attempts,
               last_attempt_at, sent_at, server_id, review_json, error, dismissed_at FROM outbox;
      DROP TABLE outbox;
      ALTER TABLE outbox_v2 RENAME TO outbox;
      CREATE INDEX idx_outbox_status ON outbox(status, seq);
    `,
  },
  {
    version: 3,
    description: 'caja: tipos CASH_SESSION_*, local_meta, borrador de cierre (cash_drafts) y último estado conocido (cash_state)',
    // Otra vez se amplía el CHECK de type: se reconstruye la tabla conservando TODAS las filas y su `seq`.
    sql: `
      CREATE TABLE outbox_v3 (
        seq             INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id       TEXT    NOT NULL UNIQUE,
        type            TEXT    NOT NULL CHECK (type IN ('SALE','EXPENSE','CREDIT_COLLECTION',
                          'CASH_SESSION_OPEN','CASH_SESSION_CLOSING_START','CASH_SESSION_CLOSE')),
        payload         TEXT    NOT NULL,
        created_at      TEXT    NOT NULL,
        source_user_id  TEXT,
        status          TEXT    NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','SENT','REVIEW','FAILED')),
        attempts        INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        sent_at         TEXT,
        server_id       TEXT,
        review_json     TEXT,
        error           TEXT,
        dismissed_at    TEXT,
        local_meta      TEXT                                 -- datos solo locales (no viajan al backend)
      );
      INSERT INTO outbox_v3 (seq, client_id, type, payload, created_at, source_user_id, status, attempts,
                             last_attempt_at, sent_at, server_id, review_json, error, dismissed_at)
        SELECT seq, client_id, type, payload, created_at, source_user_id, status, attempts,
               last_attempt_at, sent_at, server_id, review_json, error, dismissed_at FROM outbox;
      DROP TABLE outbox;
      ALTER TABLE outbox_v3 RENAME TO outbox;
      CREATE INDEX idx_outbox_status ON outbox(status, seq);

      -- Borrador del cierre de caja. NUNCA se borra al cerrar sesión: solo cuando el backend confirmó el cierre.
      CREATE TABLE cash_drafts (
        session_id TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        payload    TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Estado de las cajas según el backend (+ lo ya enviado). Lo PENDIENTE del outbox se aplica encima al leer.
      CREATE TABLE cash_state (
        user_id      TEXT NOT NULL,
        terminal_key TEXT NOT NULL,
        payload      TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        PRIMARY KEY (user_id, terminal_key)
      );
    `,
  },
]

export const LATEST_OUTBOX_SCHEMA_VERSION = OUTBOX_MIGRATIONS[OUTBOX_MIGRATIONS.length - 1].version
