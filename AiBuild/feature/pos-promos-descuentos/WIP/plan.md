# Plan de tareas: Promos por combos completos, ítem de promo eliminable y descuentos por negocio/categoría

## Metadata
- **Fecha:** 2026-11-28
- **Rama:** `feature/pos-promos-descuentos` (las 3 apps, worktrees desde `origin/develop`)
- **Tipo:** feature
- **Tests requeridos:** sí (unit + integración)
- **Total de tareas:** 25
- **Grupos paralelizables:** backend, motor del POS y admin avanzan en paralelo tras el setup; la UI del POS espera al motor y el admin espera al contrato del backend.

## Resumen ejecutivo
Se arranca por el contrato: migración V52, entidades y DTOs del backend, junto con el fixture compartido `promo-cases.json`, que es la fuente de verdad de las reglas en las 3 apps. En paralelo se construye el motor puro `web/src/lib/pricing/` del POS (promos con modo `ALL_UNITS`/`FULL_SETS` y escalones, exclusiones por huella, descuentos encadenados y tramos). Sobre ese motor se rehacen los hooks y la UI del carrito, el modal de descuentos, las teclas `P` y `/` y el payload. El backend agrega `/api/discounts`, la validación liviana (`DISCOUNT_MISMATCH`, nunca rechaza) y `CreditMath` con `listPrice`. El admin suma el switch de combos completos y la pantalla de Descuentos. Se entrega un PR por app, en orden backend → POS → admin, y las promos existentes no cambian (`ALL_UNITS`).

## Fases y tareas


### Fase 0: Setup

- [ ] **T001** · `todas` — Preparar worktrees y ramas
  - Detalle: En las 3 apps: `git fetch origin`, worktree `wt/ppd-be`, `wt/ppd-el`, `wt/ppd-om` con rama `feature/pos-promos-descuentos` desde `origin/develop`. Copiar `AiBuild/feature/pos-promos-descuentos/WIP` al worktree de electron. Verificar que develop ya trae promociones-v2 (V49–V51, `lib/promotions/tiers.ts`).
  - Listo cuando: Los 3 worktrees existen en la rama nueva, `mvn -q verify` (backend), `npm --prefix web run check` (POS) y `npm run check` (admin) pasan en verde antes de tocar código.
  - Depende de: nada
  - Archivos: `omeroShop/wt/*`
  - Complejidad: S
- [ ] **T002** · `omero-backend` — Migración V52 (número a confirmar)
  - Detalle: Confirmar el próximo número libre contra develop y `feature/caja-apertura-cierre`. Crear `V52__discounts_and_promo_apply_mode.sql` según la spec técnica: `promotions.apply_mode`, `discounts`, `discount_businesses`, `discount_categories`, `sale_items.list_price`, `sale_item_discounts` e índices. Tipos de id/FK copiados de `promotions` y `sale_items`.
  - Listo cuando: Flyway migra limpio sobre una base con datos de develop (test de integración de arranque) y las promos existentes quedan con `apply_mode = 'ALL_UNITS'`.
  - Depende de: T001
  - Archivos: `src/main/resources/db/migration/V52__discounts_and_promo_apply_mode.sql`
  - Complejidad: S
- [ ] **T003** · `todas` — Extender el fixture compartido `promo-cases.json`
  - Detalle: Agregar casos: FULL_SETS VOLUME (2/3/4 panchos), escalones 2…8 (tabla de la spec), ASSOCIATION y VOLUME_ASSOCIATION con precios mezclados (más baratas primero), exclusión + re-evaluación por huella, descuentos (alcance por negocio/categoría/subcategoría, combinables/no, 10+5=14,5 %, KG, `fixedTotal`, precio libre, crédito). Formato: entrada (carrito, promos, descuentos, selección) → filas, segmentos y total esperados. Copiar idéntico a los 3 repos y agregar un test que compare el hash entre copias (en cada repo contra un `promo-cases.sha256` versionado).
  - Listo cuando: El JSON valida contra su schema en los 3 repos y el test de hash pasa en los 3.
  - Depende de: T001
  - En paralelo con: T002
  - Archivos: `web/src/lib/__fixtures__/promo-cases.json (electron)`, `src/lib/__fixtures__/promo-cases.json (omero)`, `src/test/resources/promo-cases.json (backend)`
  - Complejidad: M

