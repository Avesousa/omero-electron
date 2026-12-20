# Adendo técnico — Fondos

> Estado: **borrador para revisión** (2026-12-11). Complementa `funds-addendum.md` (funcional). Reemplaza el diseño de apartados (`cash_set_aside_rules`) de `technical-spec.md` y `api-contract.md`.
> Se construye dentro de `feature/caja-apertura-cierre` (backend #93 · admin #119 · POS #45). Orden de despliegue sin cambios: backend → admin → POS.

## 1. Hallazgos que condicionan el diseño

1. **Las cifras de caja leen los gastos por `expenses.cash_session_id`** (`CashFiguresReader`): todo gasto con id de caja y que no nazca de un movimiento de cierre resta del efectivo esperado. El gasto que genera un fondo **no puede llevar `cash_session_id`**: el retiro ya descontó esa plata del cajón. Es el mismo tratamiento que los gastos automáticos por medio de pago.
2. **El backfill y la caja automática diaria (D7) atribuyen a una caja los gastos sin caja** (`CashBackfillJob`, `CashAttributionService`, heurística `AutomaticExpenses`). Los gastos de fondo se deben **excluir** por una marca explícita (`expenses.fund_movement_id IS NOT NULL`), no por heurística de descripción.
3. **Los gastos se suman en muchos lugares** (dashboard, stats, liquidez, reportes). Para no tocar todas esas consultas, **el gasto de un fondo se guarda por su monto real y no se parte**: el monto que se paga con plata de un fondo nunca es una fila de `expenses` (ver §5).
4. **`expenses.type` es un texto libre** (el admin muestra tal cual los tipos que no conoce, como «Impuestos en las ventas»). La «categoría por fondo» es simplemente un valor de `type`: no hace falta una tabla de categorías.
5. **`cash_movements.amount > 0` y todo `WITHDRAWAL` resta del restante.** La parte en Mercado Pago de un fondo no sale del cajón, así que **no puede ser un `cash_movements`**: vive solo en el libro de fondos.
6. **Hay copias de la matemática del sugerido** en backend (`CashSetAsideCalculator`) y POS (`web/src/lib/cash/summary.ts`, que también corre sin conexión). Se comparten casos en un fixture nuevo igual que `cash-cases.json`.

## 2. Modelo de datos — migración `V55__cash_funds.sql`

(Próxima versión libre tras `V54`; revisar `develop` al empezar. Hoy el último es `V54`.)

### 2.1 `cash_funds` (reemplaza `cash_set_aside_rules`)
`ALTER TABLE cash_set_aside_rules RENAME TO cash_funds` conserva ids y referencias. Se agregan:

| Columna | Detalle |
|---|---|
| `kind` | `EXPENSE` \| `SAVINGS` NOT NULL. Existentes → `SAVINGS`. |
| `system_key` | `GENERAL` \| `HOME` o NULL. Único parcial `(tenant_id, system_key)`. General y Casa no se borran; General no se edita. |
| `cost_nature` | `FIXED` \| `VARIABLE`, solo `EXPENSE` (CHECK). |
| `expense_type` | VARCHAR(80): valor de `expenses.type` de sus gastos. Por defecto el nombre. Solo `EXPENSE`. |
| `scope` | pasa a admitir `GLOBAL` además de `BUSINESS`/`CATEGORY` (CHECK actualizado; `business_id`/`category_id` coherentes). |
| `base` | CHECK nuevo: `SALE_TOTAL`, `COST`, `PERCENT_OF_SALE`, `FIXED_AMOUNT`, `FREE`. |
| `fixed_amount` | NUMERIC(14,2), obligatorio con `FIXED_AMOUNT`. |
| `collected_basis` | `ALL` \| `CASH_ONLY` \| `BY_METHOD`. Default `ALL`. |
| `reserve_mp` | boolean. Default false. |
| `at_closing` | boolean. Default true (los apartados actuales se ven en el cierre). |

Se siembran por tenant los fondos de sistema **General** (`kind=SAVINGS`, `system_key=GENERAL`, nombre «Retiro») y **Casa** (`SAVINGS`, `HOME`, nombre = `cash_home_label`). `ensureDefaults()` los repone para tenants nuevos (patrón de `PaymentMethodService.ensureDefaults`). Un fondo con movimientos no se borra: se desactiva (como hoy las reglas).

### 2.2 `cash_movements`
- `set_aside_rule_id` → `fund_id`, `set_aside_name` → `fund_name` (snapshot del nombre). FK a `cash_funds`.
- Se **elimina `withdrawal_kind`** y sus dos CHECK; se reemplazan por `CHECK ((type = 'WITHDRAWAL') = (fund_id IS NOT NULL))`.
- Relleno: los `HOME` pasan al fondo Casa de su tenant; los `SET_ASIDE` conservan su regla (ya es un fondo `SAVINGS`).
- Un `WITHDRAWAL` es siempre **efectivo que sale del cajón** y siempre tiene fondo. `suggested_amount` se conserva.

### 2.3 `fund_movements` (libro de fondos, nuevo)
`id UUID` · `tenant_id` · `fund_id` · `medium` `CASH|MP` · `amount NUMERIC(14,2)` con signo y distinto de 0 · `kind` · `occurred_on DATE` (fecha contable del cierre, no la de la carga) · `session_id` NULL · `cash_movement_id` NULL (el retiro en efectivo que lo originó) · `source_movement_id` NULL (en distribuciones: el retiro de General que se reparte) · `group_id` NULL (par saliente/entrante de una distribución) · `expense_id` NULL · `purchase_id` NULL · `bill_total` NULL (total de la boleta en un pago desde el fondo) · `reason` VARCHAR(255) · `created_at`, `created_by`.

`kind`:
| kind | signo | origen |
|---|---|---|
| `SET_ASIDE` | + | cierre (efectivo o MP) o reserva MP desde el admin |
| `DISTRIBUTION_OUT` | − (en General) | distribución |
| `DISTRIBUTION_IN` | + (en el destino) | distribución |
| `DRAW_EXPENSE` | − | gasto cargado contra el fondo |
| `DRAW_PURCHASE` | − | compra pagada desde el fondo |
| `ADJUSTMENT` | ± | «Definir saldo» (saldo inicial o corrección), nota opcional |

**Saldo = suma de `amount` por (fondo, medio)**. No hay columna de saldo: una sola fuente de verdad. Índices `(tenant_id, fund_id, medium)`, `(tenant_id, cash_movement_id)`, `(tenant_id, source_movement_id)`, `(tenant_id, expense_id)`. Relleno: cada `cash_movements` `WITHDRAWAL` existente genera su `SET_ASIDE` en efectivo (los fondos migrados son `SAVINGS`: sin gasto).

### 2.4 Otras tablas
- `expenses`: `cost_nature` VARCHAR(10) NULL (FIXED/VARIABLE; solo lo llenan los gastos de fondo, ver §7) y `fund_movement_id UUID` NULL (marca de gasto de fondo; sin FK, el gasto se borra junto con su movimiento desde `FundLedgerWriter`).
- `purchase_payments`: `fund_id UUID` NULL (FK). Un renglón de pago puede salir de un fondo.
- `business_config_key`: `cash_funds_enabled` (boolean, default `false`, `auto_provision`).
- Permisos (§8) y su siembra para roles existentes.

## 3. Reglas de negocio en el backend

### 3.1 Cierre (`CashClosingService` / `CashMovementWriter`)
- `MovementInput` pierde `withdrawalKind`/`setAsideRuleId` y gana **`fundId`** (obligatorio en `WITHDRAWAL`). `CloseSessionRequest` y `CorrectClosingRequest` ganan **`mpReserves: [{id, fundId, amount, suggestedAmount?}]`**: reservas en Mercado Pago, no mueven el cajón. Cada `id` lo genera el POS (idempotencia, igual que los movimientos).
- Sin fondos habilitados (`cash_funds_enabled=false`) o con `fundId` ausente: el retiro va al fondo **General**. Online, un `fundId` distinto de General con fondos apagados → 400 `FUNDS_DISABLED`; por la **outbox nunca se rechaza** (se reasigna a General), como el resto del sync de caja.
- `CashMovementWriter.writeWithdrawal` valida el fondo (existe, activo, `at_closing`), toma `fund_name` y delega en **`FundLedgerWriter`**, que dentro de la misma transacción:
  1. crea el `SET_ASIDE` `CASH` (`cash_movement_id`),
  2. si el fondo es `EXPENSE`, crea el gasto (§7),
  3. con `mpReserves`, crea los `SET_ASIDE` `MP` (y su gasto si es `EXPENSE`; solo si `reserve_mp`, si no 400 `FUND_MP_NOT_ENABLED`).
- Corrección del admin y baja de un retiro: `update`/`delete` rehacen o borran el `SET_ASIDE`, su gasto y los `mpReserves`. Un retiro de **General con distribuciones** no puede borrarse ni bajar del total ya distribuido: 409 `FUND_DISTRIBUTED` (misma idea que `CASH_ALLOCATION_EXCEEDS`).
- **Cifras**: `withdrawalsTotal` y el restante no cambian (suman `WITHDRAWAL` en efectivo). La diferencia de caja tampoco. Distribuir o gastar contra un fondo **nunca recalcula** una caja.

### 3.2 Sugerido (`CashFundCalculator`, reemplaza `CashSetAsideCalculator`)
Entrada: caja (`sessionId`), fondos activos con `at_closing`. Salida por fondo: `{cashSuggested, mpSuggested, saleTotal, costTotal, saleCash, saleMp, remainingToday}`.
- **Cobro por medio.** Para repartir según cómo se cobró hace falta saber cuánto de cada línea se pagó en efectivo y cuánto en Mercado Pago. Una venta tiene pagos por medio (`sale_payments`) y no por línea, así que **se reparte proporcional**: la parte de cada línea es `total línea × (efectivo neto de vuelto de la venta ÷ total de la venta)`, y lo mismo para Mercado Pago. El crédito (`CREDIT`) y los otros medios no cuentan como cobrados. Nueva consulta `ReportAggregationRepository.sessionItemsByCategoryAndGroup` (HQL con `GROUP BY` negocio, categoría y grupo de medio), una por caja sin importar cuántos fondos haya.
- **Base.** `SALE_TOTAL`, `COST` y `PERCENT_OF_SALE` como hoy, ahora sobre el cobrado que indique `collected_basis`: `ALL` (total de la base, todo en efectivo), `CASH_ONLY` (solo lo cobrado en efectivo), `BY_METHOD` (efectivo y Mercado Pago por separado). `FIXED_AMOUNT` sugiere el fijo menos lo ya apartado ese día contable en ese fondo (`SUM(SET_ASIDE)` por `occurred_on`), con piso 0. `FREE` no sugiere.
- Sin `reserve_mp`, `mpSuggested = 0` y la parte de Mercado Pago no se aparta.
- Redondeo `Amounts.money`, HALF_UP, como todo el módulo.

### 3.3 Distribución desde el admin (`FundDistributionService`)
- `POST /api/cash-funds/distributions {sourceMovementId, items:[{fundId, amount}]}` (solo efectivo; origen = un `WITHDRAWAL` del fondo General). La suma de `items` no puede superar lo no distribuido de ese retiro (409 `FUND_DISTRIBUTION_EXCEEDS`). Por cada ítem crea el par `DISTRIBUTION_OUT`/`DISTRIBUTION_IN` con el mismo `group_id`, `source_movement_id` y `occurred_on` del cierre, y el gasto si el destino es `EXPENSE` (§7). Destino General → 400.
- `PUT /api/cash-funds/distributions/{groupId}` y `DELETE`: reemplazan o quitan un par (y su gasto). Un movimiento distribuido no cambia la caja.
- Se bloquea el retiro origen (`FOR UPDATE`) para que dos distribuciones simultáneas no se pasen del total.
- `POST /api/cash-funds/{id}/mp-reserves {sessionId, amount}` (fondo con `reserve_mp`): `SET_ASIDE` `MP` + gasto si es `EXPENSE`, fechado con el cierre indicado.
- `POST /api/cash-funds/{id}/balance {medium, balance, note?}` (**Definir saldo**, `FONDOS_GESTIONAR`): el cliente envía el saldo real deseado; el servidor, con el fondo bloqueado (`FOR UPDATE`), calcula `delta = balance − saldo actual` y guarda un `ADJUSTMENT` por esa diferencia (si es 0 no hace nada y devuelve el saldo). **La nota es opcional**; queda quién y cuándo (`created_by`, `created_at`). No genera gasto, no lleva `cash_session_id` ni toca el efectivo de ninguna caja. Aplica a cualquier fondo, incluido General, y a fondos de gasto sin crear gasto. Con `reserve_mp` apagado, el medio `MP` → 400 `FUND_MP_NOT_ENABLED`. Respuesta: saldos nuevos del fondo. Idempotente por `requestId` opcional para evitar dobles envíos.
- Al crear un fondo (`POST /api/cash-funds`) se aceptan `initialCash` y `initialMp` opcionales, que se guardan como el mismo `ADJUSTMENT` con nota «Saldo inicial».

### 3.4 Gasto contra un fondo (`ExpenseService.create`)
- `ExpenseRequestDto` suma `fundDraw: {fundId, medium, amount}` (opcional; exige permiso `FONDOS_USAR`, 403 `FUND_PERMISSION_REQUIRED`). Solo fondos `EXPENSE` cuyo `expense_type` coincide con el `type` del gasto (400 `FUND_TYPE_MISMATCH`).
- Con `fundDraw`: `draw` sale del fondo (`DRAW_EXPENSE`, `bill_total` = total de la boleta) y **solo el resto (`total − draw`) se crea como `Expense`** normal (con la atribución de caja de siempre). Con resto 0 no se crea ningún `Expense`. `draw` ≤ total; puede superar el saldo (saldo negativo, §3.6).
- La respuesta devuelve `fundDraw {fundId, name, medium, amount, billTotal, balanceAfter, warning?}`.
- Gastos que ya tienen `fundDraw` no se editan por `PUT /api/expenses/{id}`: se corrige desde el fondo (409 `EXPENSE_FROM_FUND`).

### 3.5 Compras (`PurchaseService`, V52)
- `PurchasePaymentInput` suma `fundId`. Solo fondos `SAVINGS` activos, incluido General (400 `FUND_NOT_ALLOWED_FOR_PURCHASE` con un fondo de gasto). El **medio del saldo** sale del medio de pago del renglón: efectivo → `CASH`; Mercado Pago → `MP`; otros medios (personalizados) con fondo → 400 `FUND_MEDIUM_NOT_SUPPORTED`.
- Cada renglón con fondo crea un `DRAW_PURCHASE` negativo con `purchase_id`. No se combina con `moneySource=CASH_REGISTER` ni `cashAllocations` en la misma compra (400 `FUND_AND_CASH_REGISTER`): son dos formas distintas de decir de dónde salió el dinero.
- Como el fondo guardado nunca fue gasto, la compra se cuenta como hasta ahora: **no hay doble conteo**.
- Sin permiso `FONDOS_USAR`, 403 `FUND_PERMISSION_REQUIRED`. La vista previa no persiste nada y devuelve los avisos de saldo.

### 3.6 Saldos negativos
Nunca bloquean. Toda operación que deja un saldo (fondo, medio) en negativo devuelve en la respuesta `fundWarnings:[{fundId, name, medium, balanceAfter, overspent}]`, que el front muestra como «Gastaste $X de más de este fondo». El siguiente apartado va cubriendo el negativo. Lo que falte de un apartado diario no se arrastra.

### 3.7 Consultas y endpoints
- Fondos (config): `GET/POST/PUT/DELETE /api/cash-funds` (ver: `CAJAS_VER` o `FONDOS_VER`; editar: `CONFIG_NEGOCIO_EDITAR`; el POS lee con `POS_CAJA_CERRAR`). Reemplaza `/api/cash-set-aside-rules`.
- Saldos: `GET /api/cash-funds/balances` (`FONDOS_VER`) → por fondo `{cash, mp, total}` y total general; `GET /api/cash-funds/{id}/movements?limit&before`.
- Distribución, reservas MP y ajustes: `FONDOS_GESTIONAR`.
- **Resumen de caja** (`CashSummary`): `setAsides` pasa a `funds: [{fundId, name, kind, fundNature, reserveMp, base, collectedBasis, cashSuggested, mpSuggested, showInSummary}]` y se agrega `fundsEnabled`. Con fondos apagados `funds` viene vacío y el cierre usa solo el retiro General.
- **Asientos** (`CashLedgerService`): `LedgerWithdrawal` pasa de `(kind, ruleId, name, amount)` a `(fundId, fundKind, name, amount)`; las partes del total «Retiros» siguen siendo una por fondo. Cada fila suma `undistributed` (lo de General sin repartir). El CSV agrega esa columna. Los gastos de fondo **no** aparecen en la columna de gastos del asiento (no llevan `cash_session_id`); se ven en «Retiros» por fondo.
- `DeviceScopeFilter` (scope `pos`): cambia la ruta permitida de `GET /api/cash-set-aside-rules` a `GET /api/cash-funds`; actualizar `allowlist.contract.test.ts` del POS. `SubscriptionAccessFilter`: los `GET` de fondos quedan en solo lectura.

## 4. Offline y outbox (POS)
- El cierre (`CASH_SESSION_CLOSE`) y el que viaja por REST llevan `fundId` en cada retiro y `mpReserves`. Un POS con un retiro sin `fundId` (o con un fondo ya borrado) → se reasigna a General: **la outbox nunca rechaza un cierre por esto**.
- El POS cachea los fondos en el catálogo (`settings`), como hoy las reglas, y calcula los sugeridos sin conexión con la misma fórmula. Para la parte por medio usa los pagos de las ventas locales.
- **Fixture compartido** `fund-suggestion-cases.json` (backend `src/test/resources/`, POS `web/src/lib/cash/__fixtures__/`): casos con base, `collected_basis`, medios mezclados, vuelto, crédito, `FIXED_AMOUNT` con dos cierres el mismo día y `reserve_mp` apagado. El admin no calcula sugeridos.

## 5. Por qué el pago desde un fondo no es un `Expense`
Con el modelo elegido, una boleta de 300.000 pagada con 290.000 del fondo crea un `Expense` de 10.000 y un `DRAW_EXPENSE` de 290.000 que apuntan a la misma carga. Los reportes (liquidez, dashboard, stats) siguen sumando `expenses` sin cambios y no cuentan dos veces. La pantalla de Gastos muestra el total (10.000 + 290.000) usando el `fundDraw` de la respuesta. **Decisión a confirmar:** cuando el resto es 0 no queda fila en Gastos; el pago se ve en Fondos → movimientos y en la pantalla de Gastos como un renglón «Pagado desde el fondo X» (consulta de `DRAW_EXPENSE`).

## 6. Dónde se toca el código

**Backend** (`.wt/caja-backend`)
- Modelo: `CashSetAsideRule/Base/Scope`, `CashWithdrawalKind` → `CashFund`, `CashFundKind`, `CashFundBase`, `CashFundScope`, `FundMovement` (+ enums `FundMedium`, `FundMovementKind`); `CashMovement` (fund_id/fund_name).
- Servicios (`service/cash/`): `CashSetAsideRuleService`/`Calculator` → `CashFundService`/`CashFundCalculator`; nuevos `FundLedgerWriter`, `FundDistributionService`, `FundBalanceService`; cambios en `CashMovementWriter`, `CashClosingService`, `CashCorrectionService`, `CashSummaryService`, `CashViews`, `CashLedgerService`, `CashLedgerCsv`, `CashBackfillJob`/`CashBackfillWriter` (excluir gastos de fondo), `CashAttributionService`, `CashOutboxService`.
- `ExpenseService`, `PurchaseService` (y vista previa), `BulkPurchaseService` si acepta pagos.
- Repositorios: `CashFundRepository`, `FundMovementRepository`, `CashLedgerRepository.withdrawals`, `ReportAggregationRepository.sessionItemsByCategoryAndGroup`.
- Controladores: `CashFundController` (reemplaza `CashSetAsideRuleController`), `FundDistributionController`; `ExpenseController`/`PurchaseController` aceptan los campos nuevos.
- `Permission.java`, `RoleSeeds.java`, `DeviceScopeFilter`, `SubscriptionAccessFilter`, `LocalSchemaMigrator.migrateCashSchema` (H2: tablas por `ddl-auto`, columnas y claves a mano) y `AdminService.cleanupTransactionalData` (borrar `fund_movements`).

**Admin** (`.wt/caja-admin`)
- Configuración → Caja: `SetAsideRulesSection`/`SetAsideRuleModal`/`useSetAsideRules`/`cashRulesApi.ts` → **fondos** (tipo, fijo/variable, base, cobrado, reservar en MP, se aparta en el cierre) + interruptor «Usar fondos».
- Nueva pantalla **Caja → Fondos** (saldos efectivo/MP, total, movimientos, ajuste, reserva MP; `FONDOS_VER`).
- **Asientos:** acción «Distribuir» en el detalle de cada retiro de General (modal con reparto entre fondos), indicador «sin distribuir», columna en CSV; `lib/cashLedger.ts`, `LedgerRowDetail`, `LedgerCards`.
- **Gastos:** al elegir una categoría de fondo aparece el bloque de fondo (disponible, «tomar del fondo», resto) con el aviso de saldo; renglones «Pagado desde el fondo».
- **Compras:** selector de fondo por renglón de pago y aviso de saldo.
- `shared/types/cash.ts`, `lib/cashDetail.ts`, `CorrectClosingModal`, `SessionFigures`, `permissions.ts`, fixtures y tests.

**POS** (`.wt/caja-pos`)
- `closingWizard.ts`/`useClosingWizard.ts`/`CashClosingWizard.tsx`: el paso de retiros muestra una fila por fondo con `at_closing` (efectivo, y Mercado Pago si `reserve_mp`) más el retiro General sin dividir; en cierre ciego quedan vacías hasta bloquear el conteo.
- `lib/cash/{types,summary,cashApi,cashMath}.ts`, `draftStore.ts` (borrador del cierre con fondos), `outbox/cash-*.ts` (carga del cierre con `fundId` y `mpReserves`), `allowlist.contract.test.ts`, `permissions.ts`.

## 7. Gastos que nacen de un fondo
- Los crea siempre `FundLedgerWriter` (nunca el flujo de atribución de caja): `type = fund.expense_type`, `cost_nature = fund.cost_nature`, `business_id` del fondo si tiene, `payment_method_id` = Efectivo (parte en efectivo) o Mercado Pago (parte MP), `cash_session_id = NULL`, `fund_movement_id` = su movimiento, `created_at` = fecha contable del cierre.
- Quedan fuera del backfill, de D7 y de `AutomaticExpenses` por la marca `fund_movement_id`.
- El filtro `cashSessionIds` del dashboard los deja fuera (como a cualquier gasto sin caja). Limitación aceptada: en el detalle por caja se ven en «Retiros» por fondo, no en gastos.
- Si un gasto de fondo se borra a mano desde Gastos: 409 `EXPENSE_MANAGED_BY_FUND` (igual que `CASH_EXPENSE_MANAGED_BY_CLOSING`).
- La selección de «fijo/variable» al cargar un gasto manual **no** entra en este PR; la columna `cost_nature` queda lista para eso.

## 8. Permisos
Nuevos en `Permission.java` (módulo «Fondos»), espejados a mano en `permissions.ts` de admin y POS con sus tests de contrato:
- `FONDOS_VER` (SCREEN): pantalla Fondos y saldos.
- `FONDOS_GESTIONAR` (ACTION): distribuir, reservar en Mercado Pago, definir saldo.
- `FONDOS_USAR` (ACTION): cargar gastos y compras contra un fondo.
`omero-admin`: los tres; `omero-operador`: ninguno. La migración los siembra para roles existentes. Configurar fondos sigue bajo `CONFIG_NEGOCIO_EDITAR`.

## 9. Pruebas
- Backend (integración): `CashFundMigrationTest` (V55 sobre base con apartados y retiros HOME), `CashFundConfigTest`, `CashFundSuggestionTest` (+ fixture), `CashFundClosingTest` (retiro por fondo, MP, General, gasto del día, no resta efectivo dos veces, ciego, corrección, outbox sin `fundId`), `FundDistributionTest` (par, gasto con fecha del cierre, exceso, concurrencia), `FundExpenseDrawTest` (290.000 de 300.000, resto 0, saldo negativo, permiso, tipo distinto), `FundPurchaseTest` (solo guardados, medio, negativo, `moneySource` incompatible, vista previa), `FundBalanceTest` (incluye Definir saldo: sube, baja, 0, MP apagado, sin gasto ni efecto en cajas, saldo inicial al crear), `CashBackfillTest` ampliado (excluye gastos de fondo), `CashLedgerTest` (partes por fondo, sin distribuir), `PermissionEnforcementTest`, `DeviceScopeFilterTest`, `FlywayMigrationTest`, `LocalSchemaMigratorTest`. `CashMathTest` no cambia.
- Admin y POS: tests de pantalla y de librería por cada punto de §6, más el fixture compartido en el POS.

## 10. Fases de construcción (para el plan)
1. **Backend A:** migración V55, modelo, fondos (config + saldos), sugerido y su fixture, cierre y corrección con fondos, outbox, resumen, asientos. Hasta acá el POS ya puede cerrar con fondos.
2. **Backend B:** distribución, reservas MP, ajustes, gasto contra fondo, compras con fondo, permisos, backfill, H2.
3. **POS:** tipos y sugerido offline, cierre con fondos, borrador, outbox, allowlist.
4. **Admin:** configuración de fondos, pantalla Fondos, asientos (distribuir), gastos, compras.
5. Verificación manual punta a punta con el stack local (cierre → distribución → gasto desde fondo → compra desde fondo).

## 11. Decisiones (confirmadas por Avelino, 2026-12-11)
1. Una boleta (cualquier gasto que no sea una compra) pagada **solo** con plata del fondo no crea fila en `expenses` (§5); en Gastos se ve únicamente el movimiento «Pagado desde el fondo X».
2. Los gastos de fondo no llevan `cash_session_id` (§1.1, §7): en el detalle por caja no están en la columna de gastos.
3. «Fondos apagado» = todo el retiro cae en General. El rechazo online / reasignación por la outbox de un `fundId` distinto de General solo cubre un POS con la configuración desactualizada; no es el flujo normal.
4. Un fondo de gasto en Mercado Pago deja el gasto con medio Mercado Pago (grupo «Transferencia» en los reportes por medio).
5. **Definir saldo** (§3.3): acción para fijar el saldo real de un fondo y medio, sin justificar el dinero (nota opcional, sin gasto, sin tocar cajas), también al crear el fondo.
