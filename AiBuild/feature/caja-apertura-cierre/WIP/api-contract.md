# Contrato de API: Apertura y cierre de caja

> **Fuente de verdad** para backend, POS y admin. Si algo no alcanza o está mal, NO se cambia por las propias:
> se reporta al TL y él actualiza este archivo. Complementa `functional-spec.md` (R1–R13) y `technical-spec.md`;
> donde difieran, **manda este contrato**.
> Fecha: 2026-11-28. **Actualizado 2026-12-12: «Fondos» (§9) reemplaza a los apartados** (`cash_set_aside_rules`, `withdrawalKind`, `setAsides`); donde este documento nombre apartados, vale §9.

## 0. Cambios respecto del spec (el código base cambió desde que se escribió)
- Base: `feature/redisenio-altas-compras` (incluye develop). Backend **Spring Boot 4.1.3 / Java 25** (Jackson 3, Hibernate 7).
- Migración: **V54** (`V54__cash_register.sql`), no V43. Donde el spec/plan diga V43, leer V54. Fondos: **V55** (`V55__cash_funds.sql`, renombra `cash_set_aside_rules` a `cash_funds`).
- Compras es `compras-v2` (integradora): partir del código actual, no del descrito en el spec.

## 1. Convenciones
- Envelope `ApiResponse<T>`: `{success, data}` / `{success:false, error, code}`. `error` **siempre en español**.
- Importes: número JSON (BigDecimal, 2 decimales). Instantes: ISO-8601 UTC. `accountingDate`/`date`: `YYYY-MM-DD` (zona del tenant).
- Ids: `userId`, `paymentMethodId`, sesión, movimiento, regla, `terminalKey`: UUID (string). `saleId`: number. `expenseId`, `purchaseId`, `businessId`, `categoryId`: string.
- `paymentMethodId` null en un gasto o movimiento = efectivo.

## 2. Enums
| Enum | Valores |
|---|---|
| TerminalKind | `DESKTOP` `WEB` |
| SessionKind | `MANUAL` `AUTO` `AUTO_DAILY` `LEGACY_DAILY` |
| SessionStatus | `OPEN` `CLOSING` `CLOSED` |
| OpeningSource | `PREVIOUS` `MANUAL` |
| PaymentGroup | `CASH` `TRANSFER` `CREDIT` `OTHER` (de PaymentMethodKind CASH / MERCADOPAGO / CREDIT / CUSTOM) |
| MovementType | `EXPENSE` `PURCHASE` `WITHDRAWAL` |
| MovementPhase | `DURING` `CLOSING` |
| ~~WithdrawalKind~~ | Eliminado (V55): todo retiro tiene `fundId`; Casa es el fondo de sistema `HOME`. Ver §9 |
| ReviewStatus | `NONE` `PENDING` `REVIEWED` |
| ReviewTrigger | `SHORTAGE` `SURPLUS` |
| ~~SetAsideScope / SetAsideBase~~ | Reemplazados por los enums de fondos de §9.1 |
| BreakdownConcept | `SALE` `EXPENSE` `CREDIT_COLLECTION` |
| MoneySource (compras) | `CASH_REGISTER` `OTHER` |

## 3. Cálculo (CashMath backend = cashMath.ts del POS)
Casos compartidos: `cash-cases.json` (backend `src/test/resources/cash-cases.json`, POS `web/src/lib/cash/__fixtures__/cash-cases.json`, **idénticos**).

```
expected    = opening + salesCash + creditCollectionsCash − duringExpensesCash − duringPurchasesCash
difference  = counted − expected                                  (+ sobrante / − faltante)
remaining   = counted − closingExpensesCash − closingPurchasesCash − withdrawalsTotal
salesTotal  = salesCash + salesTransfer + salesCredit + salesOther
expensesCash  (asiento) = duringExpensesCash + closingExpensesCash
purchasesCash (asiento) = duringPurchasesCash + closingPurchasesCash
identidad:  opening + salesTotal + creditCollectionsCash + difference
            = (salesTransfer + salesCredit + salesOther) + expensesCash + purchasesCash + withdrawalsTotal + remaining
needsReview(difference, enabled, shortageThreshold, surplusThreshold):
  enabled=false → no.  difference<0 y shortageThreshold!=null y −difference > shortageThreshold → SHORTAGE
  difference>0 y surplusThreshold!=null y difference > surplusThreshold → SURPLUS.  Estricto (>). Umbral 0 = cualquier diferencia.
```
- `salesCash` es efectivo **neto de vuelto** (misma lógica que el resumen diario actual). `opening` null se trata como 0.
- Solo los gastos con medio efectivo (o sin medio) entran en el arqueo; los de otros medios van a `expenses{Transfer,Credit,Other}`.
- Los gastos automáticos por medio de pago ("impuesto de la venta", `createPaymentExpense` y variantes) **no** son plata del cajón: se crean **sin** `cashSessionId` y no entran en el resumen ni en el asiento de la caja (decisión TL, 2026-11-28).
- Redondeo: 2 decimales HALF_UP. En TS operar en centavos enteros.

## 4. DTOs

