# Contrato de API: Apertura y cierre de caja

> **Fuente de verdad** para backend, POS y admin. Si algo no alcanza o está mal, NO se cambia por las propias:
> se reporta al TL y él actualiza este archivo. Complementa `functional-spec.md` (R1–R13) y `technical-spec.md`;
> donde difieran, **manda este contrato**.
> Fecha: 2026-11-28.

## 0. Cambios respecto del spec (el código base cambió desde que se escribió)
- Base: `feature/redisenio-altas-compras` (incluye develop). Backend **Spring Boot 4.1.3 / Java 25** (Jackson 3, Hibernate 7).
- Migración: **V52** (`V52__cash_register.sql`), no V43. Donde el spec/plan diga V43, leer V52.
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
| WithdrawalKind | `HOME` `SET_ASIDE` |
| ReviewStatus | `NONE` `PENDING` `REVIEWED` |
| ReviewTrigger | `SHORTAGE` `SURPLUS` |
| SetAsideScope | `BUSINESS` `CATEGORY` |
| SetAsideBase | `SALE_TOTAL` `COST` `PERCENT_OF_SALE` |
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
  paymentMethodId?: string|null, withdrawalKind?: WithdrawalKind, setAsideRuleId?: string,
  suggestedAmount?: number, businessId?: string /*solo EXPENSE*/, purchaseId?: string /*solo PURCHASE: vincula compra existente*/ }
  // PURCHASE y WITHDRAWAL son siempre efectivo. EXPENSE puede tener otro medio. Todos quedan phase=CLOSING.

CloseSessionRequest = { clientId, countedCash /*>=0*/, posExpectedCash: number|null, closedAt,
  movements: MovementInput[], cashierNote?: string /*<=500*/ }

CorrectClosingRequest = { reason /*obligatorio*/, countedCash, openingAmount?: number,
  movements: MovementInput[] /*reemplaza TODOS los movimientos CLOSING*/ }

Movement = { id, type, phase, amount, description, paymentMethodId: string|null, paymentMethodName: string|null,
  group: PaymentGroup, withdrawalKind: WithdrawalKind|null, setAsideRuleId: string|null, setAsideName: string|null,
  suggestedAmount: number|null, expenseId: string|null, businessId: string|null, purchaseId: string|null, createdAt }

MethodAmount = { paymentMethodId: string|null, name, group: PaymentGroup, color: string|null, amount }

SetAsideSuggestion = { ruleId, name, scope, base, percent: number|null, showInSummary,
  saleTotal, costTotal, suggestedAmount }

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
  setAsides: SetAsideSuggestion[] }     // solo reglas activas

BreakdownLine = { concept: BreakdownConcept, paymentMethodId: string|null, group, name, amount }

CashClosing = { sessionId, countedCash, expectedCash, posExpectedCash: number|null, difference, cashierNote: string|null,
  openingAmount, salesTotal, salesCash, salesTransfer, salesCredit, salesOther,
  expensesCash, expensesTransfer, expensesCredit, expensesOther,
  creditCollectionsCash, creditCollectionsTotal, purchasesCash, withdrawalsTotal, remaining, blindCount: boolean,
  reviewStatus, reviewTrigger: ReviewTrigger|null, thresholdApplied: number|null, reviewNote: string|null,
  reviewedByName: string|null, reviewedAt: string|null, closedByName: string|null,
  breakdown: BreakdownLine[], movements: Movement[] }
  // LEGACY_DAILY (cerradas sin arqueo): status CLOSED y countedCash/expectedCash/difference/remaining = null
  // (también en CashSessionListItem.closing: tipar esos campos como number|null)

CloseSessionResponse = { session: CashSession, closing: CashClosing, duplicate: boolean }

CashSessionListItem = { session: CashSession, closing: null | { countedCash, difference, salesTotal, remaining,
  cashierNote, reviewStatus, reviewTrigger, thresholdApplied, reviewNote, reviewedByName, reviewedAt } }

CashSessionDetail = { session, controlEnabled, summary: CashSummary /*calculado en vivo, expectedCash visible*/,
  closing: CashClosing|null, audit: [{ id, changedByName, changedAt, reason, before: object, after: object }] }