### Fase 1: Base

- [ ] **T004** · `omero-backend` — Entidades y repositorios
  - Detalle: `PromotionApplyMode` + `Promotion.applyMode`; `Discount` (@TenantId, ManyToMany a Business y Category), `SaleItemDiscount`, `SaleItem.listPrice` + `discounts` (cascade, orden por position); `DiscountRepository` con `findAllByTenantOrderBySortOrder` y fetch join de negocios/categorías (sin N+1); `ReviewReasons.DISCOUNT_MISMATCH`.
  - Listo cuando: El contexto JPA levanta en el test de integración base y un round-trip guarda y lee un `Discount` con 2 negocios y 2 categorías en una sola query (verificado con el contador de statements de Hibernate).
  - Depende de: T002
  - Archivos: `model/Discount.java`, `model/SaleItemDiscount.java`, `model/PromotionApplyMode.java`, `model/Promotion.java`, `model/SaleItem.java`, `model/ReviewReasons.java`, `repository/DiscountRepository.java`
  - Complejidad: M
- [ ] **T005** · `omero-backend` — DTOs y contratos
  - Detalle: `DiscountRequestDto` (Bean Validation: nombre ≤120, 0<percent≤100 con 2 decimales, alcance no vacío), `DiscountResponseDto` (con `effectiveCategoryIds`), `DiscountStatusDto`, `DiscountOrderDto`; `applyMode` en `PromotionRequestDto`/`PromotionResponseDto` (opcional, default ALL_UNITS); `SaleItemRequestDto` + `listPrice` y `discounts: List<SaleItemDiscountDto>` (opcionales). Lo mismo en el DTO de la venta offline.
  - Listo cuando: Tests de serialización: un payload viejo (sin campos nuevos) deserializa igual que hoy y uno nuevo mapea todos los campos.
  - Depende de: T004
  - Archivos: `dto/Discount*.java`, `dto/SaleItemRequestDto.java`, `dto/SaleItemDiscountDto.java`, `dto/Promotion*Dto.java`
  - Complejidad: S
- [ ] **T006** · `omero-electron` — Tipos del motor de precios y dinero en centavos
  - Detalle: Crear `web/src/lib/pricing/types.ts` (PricingInput, Bucket, Allocation, Segment, AdjustmentRow, PricedCart, DiscountLike, PromotionLike con applyMode) y `money.ts` (toCents/fromCents/roundCents, sin floats acumulados). Tipos de `Discount` en `app/pos/types`.
  - Listo cuando: `npm --prefix web run typecheck` pasa; `money.test.ts` cubre redondeo half-up y negativos al 100 %.
  - Depende de: T001
  - En paralelo con: T004, T005
  - Archivos: `web/src/lib/pricing/types.ts`, `web/src/lib/pricing/money.ts`
  - Complejidad: S

### Fase 2: Núcleo

- [ ] **T007** · `omero-backend` — DiscountService + resolución de alcance
  - Detalle: CRUD, cambio de estado, reordenamiento (`sort_order`) y `effectiveCategoryIds` = categorías de los negocios + elegidas + descendientes (recorrido del árbol cargado una vez por request). Validar que los ids de negocio/categoría pertenezcan al tenant → 400 `DISCOUNT_SCOPE_INVALID`. Publicar el evento que invalida el ETag de descuentos; suscribirse también a cambios de categorías y negocios.
  - Listo cuando: Tests unitarios de `effectiveCategoryIds` (negocio, subcategorías de 3 niveles, categoría en dos fuentes sin duplicar) al 100 % de ramas.
  - Depende de: T005
  - En paralelo con: T008
  - Archivos: `service/DiscountService.java`
  - Complejidad: M