```ts
CashSession = { id, terminalKey, terminalKind, terminalLabel, userId, userName, kind, status,
  openedAt, openingAmount: number|null, openingSource: OpeningSource, previousSessionId: string|null,
  cutAt: string|null, closedAt: string|null, accountingDate: string|null }

CurrentSessions = { open: CashSession|null, pendingClosing: CashSession|null,
  suggestedOpeningAmount: number|null }   // null = "a definir" (hay cierre pendiente); 0 si no hay historia

OpenSessionRequest = { id, terminalKey, terminalKind, terminalLabel, openedAt, openingAmount?: number, kind: 'MANUAL'|'AUTO',
  cutSessionId?: string }  // caja que el POS acaba de cortar en esta terminal (apertura posterior a un corte)
  // openingAmount presente → openingSource MANUAL; ausente → PREVIOUS (lo calcula el backend)

StartClosingRequest = { cutAt }

MovementInput = { id /*uuid del cliente*/, type: MovementType, amount /*>0*/, description?: string,
  paymentMethodId?: string|null, fundId?: string /*solo WITHDRAWAL; ausente = fondo General*/,
  suggestedAmount?: number, businessId?: string /*solo EXPENSE*/, purchaseId?: string /*solo PURCHASE: vincula compra existente*/ }
  // PURCHASE y WITHDRAWAL son siempre efectivo. EXPENSE puede tener otro medio. Todos quedan phase=CLOSING.

CloseSessionRequest = { clientId, countedCash /*>=0*/, posExpectedCash: number|null, closedAt,
  movements: MovementInput[], cashierNote?: string /*<=500*/,
  mpReserves?: MpReserveInput[] /* §9.5 */ }

CorrectClosingRequest = { reason /*obligatorio*/, countedCash, openingAmount?: number,
  movements: MovementInput[] /*reemplaza TODOS los movimientos CLOSING*/,
  mpReserves?: MpReserveInput[] /*§9.5: reemplaza las del cierre; null/ausente = no tocar; [] = quitarlas*/ }

Movement = { id, type, phase, amount, description, paymentMethodId: string|null, paymentMethodName: string|null,
  group: PaymentGroup, fundId: string|null /*solo WITHDRAWAL*/, fundName: string|null /*snapshot del nombre*/,
  suggestedAmount: number|null, expenseId: string|null, businessId: string|null, purchaseId: string|null, createdAt }

MethodAmount = { paymentMethodId: string|null, name, group: PaymentGroup, color: string|null, amount }

FundSummary = { fundId, name, kind, systemKey: 'GENERAL'|'HOME'|null, fundNature: 'FIXED'|'VARIABLE'|null,
  reserveMp, base, collectedBasis, cashSuggested, mpSuggested, showInSummary }   // §9.4

CashSummary = {
  session: CashSession, controlEnabled: boolean, showExpected: boolean,
  openingAmount: number|null, salesCount: number, salesTotal: number,
  salesByGroup: { cash, transfer, credit, other }, salesByMethod: MethodAmount[],
  creditCollections: { cash, total, byMethod: MethodAmount[] },
  expenses: { cash, transfer, credit, other,
              items: [{ id, description, amount, paymentMethodId: string|null, group, createdAt }] },
  purchasesCash: number, purchases: [{ movementId, description, amount, createdAt }],
  priorCashOut: number,                 // gastos en efectivo + compras con caja DURING
  expectedCash: number|null,            // null si showExpected=false y el usuario no tiene CAJAS_VER, u opening null
  fundsEnabled: boolean, funds: FundSummary[] }   // §9.4; reemplaza a setAsides

BreakdownLine = { concept: BreakdownConcept, paymentMethodId: string|null, group, name, amount }

CashClosing = { sessionId, countedCash, expectedCash, posExpectedCash: number|null, difference, cashierNote: string|null,
  openingAmount, salesTotal, salesCash, salesTransfer, salesCredit, salesOther,
  expensesCash, expensesTransfer, expensesCredit, expensesOther,
  creditCollectionsCash, creditCollectionsTotal, purchasesCash, withdrawalsTotal, remaining, blindCount: boolean,
  reviewStatus, reviewTrigger: ReviewTrigger|null, thresholdApplied: number|null, reviewNote: string|null,
  reviewedByName: string|null, reviewedAt: string|null, closedByName: string|null,
  breakdown: BreakdownLine[], movements: Movement[], mpReserves: MpReserveDto[] /*§9.5; sin las del admin*/ }
  // LEGACY_DAILY (cerradas sin arqueo): status CLOSED y countedCash/expectedCash/difference/remaining = null
  // (también en CashSessionListItem.closing: tipar esos campos como number|null)

CloseSessionResponse = { session: CashSession, closing: CashClosing, duplicate: boolean, fundWarnings: FundWarning[] }

CashSessionListItem = { session: CashSession, closing: null | { countedCash, difference, salesTotal, remaining,
  cashierNote, reviewStatus, reviewTrigger, thresholdApplied, reviewNote, reviewedByName, reviewedAt } }

CashSessionDetail = { session, controlEnabled, summary: CashSummary /*calculado en vivo, expectedCash visible*/,
  closing: CashClosing|null, audit: [{ id, changedByName, changedAt, reason, before: object, after: object }],
  fundWarnings: FundWarning[] /*solo lo llena PUT /closing; en las lecturas va []*/ }

CashFund / CashFundRequest = ver §9.2   // reemplazan a SetAsideRule / SetAsideRuleRequest

Terminal = { terminalKey, terminalKind, label, deviceId: string|null, currentSession: CashSession|null,
  pendingClosings: CashSession[], openTooLong: boolean, lastActivityAt: string,
  otherOpenSessions: [{ session: CashSession, openTooLong: boolean }] /* §6 septies */ }

UnallocatedPurchase = { movementId, sessionId, sessionOpenedAt, accountingDate: string|null, userName,
  terminalLabel, description, amount, allocated, available }

LedgerRow = { date, groupKey: string|null, groupLabel: string|null, sessionIds: string[], closingsCount,
  openingAmount: number|null, salesTotal, salesCash, salesTransfer, salesCredit, salesOther,
  expensesCash, expensesTransfer, expensesCredit, expensesOther, creditCollectionsCash, creditCollectionsTotal,
  purchasesCash, withdrawalsTotal, withdrawals: [{ fundId, fundKind: 'EXPENSE'|'SAVINGS', name, amount }],
  undistributed: number /*§9.8*/, remaining: number|null, difference, breakdown: BreakdownLine[] }
  // GENERAL: groupKey/groupLabel/openingAmount/remaining = null (sumarlos contaría la plata dos veces).
  // Otros: openingAmount = fondo del primer cierre del día del grupo; remaining = restante del último.
  // LEGACY_DAILY aporta ventas/gastos/cobros, sin retiros ni diferencia (difference suma 0).
Ledger = { groupBy: 'GENERAL'|'TERMINAL'|'USER'|'SESSION', rows: LedgerRow[] /*date DESC*/, totals: LedgerRow /*date null, openingAmount/remaining null*/ }
```

## 5. Endpoints

| Método y ruta | Permiso (`PERM_`) | Request → Response (`data`) | Flag apagado |
|---|---|---|---|
| `POST /api/cash-sessions` | `POS_CAJA_ABRIR` | OpenSessionRequest → CashSession (201 nueva; 200 si ya existía ese id o ya hay una OPEN para terminal+usuario: devuelve esa) | 409 |
| `GET /api/cash-sessions/current?terminalKey=` | `POS_CAJA_ABRIR` | CurrentSessions (del usuario autenticado) | 409 |
| `GET /api/cash-sessions/{id}/summary` | `POS_RESUMEN_VER` o `CAJAS_VER` | CashSummary. Sin `CAJAS_VER` solo cajas propias (404 si no) | 409 sin `CAJAS_VER` |
| `POST /api/cash-sessions/{id}/closing/start` | `POS_CAJA_CERRAR` | StartClosingRequest → CashSession (idempotente si ya está CLOSING) | 409 |
| `POST /api/cash-sessions/{id}/closing` | `POS_CAJA_CERRAR` | CloseSessionRequest → CloseSessionResponse (requiere CLOSING; idempotente por clientId) | 409 |
| `GET /api/cash-sessions?terminalKey&userId&status&from&to&reviewStatus&sessionIds&limit&before` | `CAJAS_VER` | CashSessionListItem[] por openedAt DESC; `before` = openedAt del último; limit default 50, máx 200; from/to = fechas sobre accountingDate (o openedAt si no está cerrada) | ok |
| `GET /api/cash-sessions/{id}` | `CAJAS_VER` | CashSessionDetail | ok |
| `PUT /api/cash-sessions/{id}/closing` | `CAJAS_CORREGIR` | CorrectClosingRequest → CashSessionDetail (también cierra una OPEN/CLOSING) | ok |
| `GET /api/cash-sessions/review?status=PENDING\|REVIEWED` | `CAJAS_VER` | CashSessionListItem[] | ok |
| `GET /api/cash-sessions/review/count` | `CAJAS_VER` | `{count}` (pendientes) | ok |
| `POST /api/cash-sessions/{id}/review` | `CAJAS_REVISAR` | `{note}` obligatoria <=500 → CashSessionDetail; reintento sobre ya REVIEWED → 409 `CASH_REVIEW_NOT_PENDING` salvo misma nota y mismo usuario (200) | ok |
| `GET /api/cash-ledger?groupBy&from&to&terminalKey&userId&sessionIds` | `CAJAS_VER` | Ledger (from/to obligatorios) | ok |
| `GET /api/cash-ledger/export` (mismos params) | `CAJAS_VER` | `text/csv; charset=utf-8` con BOM, separador `;`, encabezados en español | ok |
| `/api/cash-funds/**` | ver §9 | Fondos (config, saldos, movimientos, distribución, reservas MP). Reemplaza a `/api/cash-set-aside-rules` (eliminado) | ok |
| `GET /api/cash-movements/unallocated-purchases` | `COMPRAS_VER` | UnallocatedPurchase[] (available>0) | ok |
| `GET /api/terminals` | `CAJAS_VER` | Terminal[] | ok |
| `PATCH /api/terminals/{terminalKey}` | `CAJAS_CORREGIR` | `{label}` (1–80) → Terminal; solo `WEB` (409 `CASH_TERMINAL_NOT_RENAMABLE`) | ok |
| `POST /api/cash-sessions/backfill` | `CONFIG_NEGOCIO_EDITAR` | → 202 `{started:true}` | 409 |