SetAsideRule = { id, name, scope, businessId: string|null, categoryId: string|null, targetName: string,
  base, percent: number|null, showInSummary: boolean, active: boolean, sortOrder: number }
SetAsideRuleRequest = SetAsideRule sin id ni targetName.  percent obligatorio (>0, <=100) solo si base=PERCENT_OF_SALE.
  // scope=CATEGORY: el request manda businessId=null y categoryId; la respuesta informa el businessId de esa categoría.

Terminal = { terminalKey, terminalKind, label, deviceId: string|null, currentSession: CashSession|null,
  pendingClosings: CashSession[], openTooLong: boolean, lastActivityAt: string,
  otherOpenSessions: [{ session: CashSession, openTooLong: boolean }] /* §6 septies */ }

UnallocatedPurchase = { movementId, sessionId, sessionOpenedAt, accountingDate: string|null, userName,
  terminalLabel, description, amount, allocated, available }

LedgerRow = { date, groupKey: string|null, groupLabel: string|null, sessionIds: string[], closingsCount,
  openingAmount: number|null, salesTotal, salesCash, salesTransfer, salesCredit, salesOther,
  expensesCash, expensesTransfer, expensesCredit, expensesOther, creditCollectionsCash, creditCollectionsTotal,
  purchasesCash, withdrawalsTotal, withdrawals: [{ kind: WithdrawalKind, ruleId: string|null, name, amount }],
  remaining: number|null, difference, breakdown: BreakdownLine[] }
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
| `GET /api/cash-set-aside-rules` | `CAJAS_VER`, `POS_CAJA_CERRAR` o `CONFIG_NEGOCIO_VER` | SetAsideRule[] por sortOrder | ok |
| `POST /api/cash-set-aside-rules` · `PUT/DELETE /{id}` | `CONFIG_NEGOCIO_EDITAR` | SetAsideRuleRequest → SetAsideRule; DELETE 204 (si está usada en movimientos: se desactiva) | ok |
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

- Suscripción en solo lectura: los `GET` de `/api/cash-ledger*`, `/api/cash-sessions*`, `/api/cash-set-aside-rules` y `/api/terminals` siguen permitidos (es historial).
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
- Apartado cuyo negocio/categoría se borró: `targetName` = "(eliminado)" y no sugiere monto (0).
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
`CASH_CONTROL_DISABLED` 409 · `CASH_SESSION_NOT_FOUND` 404 · `CASH_SESSION_CONFLICT` 409 (id usado por otra terminal/usuario) · `CASH_SESSION_NOT_CLOSING` 409 · `CASH_CLOSING_PENDING` 409 · `CASH_REMAINING_NEGATIVE` 400 · `CASH_REVIEW_NOT_PENDING` 409 · `CASH_REVIEW_NOTE_REQUIRED` 400 · `CASH_CORRECTION_REASON_REQUIRED` 400 · `CASH_ALLOCATION_EXCEEDS` 409 · `CASH_MOVEMENT_NOT_FOUND` 404 · `CASH_SOURCE_REQUIRED` 400 · `CASH_SET_ASIDE_RULE_INVALID` 400 · `CASH_TERMINAL_NOT_RENAMABLE` 409 · `CASH_EXPENSE_MANAGED_BY_CLOSING` 409.

## 8. Permisos, configuración y scope POS
- Permisos: `POS_CAJA_ABRIR`, `POS_CAJA_CERRAR` (módulo "Caja (POS)", ACTION; admin y operador) · `CAJAS_VER` (SCREEN), `CAJAS_REVISAR`, `CAJAS_CORREGIR` (ACTION; módulo "Cajas"; solo admin).
- Config (`GET/PUT /api/business/config`): `cash_control_enabled`=false · `cash_show_expected`=true · `cash_difference_check_enabled`=false · `cash_shortage_threshold`="" · `cash_surplus_threshold`="" · `cash_open_warning_hours`=24 · `cash_home_label`="Casa". Tipo `number`: vacío permitido o número >= 0.
- `DeviceScopeFilter` scope `pos` suma: `POST /api/cash-sessions`, `GET /api/cash-sessions/current`, `GET /api/cash-sessions/*/summary`, `POST /api/cash-sessions/*/closing/start`, `POST /api/cash-sessions/*/closing`, `GET /api/cash-set-aside-rules`.