- [ ] **T008** · `omero-backend` — SaleService: tramos, listPrice y SaleDiscountValidator
  - Detalle: Persistir `listPrice` y `sale_item_discounts` (online y offline). `SaleDiscountValidator` puro: existencia (o snapshot si fue borrado), % coincide, categoría en alcance, `|total − esperado| ≤ 0,01 × n`. Carga de descuentos referenciados en una sola query (`findAllById`). Si falla: guardar y sumar `DISCOUNT_MISMATCH`. Nunca rechazar.
  - Listo cuando: Tests unitarios del validador al 100 % de ramas; una venta vieja (sin campos nuevos) se guarda idéntica a hoy.
  - Depende de: T005
  - En paralelo con: T007, T009
  - Archivos: `service/SaleService.java`, `service/SaleDiscountValidator.java`
  - Complejidad: L
- [ ] **T009** · `omero-backend` — CreditMath con listPrice y ajustes vigentes
  - Detalle: `adjustmentsStillValid(item)`: promo ACTIVE (vigencia horaria no cuenta) y cada descuento existe, ACTIVE y `appliesToCredit`. `base` según las 3 ramas de la spec técnica (listPrice válido / inválido / null = fórmula actual). Cargar estados sin N+1 al listar deudas de un cliente.
  - Listo cuando: Tests de CreditMath: promo activa (deuda con promo), promo pausada (lista vigente), descuento borrado, suba de precio, venta vieja sin listPrice sin cambios.
  - Depende de: T004
  - En paralelo con: T007, T008
  - Archivos: `service/CreditMath.java`, `service/CreditService.java`
  - Complejidad: M
- [ ] **T010** · `omero-electron` — Motor: expand + promos (estrategias y modos)
  - Detalle: `expand.ts` (KG fuera de promos), `promotions/volume.ts` (ALL_UNITS con `pickTier`; FULL_SETS greedy escalón mayor→menor), `association.ts` (slots por variantGroupTag; FULL_SETS = min de combos por slot, más baratas primero dentro del slot), `volumeAssociation.ts` (FULL_SETS: unidades más baratas primero, desempate por orden de carga). Reusar `isPromotionActiveNow`. Una unidad, una promo; gana la primera.
  - Listo cuando: Todos los casos de promos de `promo-cases.json` pasan; ALL_UNITS reproduce exactamente el resultado del `applyPromotions` actual (test de regresión contra los casos viejos).
  - Depende de: T003, T006
  - Archivos: `web/src/lib/pricing/expand.ts`, `web/src/lib/pricing/promotions/*`
  - Complejidad: L
- [ ] **T011** · `omero-electron` — Motor: exclusiones, descuentos, segmentos, filas y `price()`
  - Detalle: `exclusions.ts` (huella por código), `discounts.ts` (alcance por `effectiveCategoryIds`, combinabilidad, encadenado, KG/`fixedTotal` sobre el total, precio libre fuera, crédito filtra `!appliesToCredit` y devuelve `droppedDiscounts`), `segments.ts` (agrupar allocations iguales), `rows.ts` (importes derivados de los segmentos), `index.ts` → `price(input)`.
  - Listo cuando: Todos los casos de `promo-cases.json` pasan; propiedad: Σ segment.total == total para 1000 carritos aleatorios (generador propio con semilla fija, sin dependencias nuevas); cobertura de `lib/pricing/**` ≥ 90 %.
  - Depende de: T010
  - Archivos: `web/src/lib/pricing/exclusions.ts`, `web/src/lib/pricing/discounts.ts`, `web/src/lib/pricing/segments.ts`, `web/src/lib/pricing/rows.ts`, `web/src/lib/pricing/index.ts`
  - Complejidad: L
- [ ] **T012** · `omero` — promoMath con applyMode (vista previa del admin)
  - Detalle: `src/lib/promoMath.ts` usa el modo para "Así queda en el ticket" y el resumen (paga/ahorra/ganancia). Reusar la lógica del fixture; no portar el motor entero, solo el cálculo de una promo.
  - Listo cuando: `promoMath.test.ts` pasa con los casos FULL_SETS y escalones del fixture.
  - Depende de: T003
  - En paralelo con: T010, T011
  - Archivos: `src/lib/promoMath.ts`, `src/lib/promoMath.test.ts`
  - Complejidad: M

### Fase 3: Integración