- Terminales: para `WEB`, al abrir se conserva el label ya guardado de ese terminalKey (el rename del admin persiste); `DESKTOP` usa el label enviado. `deviceId` lo resuelve el backend desde la caja autenticada.

### Cambios en endpoints existentes
- `POST /api/sales`, `POST /api/expenses`, `POST /api/credit/collect`: opcional `cashSessionId`. `POST /api/expenses` suma `paymentMethodId?`.
  - cashSessionId de otro tenant o inexistente (online) → 404 `CASH_SESSION_NOT_FOUND`. Flag apagado: se ignora el campo.
  - Flag activo y sin cashSessionId, en ventas, cobros y gastos del POS → caja `AUTO_DAILY` del usuario. Gastos creados desde el admin sin caja quedan sin caja (el backend dev distingue por scope del JWT / terminal; si no puede, reportar).
  - Un movimiento que llega para una caja ya CERRADA se acepta y **recalcula el asiento** (cifras del sistema y diferencia), sin reabrir ni crear revisión.
- Respuestas de venta/gasto suman `cashSessionId`; gasto suma `paymentMethodId`, `paymentMethodName`.
- `POST /api/purchases` (y preview; y edición si existe): `moneySource?` (default OTHER), `cashSessionId?`, `cashAllocations?: [{movementId, amount}]`. Respuesta suma `moneySource`, `cashSessionId`, `cashAllocations`.
  - Con allocations: consume saldo de movimientos PURCHASE (409 `CASH_ALLOCATION_EXCEEDS`). Con CASH_REGISTER + cashSessionId de una caja OPEN y sin allocations: crea movimiento PURCHASE `DURING` por el total, ya asignado. CASH_REGISTER sin ninguno de los dos → 400 `CASH_SOURCE_REQUIRED`.
- `GET /api/dashboard/{overview,stats,daily-series}`, `GET /api/stats/sales`, `GET /api/sales`, `GET /api/sales/summary`: `cashSessionIds` opcional (lista separada por comas, máx 200). Sin el parámetro, respuesta idéntica a hoy. La clave de caché debe incluirlo.

- Suscripción en solo lectura: los `GET` de `/api/cash-ledger*`, `/api/cash-sessions*`, `/api/terminals` y los de fondos (§9.9) siguen permitidos (es historial).
- `cash_open_warning_hours` vacío = sin aviso.

## 6. Outbox (`POST /api/sync/batch`)
Tipos nuevos y campos en `SyncItemRequest`:

| type | clientId del ítem | payload |
|---|---|---|
| `CASH_SESSION_OPEN` | = id de la sesión | `cashSessionOpen: OpenSessionRequest` |
| `CASH_SESSION_CLOSING_START` | uuid propio | `cashClosingStart: { sessionId, cutAt }` |
| `CASH_SESSION_CLOSE` | = clientId del cierre | `cashClose: { sessionId, ...CloseSessionRequest }` |

- `sale`, `expense`, `creditCollection` suman `cashSessionId?` y `cashTerminalKey?`; `expense` suma `paymentMethodId?`.
- Resultado: `CREATED` / `DUPLICATE` / `REJECTED` como hoy; `entityId` = id de la sesión.
- **`cutSessionId`** (REST y sync): si esa caja es del mismo usuario y terminal y sigue `OPEN`, el backend primero la pasa a `CLOSING` (cutAt = openedAt del request) y después abre la nueva. **Nunca** se devuelve la caja de `cutSessionId` como "ya abierta". Si no se puede cortar (ya hay otro cierre pendiente) → REST 409 `CASH_CLOSING_PENDING`; sync `REJECTED` con code `INTERNAL_ERROR` (el POS reintenta). Un CLOSING_START posterior sobre una caja ya `CLOSING` es `DUPLICATE`.
- OPEN por sync cuando ya hay otra `OPEN` (distinta de `cutSessionId`) para terminal+usuario → `DUPLICATE` con `entityId` = la existente (el POS remapea). El backend no guarda ese clientId como procesado: un reenvío se evalúa de nuevo.
- Escritorio sin conexión (respuesta del servidor local, no del backend): apertura/corte devuelven el estado local con `queued:true`; el cierre devuelve `{session, closing:null, duplicate:false, queued:true}`. `current` offline puede traer `suggestedOpeningAmount:null` (desconocido) y `userName` vacío.
- El sync **nunca** rechaza por flag apagado (se hizo offline con el control activo).
- Venta/gasto/cobro con `cashSessionId` que aún no existe → crear la sesión en forma perezosa (user = sourceUserId o el autenticado, terminal = cashTerminalKey, openedAt = createdAt del ítem, kind AUTO); un OPEN posterior con ese id la completa. Si no se puede crear (p. ej. ya hay otra OPEN), el movimiento entra igual por resolución D7. **Nunca se rechaza una venta por la caja.**
- Caja (dispositivo) revocada: mismo criterio que ventas.
- Un lote preserva el orden por `createdAt`; ante empate: OPEN antes que movimientos, CLOSE después.

- Resolución D7 (movimiento sin caja con el flag activo, o con una caja que no se pudo crear): usa/crea la caja `AUTO_DAILY` del usuario para ese día, con un `terminalKey` sintético determinístico por usuario (no choca con las cajas de terminales reales ni les asigna movimientos).
  - Excepción: venta online (REST) con `cashSessionId` inexistente → 404 como indica §5; el POS reintenta sin el campo.

