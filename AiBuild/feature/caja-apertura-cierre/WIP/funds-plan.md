# Plan de tareas — Fondos

Fuente: `funds-addendum.md` (funcional) y `funds-technical-addendum.md` (técnico). Mismo PR de caja. Sin commits hasta que Avelino declare versión final. Tamaños: S/M/L.

## Fase 1 — Backend A (el POS ya puede cerrar con fondos)
- **F1.1 (M)** Migración `V55__cash_funds.sql`: `cash_funds` (rename + columnas), `cash_movements` (fund_id/fund_name, sin `withdrawal_kind`), `fund_movements`, `expenses.cost_nature/fund_movement_id`, `purchase_payments.fund_id`, clave `cash_funds_enabled`, permisos `FONDOS_*`, siembra General/Casa y relleno. Test `CashFundMigrationTest` + `FlywayMigrationTest`.
- **F1.2 (M)** Modelo y repositorios: `CashFund` (+ enums), `FundMovement`, ajustes a `CashMovement`; `Permission.java`, `RoleSeeds`; H2 (`LocalSchemaMigrator`, limpieza de `AdminService`).
- **F1.3 (M)** `CashFundService`/`Controller` (`/api/cash-funds`, reemplaza reglas), `ensureDefaults`, validaciones, `initialCash/initialMp`. `DeviceScopeFilter` y `SubscriptionAccessFilter`.
- **F1.4 (L)** `CashFundCalculator` + consulta `sessionItemsByCategoryAndGroup` + fixture `fund-suggestion-cases.json`; `CashSummaryService` (`funds`, `fundsEnabled`).
- **F1.5 (L)** Cierre con fondos: `MovementInput.fundId`, `mpReserves`, `FundLedgerWriter` (saldo + gasto de fondo), `CashMovementWriter`, `CashClosingService`, `CashCorrectionService` (rehacer/borrar), `CashOutboxService` (reasignar a General), `FUND_DISTRIBUTED`.
- **F1.6 (M)** Asientos: `LedgerWithdrawal` por fondo, `undistributed`, CSV; exclusión de gastos de fondo en backfill/D7/`AutomaticExpenses`.

## Fase 2 — Backend B
- **F2.1 (M)** `FundBalanceService` + `GET balances/movements`; **Definir saldo** (`POST /{id}/balance`).
- **F2.2 (L)** Distribución (`FundDistributionService`, par OUT/IN, gasto con fecha del cierre, PUT/DELETE, concurrencia) y reservas MP.
- **F2.3 (L)** Gasto contra fondo en `ExpenseService` (`fundDraw`, resto como gasto, `fundWarnings`, `EXPENSE_FROM_FUND`).
- **F2.4 (M)** Compras con fondo (`purchase_payments.fund_id`, solo guardados, vista previa, incompatibilidad con `moneySource`).
- **F2.5 (S)** Tests de permisos (`PermissionEnforcementTest`) y contrato de API (actualizar `api-contract.md`).

## Fase 3 — POS (`.wt/caja-pos`)
- **F3.1 (M)** Tipos, `cashApi`, caché de fondos en el catálogo, `permissions.ts`, `allowlist.contract.test.ts`.
- **F3.2 (L)** Sugerido offline en `summary.ts` + fixture compartido; `cashMath` sin cambios.
- **F3.3 (L)** Paso de retiros del cierre: filas por fondo (efectivo + MP), retiro General sin dividir, cierre ciego, borrador (`draftStore`), tests (`closingWizard`, `cashClosingFlow`).
- **F3.4 (M)** Outbox: `fundId` y `mpReserves` en el cierre, compatibilidad con retiros sin fondo.

## Fase 4 — Admin (`.wt/caja-admin`)
- **F4.1 (M)** Tipos, `cashRulesApi` → fondos, `permissions.ts`, fixtures.
- **F4.2 (L)** Configuración → Caja: sección Fondos (modal con todos los campos, saldo inicial) + interruptor «Usar fondos».
- **F4.3 (L)** Pantalla Caja → Fondos: saldos, movimientos, **Definir saldo**, reserva MP.
- **F4.4 (L)** Asientos: distribuir, «sin distribuir», CSV; `CorrectClosingModal`/`SessionFigures` con fondos.
- **F4.5 (M)** Gastos: bloque de fondo (disponible, tomar del fondo, resto) + renglones «Pagado desde el fondo».
- **F4.6 (M)** Compras: fondo por renglón de pago y aviso de saldo.

## Fase 5 — Verificación
- **F5.1 (M)** Suites completas (backend, admin con `tsc`, POS `npm --prefix web run check`).
- **F5.2 (M)** Prueba manual local: cierre con fondos → distribución → gasto desde fondo → compra desde fondo → definir saldo; con y sin «Usar fondos»; POS sin conexión.
- **F5.3 (S)** Actualizar `CLAUDE.md` de los tres repos y la memoria del proyecto.

Dependencias: F1.* antes que cualquier otra fase; F2.* y F3.* pueden ir en paralelo tras F1.5; F4.* tras F2.*.