- [ ] **T013** · `omero-backend` — DiscountController + applyMode en PromotionController
  - Detalle: `/api/discounts` (GET con ETag vía `CachedResponses`, POST, PUT, PATCH status, PUT order, DELETE) con `PERM_DESCUENTOS_VER` / `PERM_DESCUENTOS_GESTIONAR`. Alta de los permisos en el catálogo de permisos y asignación por default (VER al rol cajero, GESTIONAR al dueño/admin). `applyMode` expuesto en promociones.
  - Listo cuando: Tests de integración (Testcontainers): CRUD, 403 sin permiso, 304 con If-None-Match, ETag cambia al editar un descuento y al mover una categoría de negocio.
  - Depende de: T007
  - Archivos: `controller/DiscountController.java`, `controller/PromotionController.java`, `config/permisos (catálogo)`
  - Complejidad: M
- [ ] **T014** · `omero-electron` — Caché SQLite y allowlist del recurso discounts
  - Detalle: Migración SQLite nueva (tabla `discounts (id, json)`), ruta `{kind:'discounts'}` en `types.ts`/`snapshot.ts`/`catalog-proxy.ts`/`sqlite-store.ts` (replace/get, ETag), allowlist de `GET /api/discounts` para la sesión de dispositivo, espejo de `DESCUENTOS_VER`/`DESCUENTOS_GESTIONAR` en `shared/permissions.ts`.
  - Listo cuando: Tests de `migrations`, `sqlite-store`, `catalog-proxy.integration` y `allowlist.contract` pasan con el recurso nuevo; offline devuelve la última lista.
  - Depende de: T006
  - En paralelo con: T010, T011
  - Archivos: `web/src/lib/catalog/*`, `web/src/lib/device/allowlist*`, `web/src/shared/permissions.ts`
  - Complejidad: M
- [ ] **T015** · `omero-electron` — Hooks: useDiscounts, usePromotions y useCart sobre el motor
  - Detalle: `useDiscounts` (GET, ACTIVE, por sortOrder). `usePromotions` queda solo como loader (borrar `applyPromotions`/`detectApplicablePromotions`, migrar sus tests al motor). `useCart`: estado `removedPromos`, `selectedDiscountIds`, `isCreditSale`; expone `rows`, `segments`, `total`, `removePromotion`, `addDiscount`, `removeDiscount`, `getCheckout()` con `droppedDiscounts`; limpia selección/exclusiones en `clearCart` y al cobrar. `useMemo` con todas las dependencias + `scheduleTick`.
  - Listo cuando: `useCart.test.ts` actualizado y en verde (agregar, quitar promo, re-evaluar por cantidad, agregar/quitar descuento, crédito quita descuentos).
  - Depende de: T011, T014
  - Archivos: `web/src/app/pos/hooks/useDiscounts.ts`, `web/src/app/pos/hooks/usePromotions.ts`, `web/src/app/pos/hooks/useCart.ts`, `web/src/app/pos/types/index.ts`
  - Complejidad: L
- [ ] **T016** · `omero-electron` — Carrito: filas de promo/descuento y borrado por índice
  - Detalle: `CartList`/`CartItem` renderizan `AdjustmentRow` (verde, importe negativo, `N ×` en combos, "sin productos alcanzados" en $0). Productos siempre a precio de lista. `DeleteModal` + `page.tsx`: la numeración incluye ajustes; borrar PROMO → `removePromotion`, DISCOUNT → `removeDiscount`.
  - Listo cuando: Tests de componente: se ven las filas del Flujo 1 y 3 de la spec; borrar la fila de promo deja el total en $8000 (Flujo 2).
  - Depende de: T015
  - En paralelo con: T017, T018
  - Archivos: `web/src/app/pos/components/cart/*`, `web/src/app/pos/components/modals/DeleteModal.tsx`, `web/src/app/pos/page.tsx`
  - Complejidad: M