## 6 bis. Precisiones (2026-11-28, revisión de la tanda 1 backend)
- Corrección: los movimientos `CLOSING` se actualizan **por id** (alta/cambio/baja). Quitar o reducir un `PURCHASE` por debajo de lo ya asignado → 409 `CASH_ALLOCATION_EXCEEDS`. El `Expense` generado se actualiza o borra junto con su movimiento.
- Un gasto generado por un movimiento de cierre no se edita ni borra desde Gastos → 409 `CASH_EXPENSE_MANAGED_BY_CLOSING` (se corrige desde el cierre). Editar o borrar cualquier otro gasto de una caja `CERRADA` recalcula el asiento.
- Cajas `AUTO_DAILY` / `LEGACY_DAILY`: `terminalKey` determinístico por (tenant, usuario, kind); `id` determinístico por (tenant, usuario, kind, día); `terminalKind` `WEB`; label "Caja automática" / "Caja automática (histórico)"; `openingAmount` 0. No aparecen en `/api/terminals`; en el asiento por dispositivo se agrupan con esa clave y label. La unicidad de `OPEN` excluye `AUTO_DAILY`.
- Fondo cuyo negocio/categoría se borró: `targetName` = "(eliminado)" y no sugiere monto (0). (Antes «apartado»; ver §9.)
- Longitudes: `reason`, `cashierNote` y `note` 500 · descripción de movimiento 255 · label de terminal y nombre de apartado 80.
- Un medio de pago usado en gastos o movimientos de caja no se borra: 409 `PAYMENT_METHOD_IN_USE`.
- Perfil `local` (H2): el migrador también siembra los permisos de caja en los roles existentes (idempotente).

## 6 ter. Precisiones (2026-11-28, revisión de la tanda 2 admin)
- Gastos: `paymentMethodId?` también en cada ítem de `POST /api/expenses/batch` y en `PATCH /api/expenses/{id}`. Toda respuesta de gasto suma `managedByClosing: boolean`.
- `CashSummary.expenses`, `purchases`, `purchasesCash` y `priorCashOut` incluyen **solo** lo ocurrido durante la caja (`DURING`); lo cargado en el cierre vive en `CashClosing.movements` (también en cajas cerradas).
- `GET /api/cash-sessions?from&to`: devuelve las cajas cuyo período [openedAt, closedAt o ahora] se solapa con el rango (días en la zona del tenant). Reemplaza la regla de "accountingDate".
- Auditoría: `before` / `after` = JSON de `CashClosing` (sin `breakdown`, con `movements`); en el primer cierre hecho desde el admin `before` = `{}`.
- `GET /api/stats/sales/by-category` también acepta `cashSessionIds`. Con ese filtro, las compras del overview/stats son las pagadas con esas cajas (`purchases.cash_session_id` o asignaciones de sus movimientos).
- `POST /api/purchases` admite `cashAllocations` por menos que el total (el resto es de otro origen).
- Solo lectura por suscripción incluye `GET /api/cash-movements/unallocated-purchases`.

## 6 quater. Precisiones (2026-11-28, revisión de la tanda 2 POS)
- `CLOSING_START` (REST y sync) sobre una caja ya `CLOSING` **o `CLOSED`**: es idempotente (REST 200 con la caja; sync `DUPLICATE`).
- Cierre a ciegas (`cash_show_expected=false`): una vez que el POS muestra la confirmación (donde aparece la diferencia), el efectivo contado queda bloqueado; se corrige desde el admin.

## 6 quinquies. Precisiones (2026-11-29, revisión de la tanda 2 backend)
- `PATCH /api/expenses/{id}`: `paymentMethodId: ""` vuelve a efectivo; `null` o ausente no cambia nada.
- Venta, gasto y cobro online con un `cashSessionId` de **otro usuario** → 404 `CASH_SESSION_NOT_FOUND` salvo que tenga `CAJAS_CORREGIR` (el POS reintenta sin el campo). En el sync vale la caja del `sourceUserId` o del autenticado; si es de otro, resolución D7 (nunca se rechaza).
- Los gastos automáticos por medio de pago guardan el `paymentMethodId` del medio que los generó (siguen sin `cashSessionId`).
- Validaciones generales: 400 sin `code`. Medio inexistente: 400 `PAYMENT_METHOD_NOT_FOUND`.

## 6 sexies. Precisiones (2026-11-29, revisión de la tanda 3 backend: orden del outbox)
- **Orden de las operaciones de caja en un lote**: si una (`OPEN` / `CLOSING_START` / `CLOSE`) responde `INTERNAL_ERROR`, las operaciones de caja posteriores del mismo lote responden `REJECTED` `INTERNAL_ERROR` **sin ejecutarse** (el POS las reintenta en orden). Ventas, gastos y cobros se procesan igual.
- **OPEN histórica** (solo sync): si la caja `OPEN` que ya existe para terminal+usuario es **posterior** a la apertura pedida, no se responde `DUPLICATE` (el POS remapearía y cerraría la caja actual). La pedida se crea directamente en `CLOSING` (cutAt = apertura de la posterior) → `CREATED`; si la posterior toma su fondo del cierre anterior, pasa a encadenarse con la histórica. Si ya hay otra en `CLOSING` → `INTERNAL_ERROR`.
- **OPEN `DUPLICATE` con otro id** (la existente es anterior): dentro del mismo lote, las ventas, gastos y cobros posteriores que nombren el id pedido se asignan a la caja existente. Las operaciones de caja posteriores no se reescriben (el POS las reenvía remapeadas).

## 6 septies. Precisiones (2026-11-29, revisión de la tanda 4 backend)
- **Reemplaza la primera regla de §6 sexies.** Tras una operación de caja con `INTERNAL_ERROR`, en el resto del lote:
  - `OPEN` posteriores: `INTERNAL_ERROR` sin ejecutarse.
  - `CLOSING_START` posterior: se ejecuta si la caja ya existe en el servidor; si no existe → `INTERNAL_ERROR`.
  - `CLOSE` posterior: se ejecuta si la caja existe y está `CLOSING` o `CLOSED`; si no → `INTERNAL_ERROR`.
  - Motivo: cortar o cerrar una caja existente no desordena nada y destraba la cola.
- **Terminales**: `Terminal` suma `otherOpenSessions: [{ session: CashSession, openTooLong: boolean }]` = las demás cajas `OPEN` de la terminal (otro cajero), la más nueva primero; `[]` si no hay. `currentSession` sigue siendo la abierta más nueva y `openTooLong` se refiere solo a ella.

## 6 octies. Precisiones (2026-11-29, efectos del orden relajado)
- **POS (escritorio)**: una caja cuyo `CLOSING_START` o `CLOSE` ya fue aceptado (o cortada por una apertura aceptada con `cutSessionId`) **no vuelve** a figurar abierta en el estado local aunque su `OPEN` se acepte después, ni recibe ventas nuevas. Si solo está cortada queda como cierre pendiente (confirmable); si su `CLOSE` ya fue aceptado no figura ni se ofrece confirmarla de nuevo.
- **Fondo de una apertura del outbox que llega tarde** (ya existe una caja posterior para terminal+usuario, en cualquier estado): el fondo calculado sale del último cierre con arqueo de una caja **anterior** a ella (0 si no hay); solo la **inmediata siguiente** con fondo de origen `PREVIOUS` se reencadena a ella (si sigue abierta queda "a definir"; si ya está cerrada conserva su fondo hasta que se confirme el cierre de la que llegó tarde). Un fondo `MANUAL` no se toca.
- **Revisión**: si el fondo de un cierre confirmado cambia porque llegó su apertura, o por el cierre desde el POS de una caja anterior, y no está `REVIEWED`, la revisión se reevalúa con los umbrales (`PENDING` ↔ `NONE`). Las correcciones del admin siguen sin crear ni reabrir revisiones.

## 6 nonies. Precisiones (2026-11-30, revisión de la tanda 5 backend)
- **Compras con caja**: con `CASH_REGISTER` + `cashSessionId` vale una caja en cualquier estado (reemplaza "caja OPEN" de §5); si ya está `CLOSED` su asiento se recalcula, sin reabrirla ni tocar la revisión. 400 si `OTHER` trae datos de caja o si `cashSessionId` y `cashAllocations` van juntos. Funciona con el control apagado.
- Movimiento de caja inexistente (o de otro tenant) en `cashAllocations` → 404 `CASH_MOVEMENT_NOT_FOUND`.
- Dos cierres o correcciones simultáneos que vinculen la misma compra no pueden cubrirla por más de su total.
- **Filtro `cashSessionIds`**: una compra pagada en parte con una de esas cajas entra por su total; los gastos sin caja quedan fuera; deuda pendiente y stock bajo no cambian. `/api/stats/purchases*` no lo admite.
- **Apertura tardía** (§6 octies): la regla vale también para la caja creada por un movimiento; una siguiente `CLOSING` cuenta como no cerrada; si hay una abierta posterior, `cutAt` = apertura de la inmediata siguiente; la caja de `cutSessionId` nunca cuenta como posterior.
- **Fondo corregido por el admin**: si el admin corrigió el fondo antes de que llegue la apertura del POS, la apertura no lo pisa (el origen sigue `MANUAL` con el importe del admin).

## 7. Códigos de error
`CASH_CONTROL_DISABLED` 409 · `CASH_SESSION_NOT_FOUND` 404 · `CASH_SESSION_CONFLICT` 409 (id usado por otra terminal/usuario) · `CASH_SESSION_NOT_CLOSING` 409 · `CASH_CLOSING_PENDING` 409 · `CASH_REMAINING_NEGATIVE` 400 · `CASH_REVIEW_NOT_PENDING` 409 · `CASH_REVIEW_NOTE_REQUIRED` 400 · `CASH_CORRECTION_REASON_REQUIRED` 400 · `CASH_ALLOCATION_EXCEEDS` 409 · `CASH_MOVEMENT_NOT_FOUND` 404 · `CASH_SOURCE_REQUIRED` 400 · `CASH_TERMINAL_NOT_RENAMABLE` 409 · `CASH_EXPENSE_MANAGED_BY_CLOSING` 409 · códigos de fondos en §9.10.

## 8. Permisos, configuración y scope POS
- Permisos: `POS_CAJA_ABRIR`, `POS_CAJA_CERRAR` (módulo "Caja (POS)", ACTION; admin y operador) · `CAJAS_VER` (SCREEN), `CAJAS_REVISAR`, `CAJAS_CORREGIR` (ACTION; módulo "Cajas"; solo admin).
- Config (`GET/PUT /api/business/config`): `cash_control_enabled`=false · `cash_show_expected`=true · `cash_difference_check_enabled`=false · `cash_shortage_threshold`="" · `cash_surplus_threshold`="" · `cash_open_warning_hours`=24 · `cash_home_label`="Casa" · `cash_funds_enabled`=false (V55, «Usar fondos»). Tipo `number`: vacío permitido o número >= 0.
- `DeviceScopeFilter` scope `pos` suma: `POST /api/cash-sessions`, `GET /api/cash-sessions/current`, `GET /api/cash-sessions/*/summary`, `POST /api/cash-sessions/*/closing/start`, `POST /api/cash-sessions/*/closing`, `GET /api/cash-funds` (reemplaza a `/api/cash-set-aside-rules`; ver §9.9).

## 9. Fondos (V55, 2026-12-12) — reemplaza a los apartados

Fuente: `funds-addendum.md` y `funds-technical-addendum.md`; este apartado es el contrato de la API tal como quedó implementada en `develop`-caja. Un **fondo** es el lugar donde queda el dinero retirado de la caja, con saldo propio en **efectivo (`CASH`)** y en **Mercado Pago (`MP`)**. El saldo de un (fondo, medio) es la suma de sus movimientos del libro (`fund_movements`); no hay columna de saldo.
Convenciones de §1 (envelope, importes, ids UUID en string). Errores de dato por campo: `{success:false, error, code, errors:{campo:{code,message}}}`.

### 9.1 Enums
| Enum | Valores |
|---|---|
| FundKind | `EXPENSE` (apartar ya es un gasto) · `SAVINGS` (dinero guardado, no es gasto) |
| FundSystemKey | `GENERAL` (el «Retiro» sin dividir; no se edita ni se borra) · `HOME` (Casa; no se borra ni cambia de tipo/alcance/estado) · `null` |
| FundScope | `GLOBAL` `BUSINESS` `CATEGORY` |
| FundBase | `SALE_TOTAL` `COST` `PERCENT_OF_SALE` `FIXED_AMOUNT` `FREE` |
| FundCollectedBasis | `ALL` (total de la base, todo en efectivo) · `CASH_ONLY` · `BY_METHOD` (efectivo y MP por separado) |
| FundCostNature | `FIXED` `VARIABLE` (solo fondos de gasto) |
| FundMedium | `CASH` `MP` |
| FundMovementKind | `SET_ASIDE` (+, cierre o reserva MP del admin) · `DISTRIBUTION_OUT` (−, en General) · `DISTRIBUTION_IN` (+, en el destino) · `DRAW_EXPENSE` (−) · `DRAW_PURCHASE` (−) · `ADJUSTMENT` (±, «Definir saldo») |

Tipos comunes:
```ts
FundWarning = { fundId, name, medium: FundMedium, balanceAfter: number /*negativo*/, overspent: number /*positivo*/ }
// Un saldo en negativo NUNCA bloquea una operación: se informa en fundWarnings.
FundBalance = { fundId, name, kind: FundKind, systemKey: FundSystemKey|null, active: boolean,
                cash: number, mp: number, total: number }
```

### 9.2 Configuración: `/api/cash-funds`
| Método y ruta | Permiso | Request → Response |
|---|---|---|
| `GET /api/cash-funds` | `CAJAS_VER`, `FONDOS_VER`, `POS_CAJA_CERRAR` o `CONFIG_NEGOCIO_VER` | CashFund[] (activos e inactivos, General y Casa incluidos; por `sortOrder`, nombre). Repone General y Casa si faltan |
| `POST /api/cash-funds` | `CONFIG_NEGOCIO_EDITAR` | CashFundRequest → **201** CashFund |
| `PUT /api/cash-funds/{id}` | `CONFIG_NEGOCIO_EDITAR` | CashFundRequest (reemplaza el fondo completo) → CashFund |
| `DELETE /api/cash-funds/{id}` | `CONFIG_NEGOCIO_EDITAR` | → 204. Con historia (retiros, movimientos o compras) se **desactiva** en vez de borrarse |