- [ ] **T017** · `omero-electron` — DiscountsModal y teclas P y /
  - Detalle: `DiscountsModal` (lista numerada, input de varios dígitos, Enter agrega, Esc cierra, agregados deshabilitados). `page.tsx`: `p`/`P` → productos, `/` → descuentos, el ruteo por modal abierto antes (peso conserva `/`). `KeyP` en `useKeyboard.web.ts`/`.legacy.ts`. `KeyboardGuide`: `P Productos`, `/ Descuentos`.
  - Listo cuando: Tests: `/` abre descuentos, `1`+Enter agrega, `12`+Enter elige el 12.º, `P` abre productos, `/` en el panel de peso sigue cambiando pestaña (`weightFlow.test.tsx` en verde).
  - Depende de: T015
  - En paralelo con: T016, T018
  - Archivos: `web/src/app/pos/components/modals/DiscountsModal.tsx`, `web/src/app/pos/page.tsx`, `web/src/app/pos/hooks/useKeyboard.*.ts`, `web/src/app/pos/components/keyboard/KeyboardGuide.tsx`
  - Complejidad: M
- [ ] **T018** · `omero-electron` — Fix del buscador de productos
  - Detalle: `page.tsx` renderiza `ProductsModal` solo si `isOpen`, así `internalSearch` se desmonta al cerrar (Esc, elegir producto, click afuera).
  - Listo cuando: Test: escribir "pan", cerrar y reabrir con `P` → buscador vacío y lista completa (Flujo 4).
  - Depende de: T001
  - En paralelo con: T010, T011, T014
  - Archivos: `web/src/app/pos/page.tsx`, `web/src/app/pos/components/modals/ProductsModal.tsx`
  - Complejidad: S
- [ ] **T019** · `omero-electron` — Payload de venta por tramos + crédito en el cobro
  - Detalle: `buildSalePayload` arma `items` desde `segments` con `listPrice` y `discounts[]` (la agregación `000` no cambia). `PaymentModal`: al elegir Crédito (o mixto) pasa `isCreditSale`, se recalcula y se notifica qué descuentos se quitaron antes de confirmar. Verificar que outbox y `stock-adjust` suman bien por producto con tramos.
  - Listo cuando: Tests: Σ items.total == total mostrado; 3 panchos FULL_SETS → 2 tramos; queso con descuento lleva listPrice y discounts; venta a crédito sin el descuento no aplicable; `outbox.integration` y `stock-adjust` en verde.
  - Depende de: T015
  - En paralelo con: T016, T017
  - Archivos: `web/src/app/pos/hooks/useSales.ts`, `web/src/app/pos/components/modals/PaymentModal.tsx`, `web/src/lib/outbox/*`
  - Complejidad: M
- [ ] **T020** · `omero` — Admin: switch "Solo combos completos" en el editor de promos
  - Detalle: En el paso Productos y precios (Por cantidad) y en Cuándo aplica (resto), switch con ayuda ("3 panchos → 1 combo + 1 a precio normal"). `promotionsApi.ts` manda/lee `applyMode`. La vista previa usa `promoMath` (T012).
  - Listo cuando: `promoFormLogic.test.ts` y `promotionsApi.test.ts` en verde con applyMode; promo existente abre en ALL_UNITS.
  - Depende de: T012, T013
  - En paralelo con: T021
  - Archivos: `src/app/admin/promotions/editor/**`, `src/lib/promotionsApi.ts`
  - Complejidad: M
- [ ] **T021** · `omero` — Admin: pantalla de Descuentos
  - Detalle: `src/app/admin/discounts/` (lista con índice del POS, nombre, %, alcance, chips de combinabilidad, estado, reordenar con flechas; formulario con nombre, %, buscadores multi de negocios y categorías, 3 switches explicados, vista previa con un ejemplo), `src/lib/discountsApi.ts` (+test), entrada de menú bajo Promociones, gating por `DESCUENTOS_VER`/`GESTIONAR`. Misma estética que promociones-v2.
  - Listo cuando: Tests de `discountsApi` y de la lógica del formulario (validaciones: % entre 0,01 y 100, alcance obligatorio); crear/pausar/reordenar funciona contra el backend local.
  - Depende de: T013
  - En paralelo con: T020
  - Archivos: `src/app/admin/discounts/**`, `src/lib/discountsApi.ts`, `menú admin`
  - Complejidad: L