```ts
CashFund = { id, name, kind: FundKind, systemKey: FundSystemKey|null, costNature: FundCostNature|null,
  expenseType: string|null /*valor de expenses.type de sus gastos*/, scope: FundScope,
  businessId: string|null, categoryId: string|null, targetName: string|null /*"(eliminado)" si se borró*/,
  base: FundBase, percent: number|null, fixedAmount: number|null, collectedBasis: FundCollectedBasis,
  reserveMp: boolean, atClosing: boolean, showInSummary: boolean, active: boolean, sortOrder: number }
CashFundRequest = { name /*1..80*/, kind, costNature? /*obligatorio si EXPENSE; prohibido si SAVINGS*/,
  expenseType? /*<=80; en blanco = el nombre (o el que ya tenía); prohibido si SAVINGS*/,
  scope, businessId?, categoryId? /*según scope; scope=CATEGORY: manda categoryId*/, base,
  percent? /*>0 y <=100, obligatorio con PERCENT_OF_SALE*/, fixedAmount? /*>0, obligatorio con FIXED_AMOUNT*/,
  collectedBasis? /*default ALL*/, reserveMp? /*default false*/, atClosing? /*default true*/,
  showInSummary? /*default false*/, active? /*default true*/, sortOrder? /*sin él conserva su lugar*/,
  initialCash?, initialMp? /*>=0; solo al crear: quedan como un ADJUSTMENT «Saldo inicial»; initialMp>0 exige reserveMp*/ }
```
Errores 400 por campo: `FUND_NAME_INVALID` (name) · `FUND_KIND_REQUIRED` (kind) · `FUND_SCOPE_REQUIRED` (scope) · `FUND_BASE_REQUIRED` (base) · `FUND_TARGET_INVALID` (businessId/categoryId) · `FUND_PERCENT_INVALID` (percent) · `FUND_FIXED_AMOUNT_INVALID` (fixedAmount) · `FUND_COST_NATURE_REQUIRED` / `FUND_COST_NATURE_NOT_ALLOWED` (costNature) · `FUND_EXPENSE_TYPE_INVALID` / `FUND_EXPENSE_TYPE_NOT_ALLOWED` (expenseType) · `FUND_INITIAL_INVALID` (initialCash/initialMp) · `FUND_MP_NOT_ENABLED` (initialMp). 404 `FUND_NOT_FOUND`. 409 `FUND_SYSTEM_PROTECTED` (editar/borrar General; borrar o cambiar tipo/alcance/estado de Casa).
Flag `cash_funds_enabled` («Usar fondos», default `false`): apagado, todo retiro cae en General.

### 9.3 Saldos y movimientos (F2.1)
**`GET /api/cash-funds/balances`** (`FONDOS_VER`) →
```ts
{ funds: FundBalance[] /*todos, activos e inactivos, por orden*/, cash: number, mp: number, total: number /*total general*/ }
```
**`GET /api/cash-funds/{id}/movements?limit&before&beforeId`** (`FONDOS_VER`) → `FundMovement[]`, el más nuevo primero por `createdAt` y `id`. `limit` 50 por defecto, tope 200 (mínimo 1). Cursor: `before` = `createdAt` (ISO-8601) del último recibido y `beforeId` = su `id` (desempata); sin cursor, desde el principio. `before` inválido → 400. Fondo inexistente → 404 `FUND_NOT_FOUND`.
```ts
FundMovement = { id, fundId, kind: FundMovementKind, medium: FundMedium, amount: number /*con signo*/,
  occurredOn: 'YYYY-MM-DD' /*fecha contable del cierre, no la de carga*/,
  reason: string|null /*nota; null en una reserva MP del admin*/, adminReserve: boolean,
  sessionId, cashMovementId, sourceMovementId, groupId, expenseId, purchaseId: string|null,
  billTotal: number|null /*total de la boleta en un pago desde fondo*/,
  createdAt, createdBy: string|null, createdByName: string|null }
```
**`POST /api/cash-funds/{id}/balance`** — **Definir saldo** (`FONDOS_GESTIONAR`) → 200
```ts
Request:  { medium: FundMedium, balance: number /*saldo real deseado, >= 0*/, note?: string /*<=255, opcional*/,
            requestId?: string /*uuid, idempotencia*/ }
Response: { fund: FundBalance /*saldos nuevos*/, delta: number, movementId: string|null }
```
Con el fondo bloqueado calcula `delta = balance − saldo actual` y guarda un `ADJUSTMENT` por la diferencia. `delta` 0 no guarda nada (`movementId` null). No genera gasto, no lleva `sessionId` ni toca el efectivo de ninguna caja; aplica a cualquier fondo (General incluido) y a los de gasto sin crear gasto. Idempotente por `requestId` (mismo `requestId`, fondo y medio: un reintento devuelve el estado actual con `delta` 0 y no vuelve a aplicar). El medio `MP` exige `reserveMp` en el fondo **o** que el fondo ya tenga movimientos MP (para limpiar reservas reasignadas a General por el outbox).
Errores: 400 por campo `medium` (`FUND_MEDIUM_REQUIRED`), `balance` (`FUND_BALANCE_INVALID`), `note` (`FUND_NOTE_INVALID`); 400 `FUND_MP_NOT_ENABLED`; 404 `FUND_NOT_FOUND`.

### 9.4 Resumen de caja
`CashSummary.setAsides` se reemplaza por `fundsEnabled: boolean` y `funds: FundSummary[]`:
```ts
FundSummary = { fundId, name, kind: FundKind, systemKey: FundSystemKey|null, fundNature: FundCostNature|null,
  reserveMp: boolean, base: FundBase, collectedBasis: FundCollectedBasis,
  cashSuggested: number /*sale del cajón*/, mpSuggested: number /*solo con reserveMp; no mueve el cajón*/, showInSummary: boolean }
```
Con `fundsEnabled=false` `funds` viene `[]` y el cierre usa solo el retiro General. Con fondos activos vienen los activos con `atClosing` (General y Casa primero). `systemKey` identifica General/Casa sin depender de la caché de fondos. Sugerido: sobre lo cobrado que indica `collectedBasis`; `FIXED_AMOUNT` sugiere el fijo menos lo ya apartado ese día contable (piso 0); `FREE` no sugiere. El backend no devuelve sugerencias en la respuesta del cierre.

### 9.5 Cierre y corrección con fondos
- `MovementInput.fundId` (solo `WITHDRAWAL`): el fondo del retiro; ausente o General = retiro sin dividir. El retiro sigue siendo efectivo que sale del cajón (cifras y restante sin cambios).
- `mpReserves: MpReserveInput[]` en `CloseSessionRequest` y `CorrectClosingRequest`:
```ts
MpReserveInput = { id: string /*uuid del cliente: idempotencia*/, fundId: string, amount: number /*>0*/, suggestedAmount?: number }
MpReserveDto   = { id, fundId, fundName, amount }     // CashClosing.mpReserves
```
Una reserva MP no es retiro ni mueve el cajón: solo suma al libro de fondos (`SET_ASIDE` `MP`) y, si el fondo es de gasto, a su gasto.
- Con fondo de **gasto**, el retiro crea además un gasto (tipo y fijo/variable del fondo, medio Efectivo o Mercado Pago, **sin `cashSessionId`** y fechado con el cierre): no vuelve a restar del efectivo esperado. Si el cajero corrige el monto, el gasto se corrige; si se borra el retiro, se borra el gasto.
- Online, un retiro o reserva a un fondo que no sirve da 400: `FUNDS_DISABLED` (fondos apagados y fondo distinto de General) · `FUND_INVALID` (no existe) · `FUND_INACTIVE` · `FUND_NOT_AT_CLOSING` (el fondo no se aparta en el cierre) · `FUND_MP_NOT_ENABLED` (reserva en fondo sin `reserveMp`). Al **corregir**, un fondo que el retiro ya tenía se conserva aunque ya no cumpla.
- **Outbox** (`CASH_SESSION_CLOSE`): nunca rechaza por fondos; un `fundId` ausente, borrado, inactivo, fuera del cierre o con fondos apagados se **reasigna a General**; una reserva MP que no sirve cae en General.
- Un retiro de **General con distribuciones** no se puede borrar, bajar de lo ya repartido ni pasar a otro fondo: 409 `FUND_DISTRIBUTED`.
- `CloseSessionResponse.fundWarnings` y `CashSessionDetail.fundWarnings` (corrección): saldos que el cierre o la corrección dejaron en negativo (normalmente `[]`).
- Las reservas MP cargadas desde el admin (§9.6) **no** forman parte del cierre: no figuran en `CashClosing.mpReserves` y una corrección no las toca.

### 9.6 Distribución y reservas MP (F2.2) — `FONDOS_GESTIONAR`
Se reparte lo retirado sin dividir (un `WITHDRAWAL` del fondo General de una caja `CLOSED`), solo en efectivo, entre otros fondos. Nunca recalcula una caja.

| Método y ruta | Permiso | Request → Response |
|---|---|---|
| `GET /api/cash-funds/distributions?sourceMovementId=` | `FONDOS_VER` | → DistributionResult |
| `POST /api/cash-funds/distributions` | `FONDOS_GESTIONAR` | `{sourceMovementId, items:[{fundId, amount}]}` → **201** DistributionResult |
| `PUT /api/cash-funds/distributions/{groupId}` | `FONDOS_GESTIONAR` | `{fundId, amount}` → DistributionResult (cambia monto y/o destino del par) |
| `DELETE /api/cash-funds/distributions/{groupId}` | `FONDOS_GESTIONAR` | → DistributionResult (quita el par y su gasto) |
| `POST /api/cash-funds/{id}/mp-reserves` | `FONDOS_GESTIONAR` | `{sessionId, amount}` → **201** AdminMpReserve |
| `DELETE /api/cash-funds/mp-reserves/{movementId}` | `FONDOS_GESTIONAR` | → `{fundWarnings: FundWarning[]}` |

```ts
DistributionResult = { sourceMovementId, sessionId, amount: number /*del retiro*/, distributed: number,
  undistributed: number /*amount − distributed*/,
  groups: [{ groupId, fundId, fundName, amount, occurredOn, expenseId: string|null, createdAt, createdBy, createdByName }],
                       /* todos los pares del retiro, los más viejos primero */
  fundWarnings: FundWarning[] }
AdminMpReserve = { movementId, fundId, fundName, sessionId, amount, occurredOn, expenseId: string|null, createdAt,
  fundWarnings: FundWarning[] }
```
- Por cada ítem se crea el par `DISTRIBUTION_OUT` (−, en General) / `DISTRIBUTION_IN` (+, en el destino) con el mismo `groupId`, `sourceMovementId`, `sessionId` y `occurredOn` = fecha contable del cierre del retiro. Si el destino es de **gasto** se crea su gasto (importe del par, medio Efectivo, sin `cashSessionId`, fechado con el cierre, colgado del movimiento `DISTRIBUTION_IN`); el de dinero guardado no genera gasto. Cambiar el destino en el `PUT` rehace la entrada y su gasto conservando el `groupId`.
- La suma de los ítems no puede superar lo no distribuido del retiro (el mismo cálculo que `undistributed` del asiento). Se bloquea el retiro (`FOR UPDATE`): dos distribuciones simultáneas no se pasan del total. Se puede distribuir con «Usar fondos» apagado.
- **Reserva MP del admin**: `SET_ASIDE` `MP` en un fondo con `reserveMp`, fechado con el cierre de `sessionId`, más su gasto (medio Mercado Pago) si el fondo es de gasto. Queda marcada (`FundMovement.adminReserve=true`, `reason` interno `ADMIN_MP_RESERVE`) y una corrección del cierre no la borra. `DELETE` solo deshace reservas del admin (y su gasto).
- Errores: 400 por campo `sourceMovementId` (`FUND_SOURCE_REQUIRED`), `items` (`FUND_DISTRIBUTION_ITEMS_REQUIRED`), `items[i].amount` / `amount` (`FUND_AMOUNT_INVALID`), `items[i].fundId` / `fundId` (`FUND_INVALID` · `FUND_INACTIVE` · `FUND_DISTRIBUTION_TO_GENERAL`), `sessionId` (`FUND_SESSION_REQUIRED`); 400 `FUND_SOURCE_INVALID` (el origen no es un retiro de General) · `FUND_MP_NOT_ENABLED` · `FUND_INACTIVE` (reserva); 404 `CASH_MOVEMENT_NOT_FOUND` · `FUND_DISTRIBUTION_NOT_FOUND` · `FUND_NOT_FOUND` · `CASH_SESSION_NOT_FOUND` · `FUND_MOVEMENT_NOT_FOUND` (la reserva no existe o no es una reserva MP); 409 `FUND_DISTRIBUTION_EXCEEDS` · `CASH_SESSION_NOT_CLOSED` · `FUND_RESERVE_FROM_CLOSING` (es una reserva del cierre: se corrige desde el cierre).
- `fundWarnings`: deshacer o bajar una distribución/reserva cuyo destino ya gastó ese dinero deja el saldo en negativo; no bloquea.

### 9.7 Gasto contra un fondo (F2.3)
- `POST /api/expenses` (`GASTOS_CREAR`) acepta `fundDraw?: { fundId, medium: FundMedium, amount }`. Exige `FONDOS_USAR` (403 `FUND_PERMISSION_REQUIRED`). `amount` es lo que se toma del fondo (≤ total del gasto); **solo el resto (`amount_total − fundDraw.amount`) se crea como `Expense` normal** (con la atribución de caja de siempre) y el fondo registra un `DRAW_EXPENSE` con `billTotal` = total de la boleta. Con resto 0 **no se crea ningún gasto**: la respuesta trae `id: null`, `amount: 0`, `cashSessionId: null`. El fondo tiene que ser de gasto, activo y con el mismo tipo que el gasto (`type`; el gasto queda con el `expense_type` del fondo). Puede dejar el saldo en negativo (no bloquea).
- Respuesta (`ExpenseResponse`, §4 más): suma
```ts
fundDraw: { fundId, name, medium, amount /*tomado del fondo*/, billTotal /*total de la boleta*/,
            balanceAfter: number, warning: FundWarning|null } | null,
fundWarnings: FundWarning[]      // [] salvo que el alta deje un saldo en negativo
```
  En el listado `GET /api/expenses` cada gasto con pago desde fondo trae `fundDraw` (con el saldo **actual** del fondo, no el de ese momento); el resto, `null`.