### Fase 4: Calidad

- [ ] **T022** · `omero-backend` — Integración de ventas, descuentos y crédito
  - Detalle: Testcontainers: venta online y offline con descuentos (persisten `list_price` y `sale_item_discounts`); descuento con % distinto → `DISCOUNT_MISMATCH` y la venta se guarda; descuento borrado entre venta offline y subida → se acepta el snapshot; cobro de fiado con descuento activo, pausado y borrado; estadísticas de promo cuentan solo las unidades en promo.
  - Listo cuando: `mvn verify` en verde con los tests nuevos.
  - Depende de: T008, T009, T013
  - Archivos: `src/test/java/com/omero/integration/Discount*Test.java`, `…/SaleDiscount*Test.java`, `…/CreditDiscount*Test.java`
  - Complejidad: L
- [ ] **T023** · `omero-electron` — Flujo integral del POS + benchmark
  - Detalle: Test tipo `weightFlow.test.tsx`: cargar panchos y queso, quitar promo, `/` + `1`, cobrar y verificar el payload exacto de la spec (Flujos 1–4). Benchmark vitest no bloqueante: `price()` con 100 líneas × 50 promos < 5 ms.
  - Listo cuando: `npm --prefix web run check` en verde (umbral 85 %, `lib/pricing/**` ≥ 90 %); benchmark reporta < 5 ms.
  - Depende de: T016, T017, T018, T019
  - En paralelo con: T022
  - Archivos: `web/src/app/pos/__tests__/promosDiscountsFlow.test.tsx`, `web/src/lib/pricing/price.bench.ts`
  - Complejidad: M
- [ ] **T024** · `todas` — Prueba manual cruzada (backend + POS desktop + admin)
  - Detalle: Con backend local: crear "10% Fiambrería" y una promo FULL_SETS en el admin; en el POS desktop recorrer los 4 flujos online y offline (cortar el backend, cobrar, reconectar), y un fiado con descuento que después se pausa.
  - Listo cuando: Checklist de los criterios de aceptación de la spec funcional tildado, con capturas en el PR.
  - Depende de: T020, T021, T022, T023
  - Archivos: `—`
  - Complejidad: M

### Fase 5: Cierre

- [ ] **T025** · `todas` — Guías de usuario, docs y PRs
  - Detalle: Guía `descuentos` y actualización de `promociones` (modo combos completos) en el admin, como exige el CLAUDE.md. Actualizar CLAUDE.md de electron (motor `lib/pricing`, teclas P y /) y del backend (descuentos, validador, CreditMath). Logs: `info` al crear venta con descuentos (cantidad y monto), `warn` en `DISCOUNT_MISMATCH`. Un PR por app hacia develop: backend primero.
  - Listo cuando: 3 PR abiertos hacia develop con descripción, checklist de aceptación y orden de merge (backend → POS → admin).
  - Depende de: T024
  - Archivos: `CLAUDE.md (x3)`, `src/app/admin/guides/*`
  - Complejidad: S

## Mapa de dependencias
```
T001 ─┬─ T002 → T004 → T005 ─┬─ T007 → T013 ─┬─ T020 (+T012)
      │                │     ├─ T008 ────────┤   T021
      │                └─ T009 ──────────────┴─ T022
      ├─ T003 ─┬─ T010 → T011 ─┐
      │        └─ T012         ├─ T015 ─┬─ T016 ─┐
      ├─ T006 ─┬─ T010         │        ├─ T017 ─┼─ T023 ─┐
      │        └─ T014 ────────┘        └─ T019 ─┘        ├─ T024 → T025
      └─ T018 ──────────────────────────────────── T023   │
                                     T020, T021, T022 ─────┘
```

## Grupos paralelizables
- **Grupo A** (tras T001): T002, T003, T006 y T018.
- **Grupo B**: backend (T004 → T005 → T007/T008/T009) en paralelo con el motor del POS (T010 → T011) y T014.
- **Grupo C** (tras T011 + T014): T015; después T016, T017 y T019 en paralelo.
- **Grupo D** (tras T013 y T012): T020 y T021 en paralelo, mientras corre T022.
- **Grupo E**: T023 y T022 en paralelo → T024 → T025.