- Errores 400 por campo: `fundDraw.fundId` (`FUND_INVALID` · `FUND_INACTIVE` · `FUND_NOT_ALLOWED_FOR_EXPENSE` · `FUND_TYPE_MISMATCH`), `fundDraw.medium` (`FUND_MEDIUM_REQUIRED` · `FUND_MP_NOT_ENABLED`), `fundDraw.amount` (`FUND_DRAW_AMOUNT_INVALID` · `FUND_DRAW_EXCEEDS_TOTAL`). 403 `FUND_PERMISSION_REQUIRED`.
- Un gasto con pago desde fondo no se edita ni se borra desde Gastos (`PUT/PATCH/DELETE`, también por lote): 409 `EXPENSE_FROM_FUND`. Un gasto que generó un fondo (apartado o distribución) tampoco: 409 `EXPENSE_MANAGED_BY_FUND` («se corrige desde Fondos»).
- **`GET /api/expenses/fund-draws?startDate&endDate&fundId&limit&before`** (`GASTOS_VER`; `startDate`/`endDate` `AAAA-MM-DD` sobre la fecha contable, `before` ISO, `limit` default 50 tope 500) → renglones «Pagado desde el fondo X», más nuevos primero:
```ts
FundDrawEntry = { id, date: 'YYYY-MM-DD', createdAt, fundId, fundName, medium, amount: number /*tomado del fondo, positivo*/,
  billTotal: number, description: string|null, type: string /*tipo de gasto del fondo*/,
  expenseId: string|null /*el gasto del resto; null si el fondo pagó todo*/, userId: string|null, userName: string|null }
```
  Es la única huella de un gasto pagado por completo desde un fondo. Fecha inválida → 400 `DATE_INVALID` (campo).

### 9.8 Asientos
- `LedgerRow.withdrawals` pasa a `{ fundId, fundKind, name, amount }[]` (una parte por fondo del total «Retiros»; `HOME` ya no es un `kind` sino el fondo Casa) y se agrega `undistributed: number` = retiros a General de esos cierres menos sus `DISTRIBUTION_OUT` (0 si no hubo). El total `totals` también lo trae. El CSV de `/api/cash-ledger/export` suma la columna «Sin distribuir».
- Los gastos de fondo **no** aparecen en la columna de gastos del asiento (no llevan `cashSessionId`): se ven en «Retiros» por fondo.

### 9.9 Compras con fondo (F2.4)
- `POST /api/purchases` y `POST /api/purchases/preview` (`COMPRAS_CREAR`), y `PUT /api/purchases/{id}/payment`: cada renglón de `payments` acepta `fundId?`: `{paymentMethodId, amount, fundId?}`. Un renglón con `fundId` sale del saldo de ese fondo y crea un `DRAW_PURCHASE` negativo con `purchaseId` y `billTotal`. El medio del saldo sale del medio de pago del renglón: Efectivo → `CASH`, Mercado Pago → `MP`; otro medio → 400 `FUND_MEDIUM_NOT_SUPPORTED`. Solo fondos de **dinero guardado** activos (General incluido). No hay doble conteo: el dinero guardado nunca fue gasto. La vista previa no persiste nada. Des-pagar (`DELETE .../payment`) o corregir el pago devuelve el saldo al fondo.
- Exige `FONDOS_USAR` (403 `FUND_PERMISSION_REQUIRED`; también para corregir o des-pagar una compra que ya tiene pagos desde fondo).
- `PurchasePayment` (respuesta) suma `fundId: string|null` y `fundName: string|null`.
- `PurchaseResponse` suma:
```ts
fundBalances: [{ fundId, name, medium, balanceAfter }]   // saldo resultante de cada (fondo, medio) que paga la compra; [] si no hubo fondo
fundWarnings: FundWarning[]                              // los que quedaron en negativo; [] si ninguno. No viene en el listado (GET /api/purchases)
```
  En la vista previa `balanceAfter` descuenta lo que se pagaría. `GET /api/purchases/{id}` trae saldos **actuales**.
- Errores 400 por campo `payments[i].fundId` (`FUND_INVALID` · `FUND_INACTIVE` · `FUND_NOT_ALLOWED_FOR_PURCHASE` · `FUND_MEDIUM_NOT_SUPPORTED` · `FUND_MP_NOT_ENABLED`) y `payments` (`FUND_AND_CASH_REGISTER`: un fondo no se combina con `moneySource=CASH_REGISTER` ni `cashAllocations`). `FUND_MP_NOT_ENABLED` en General solo si ya tiene movimientos MP. 403 `FUND_PERMISSION_REQUIRED`.

### 9.10 Permisos, filtros y errores
- **Permisos** (módulo «Fondos», solo `omero-admin`; el operador no recibe ninguno): `FONDOS_VER` (SCREEN: pantalla Fondos, saldos, movimientos, GET de distribuciones) · `FONDOS_GESTIONAR` (ACTION: distribuir, reservar en MP, definir saldo) · `FONDOS_USAR` (ACTION: gastos y compras contra un fondo). Configurar fondos sigue bajo `CONFIG_NEGOCIO_EDITAR`. Hay que espejarlos en `permissions.ts` de admin y POS.
- **`DeviceScopeFilter` (scope `pos`)**: solo `GET /api/cash-funds` (lectura de la lista, para cerrar la caja). Todo lo demás de fondos (balances, movements, distributions, balance, mp-reserves, `GET /api/expenses/fund-draws`) queda fuera de la lista blanca: 403 `SCOPE_FORBIDDEN`. Actualizar `allowlist.contract.test.ts` del POS (sale `/api/cash-set-aside-rules`, entra `/api/cash-funds`).
- **`SubscriptionAccessFilter` (solo lectura por suscripción)**: siguen permitidos `GET /api/cash-funds`, `/api/cash-funds/balances`, `/api/cash-funds/*/movements`, `/api/cash-funds/distributions` y `/api/expenses/fund-draws`; las escrituras dan 402.
- **Códigos de error de fondos** (los de campo van en `errors`): 400 `FUNDS_DISABLED` · `FUND_INVALID` · `FUND_INACTIVE` · `FUND_NOT_AT_CLOSING` · `FUND_MP_NOT_ENABLED` · `FUND_SOURCE_INVALID` · `FUND_DISTRIBUTION_TO_GENERAL` · `FUND_DISTRIBUTION_ITEMS_REQUIRED` · `FUND_SOURCE_REQUIRED` · `FUND_SESSION_REQUIRED` · `FUND_AMOUNT_INVALID` · `FUND_MEDIUM_REQUIRED` · `FUND_BALANCE_INVALID` · `FUND_NOTE_INVALID` · `FUND_DRAW_AMOUNT_INVALID` · `FUND_DRAW_EXCEEDS_TOTAL` · `FUND_TYPE_MISMATCH` · `FUND_NOT_ALLOWED_FOR_EXPENSE` · `FUND_NOT_ALLOWED_FOR_PURCHASE` · `FUND_MEDIUM_NOT_SUPPORTED` · `FUND_AND_CASH_REGISTER` · `DATE_INVALID` · los de configuración de §9.2 — 403 `FUND_PERMISSION_REQUIRED` — 404 `FUND_NOT_FOUND` · `FUND_DISTRIBUTION_NOT_FOUND` · `FUND_MOVEMENT_NOT_FOUND` · `CASH_MOVEMENT_NOT_FOUND` — 409 `FUND_DISTRIBUTED` · `FUND_DISTRIBUTION_EXCEEDS` · `FUND_SYSTEM_PROTECTED` · `FUND_RESERVE_FROM_CLOSING` · `CASH_SESSION_NOT_CLOSED` · `EXPENSE_FROM_FUND` · `EXPENSE_MANAGED_BY_FUND`.
- Config: `cash_funds_enabled` (boolean, default `false`, auto-provisionada).