## Riesgos y mitigaciones
| Riesgo | Probabilidad | Mitigación |
|---|---|---|
| Regresión en las promos actuales (cliente en producción) | Media | `ALL_UNITS` por default y test de regresión del motor contra los casos viejos de `promo-cases.json` (T010). |
| Choque de número de migración con caja-apertura-cierre | Media | Confirmar el número en T002 y renombrar antes de mergear si el otro PR entra primero. |
| Diferencias de redondeo entre lo que se ve y lo que se guarda | Media | Centavos enteros e importes de ajuste derivados de los tramos; test de propiedad Σ tramos == total (T011, T019). |
| Divergencia de reglas entre POS, admin y backend | Media | Fixture único con hash verificado en los 3 repos (T003). |
| Refactor grande de `useCart`/`usePromotions` rompe flujos existentes (peso, crédito, `*`) | Alta | Motor primero con tests, hooks después; `weightFlow` y `creditFlow` deben seguir en verde (T015–T019). |
| Ventas offline con descuentos borrados antes de sincronizar | Baja | Snapshot de nombre y % en el payload; el validador acepta el snapshot (T008, T022). |
| ETag de descuentos desactualizado al mover categorías de negocio | Baja | Invalidar también en eventos de categorías y negocios (T007, T013). |

## Resumen de complejidad
| Tarea | Tamaño | Motivo |
|---|---|---|
| T001 | S | Preparar worktrees y ramas — acotada, un archivo o config |
| T002 | S | Migración V52 (número a confirmar) — acotada, un archivo o config |
| T003 | M | Extender el fixture compartido `promo-cases.json` — varios archivos, lógica moderada |
| T004 | M | Entidades y repositorios — varios archivos, lógica moderada |
| T005 | S | DTOs y contratos — acotada, un archivo o config |
| T006 | S | Tipos del motor de precios y dinero en centavos — acotada, un archivo o config |
| T007 | M | DiscountService + resolución de alcance — varios archivos, lógica moderada |
| T008 | L | SaleService: tramos, listPrice y SaleDiscountValidator — lógica central o refactor con alto impacto |
| T009 | M | CreditMath con listPrice y ajustes vigentes — varios archivos, lógica moderada |
| T010 | L | Motor: expand + promos (estrategias y modos) — lógica central o refactor con alto impacto |
| T011 | L | Motor: exclusiones, descuentos, segmentos, filas y `price()` — lógica central o refactor con alto impacto |
| T012 | M | promoMath con applyMode (vista previa del admin) — varios archivos, lógica moderada |
| T013 | M | DiscountController + applyMode en PromotionController — varios archivos, lógica moderada |
| T014 | M | Caché SQLite y allowlist del recurso discounts — varios archivos, lógica moderada |
| T015 | L | Hooks: useDiscounts, usePromotions y useCart sobre el motor — lógica central o refactor con alto impacto |
| T016 | M | Carrito: filas de promo/descuento y borrado por índice — varios archivos, lógica moderada |
| T017 | M | DiscountsModal y teclas P y / — varios archivos, lógica moderada |
| T018 | S | Fix del buscador de productos — acotada, un archivo o config |
| T019 | M | Payload de venta por tramos + crédito en el cobro — varios archivos, lógica moderada |
| T020 | M | Admin: switch "Solo combos completos" en el editor de promos — varios archivos, lógica moderada |
| T021 | L | Admin: pantalla de Descuentos — lógica central o refactor con alto impacto |
| T022 | L | Integración de ventas, descuentos y crédito — lógica central o refactor con alto impacto |
| T023 | M | Flujo integral del POS + benchmark — varios archivos, lógica moderada |
| T024 | M | Prueba manual cruzada (backend + POS desktop + admin) — varios archivos, lógica moderada |
| T025 | S | Guías de usuario, docs y PRs — acotada, un archivo o config |

**Totales:** 6 S · 13 M · 6 L. Estimación orientativa: 6 a 8 días de trabajo con agentes en paralelo, contando revisión.
