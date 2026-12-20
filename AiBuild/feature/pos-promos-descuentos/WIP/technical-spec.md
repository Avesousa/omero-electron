# Technical Spec: Promos por combos completos, ítem de promo eliminable y descuentos por negocio/categoría

## Metadata
- **Fecha:** 2026-11-28
- **Rama:** `feature/pos-promos-descuentos` en las 3 apps, un worktree por app desde `origin/develop` actualizado (ya incluye promociones-v2: vigencia, escalones y cantidades de peso, V49–V51)
- **Basado en:** functional-spec.md
- **Repos:** omero-electron (POS), omero-backend, omero (admin)
- **Estado:** WIP

## Arquitectura y patrones

### Decisión: motor de precios puro en el POS + validación liviana en el backend
El cálculo de promos y descuentos sale de `usePromotions` (hook de React) a un **módulo puro** `web/src/lib/pricing/` sin React ni I/O. Los hooks quedan como cargadores de datos y estado de la venta. El backend sigue guardando lo que manda el POS, pero **valida** los descuentos y, si algo no cierra, guarda la venta igual y la marca para revisión (mismo mecanismo que las ventas offline).

**Por qué:**
- El POS tiene que calcular sin conexión (outbox + caché SQLite), así que el cálculo autoritativo vive en el POS, como hoy.
- Una función pura `price(cart, ctx) → PricedCart` se prueba con casos tabla, es determinística y se reusa en el admin (vista "Así queda en el ticket") y en el payload.
- Sigue el patrón del repo: `lib/promotions/tiers.ts`, `schedule.ts`, `lib/quantity.ts`, `CreditMath` (puras y testeadas).

**Alternativas descartadas:**
- Recalcular todo en el backend: duplica el motor en Java y no sirve offline.
- Seguir ampliando `usePromotions`: mezcla fetch, estado y reglas, y no se puede testear sin React.

### Patrones
- **Strategy por tipo de promo:** `VOLUME`, `ASSOCIATION(_VOLUME)` y `VOLUME_ASSOCIATION` implementan `allocate(buckets, promo, mode)`. El modo (`ALL_UNITS` / `FULL_SETS`) es un parámetro, no un tipo nuevo.
- **Pipeline:** `expand → promos → exclusiones → descuentos → segmentos → filas a mostrar`.
- **Estado derivado:** el carrito "crudo" (`rawCart`) + selección (`removedPromos`, `selectedDiscountIds`) son el único estado. Todo lo demás se deriva con `useMemo`.

## Motor de precios (omero-electron · `web/src/lib/pricing/`)

```
pricing/
├── types.ts          PricingInput, Bucket, Allocation, Segment, AdjustmentRow, PricedCart
├── money.ts          todo en centavos enteros (toCents / fromCents / roundCents)
├── expand.ts         CartItem[] → Bucket[] (una por línea; las KG nunca entran en promos)
├── promotions/
│   ├── volume.ts             VOLUME con escalones (ALL_UNITS: pickTier; FULL_SETS: greedy mayor → menor)
│   ├── association.ts        ASSOCIATION y ASSOCIATION_VOLUME (slots por variantGroupTag)
│   └── volumeAssociation.ts  VOLUME_ASSOCIATION (FULL_SETS: unidades más baratas primero)
├── exclusions.ts     promos quitadas por el cajero + huella de cantidades
├── discounts.ts      alcance, combinabilidad, encadenado de %
├── segments.ts       tramos de precio uniforme para el payload
├── rows.ts           filas del carrito (productos + promos + descuentos) y total
└── index.ts          price(input) → PricedCart
```

### Modelo
- **Bucket**: una línea del carrito con `{ lineId, code, qty, listPriceCents, saleUnit, categoryId, businessId, fixedTotalCents? }`.
- **Allocation**: un pedazo de bucket con `{ qty, unitCents, promotion?: {id, name}, discounts: AppliedDiscount[] }`. Una línea de 3 panchos en `FULL_SETS` queda en 2 allocations: `2 × 150000 (promo)` y `1 × 200000`.
- **Segment**: allocation lista para el payload (`unitPrice`, `total`, `listPrice`, `promotionId`, `discounts[]`, `stockQuantity`).
- **AdjustmentRow**: fila visible `{ kind: 'PROMO' | 'DISCOUNT', refId, label, count?, amountCents (negativo) }`.

### Reglas del pipeline
1. **Promos** (para buckets por unidad; reusa `isPromotionActiveNow` y `pickTier`). Cada unidad se asigna a lo sumo a una promo y gana la primera aplicable, como hoy.
   - `ALL_UNITS`: igual que hoy (escalón más alto alcanzado, para todas las unidades).
   - `FULL_SETS` VOLUME con escalones: `restante = qty`; se recorren los escalones de mayor a menor `minQuantity`; `sets = floor(restante / min)`, `restante -= sets × min`. El resto va a lista.
   - `FULL_SETS` ASSOCIATION: `combos = min(floor(qtySlot / minQ))` entre slots. Dentro de un slot con variantes, las unidades más baratas primero.
   - `FULL_SETS` VOLUME_ASSOCIATION: `combos = floor(Σqty / minTotal)`; se toman `combos × minTotal` unidades ordenadas por precio de lista ascendente (desempate: orden de carga).
   - Cantidad de la fila de promo = combos (`FULL_SETS`) o 1 (`ALL_UNITS`). Importe = Σ (lista − promo) × unidades.
2. **Exclusiones**: `removedPromos: Map<promotionId, fingerprint>`, donde `fingerprint` es la cantidad por código de los productos de esa promo al momento de quitarla. En cada cálculo, si la huella actual ≠ la guardada, la exclusión se descarta y la promo se vuelve a evaluar. Se limpia con `clearCart` y al cobrar.
3. **Descuentos**, en el orden de `selectedDiscountIds`, por allocation:
   - Fuera de alcance si `categoryId ∉ discount.effectiveCategoryIds` (el backend ya expande negocios y subcategorías).
   - Se saltea si hay promo y `!combinableWithPromotions`.
   - Se saltea si ya tiene descuentos y (`!nuevo.combinableWithDiscounts` o algún existente `!combinableWithDiscounts`).
   - Si es venta a crédito, los descuentos con `!appliesToCredit` se quitan de la selección antes de calcular (el hook avisa con una notificación).
   - Se aplica `unitCents = roundCents(unitCents × (1 − %/100))`. En líneas KG o con `fixedTotal`, el % va sobre el total de la línea y no sobre el precio unitario.
   - Las líneas de precio libre (`000-*`) nunca entran.
4. **Segmentos**: se agrupan allocations con mismo `(lineId, unitCents, promotionId, discounts)`. `total = unitCents × qty` (unidades) o el total redondeado (KG).
5. **Total y filas**: `total = Σ segment.total`. El importe de cada fila de ajuste **se deriva de los segmentos** (diferencia entre antes y después de cada paso), así la suma de lo que se ve siempre coincide con lo que se envía. No hace falta absorber restos.

### Rendimiento
- `O(líneas × promos)`, con buckets por línea (no por unidad): la expansión por unidad solo ocurre dentro de VOLUME_ASSOCIATION, ordenando como mucho `Σqty` de esa promo.
- `useMemo` sobre `(rawCart, promotions, discounts, removedPromos, selectedDiscountIds, scheduleTick, isCreditSale)`.
- Objetivo: < 5 ms con 100 líneas y 50 promos (test de benchmark en vitest, no bloqueante).

## Cambios en el POS (omero-electron · `web/`)

| Archivo | Cambio |
|---|---|
| `lib/pricing/**` | Nuevo motor (arriba). |
| `app/pos/hooks/usePromotions.ts` | Solo carga y filtra (`/api/promotions`). `applyPromotions` y `detectApplicablePromotions` se eliminan; se migran sus tests al motor. |
| `app/pos/hooks/useDiscounts.ts` | Nuevo: `GET /api/discounts`, solo los `ACTIVE`, ordenados por `sortOrder`. |
| `app/pos/hooks/useCart.ts` | Estado nuevo: `removedPromos`, `selectedDiscountIds`, `isCreditSale`. Expone `rows` (productos + ajustes), `segments`, `total`, `removePromotion(id)`, `addDiscount(id)`, `removeDiscount(id)`. `getCheckout()` devuelve `{ segments, total, droppedDiscounts }`. |
| `app/pos/types/index.ts` | `CartRow = ProductRow \| AdjustmentRow`. `CartItem.price` queda siempre como precio de lista. Se quitan `originalPrice`, `promotionId` y `promotionName` del ítem (pasan a segmentos y filas). |
| `components/cart/CartList.tsx` / `CartItem.tsx` | Render de filas de ajuste (verde, importe negativo, `N ×` cuando hay combos). Descuento sin productos alcanzados: `$0` + "sin productos alcanzados". |
| `components/modals/DeleteModal.tsx` + `page.tsx` | La numeración incluye las filas de ajuste. Borrar un PROMO llama a `removePromotion`; un DISCOUNT, a `removeDiscount`. |
| `components/modals/DiscountsModal.tsx` | Nuevo, mismo esqueleto que `ProductsModal`: lista numerada, input numérico de varios dígitos, `Enter` agrega, `Esc` cierra, ya agregados marcados y deshabilitados. |
| `components/modals/ProductsModal.tsx` | Fix: `page.tsx` lo renderiza solo si `isOpen` (`{productsModal.isOpen && <ProductsModal …/>}`), así `internalSearch` se desmonta al cerrar. `handleOpenProductsModal` sigue arrancando con `searchQuery: ''`. |
| `page.tsx` (`handleKeyPress`) | `p`/`P` → productos; `/` → descuentos. El ruteo por modal abierto queda antes, así el `/` del panel de peso no cambia. |
| `hooks/useKeyboard.web.ts` / `.legacy.ts` | Sumar `p`/`P` a las teclas permitidas (`KeyP`). |
| `components/keyboard/KeyboardGuide.tsx` | `P Productos`, `/ Descuentos`. |
| `hooks/useSales.ts` (`buildSalePayload`) | Arma `items` desde `segments`. Cada ítem suma `listPrice` y `discounts: [{ discountId, discountName, percent, amount }]`. La agregación de precio libre `000` no cambia. |
| `components/modals/PaymentModal.tsx` | Al elegir Crédito (también en pago mixto), `useCart` pasa a `isCreditSale` y se quitan los descuentos que no aplican a crédito, con aviso. |
| `lib/catalog/*` | Nuevo recurso `discounts`: migración SQLite (tabla `discounts (id, json)`), ruta `{ kind: 'discounts' }`, snapshot y ETag igual que `promotions`. |
| `lib/device/allowlist*` | Permitir `GET /api/discounts` a la sesión de dispositivo. |
| `shared/permissions.ts` | Espejo de `DESCUENTOS_VER` y `DESCUENTOS_GESTIONAR`. |

`stockQuantity` va por segmento: el outbox (`stock-adjust`) suma por producto, así que partir una línea en tramos no cambia el stock.

## Modelo de datos (omero-backend)

### Migración `V52__discounts_and_promo_apply_mode.sql`
Número a confirmar al empezar el build: develop llega hasta V51 y `feature/caja-apertura-cierre` puede tomar el siguiente.

```sql
-- 1) Modo de aplicación de la promo
ALTER TABLE promotions
    ADD COLUMN apply_mode VARCHAR(16) NOT NULL DEFAULT 'ALL_UNITS',
    ADD CONSTRAINT chk_promo_apply_mode CHECK (apply_mode IN ('ALL_UNITS', 'FULL_SETS'));

-- 2) Descuentos
CREATE TABLE discounts (
    id                          VARCHAR(36)  PRIMARY KEY,
    tenant_id                   UUID         NOT NULL,
    name                        VARCHAR(120) NOT NULL,
    percent                     NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
    combinable_with_promotions  BOOLEAN      NOT NULL DEFAULT FALSE,
    combinable_with_discounts   BOOLEAN      NOT NULL DEFAULT FALSE,
    applies_to_credit           BOOLEAN      NOT NULL DEFAULT TRUE,
    status                      VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED')),
    sort_order                  INTEGER      NOT NULL DEFAULT 0,
    created_at                  TIMESTAMPTZ  NOT NULL,
    updated_at                  TIMESTAMPTZ  NOT NULL
);
CREATE INDEX idx_discounts_tenant_order ON discounts (tenant_id, sort_order);

CREATE TABLE discount_businesses (
    discount_id VARCHAR(36) NOT NULL REFERENCES discounts(id) ON DELETE CASCADE,
    business_id VARCHAR(36) NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    tenant_id   UUID        NOT NULL,
    PRIMARY KEY (discount_id, business_id)
);
CREATE TABLE discount_categories (
    discount_id VARCHAR(36) NOT NULL REFERENCES discounts(id) ON DELETE CASCADE,
    category_id VARCHAR(36) NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    tenant_id   UUID        NOT NULL,
    PRIMARY KEY (discount_id, category_id)
);

-- 3) Rastro en la venta
ALTER TABLE sale_items ADD COLUMN list_price NUMERIC(14,2);   -- null = venta anterior a esta feature

CREATE TABLE sale_item_discounts (
    id            VARCHAR(36)  PRIMARY KEY,
    tenant_id     UUID         NOT NULL,
    sale_item_id  VARCHAR(36)  NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
    discount_id   VARCHAR(36)  REFERENCES discounts(id) ON DELETE SET NULL,  -- el snapshot sobrevive al borrado
    discount_name VARCHAR(120) NOT NULL,
    percent       NUMERIC(5,2) NOT NULL,
    amount        NUMERIC(14,2) NOT NULL,
    position      SMALLINT     NOT NULL
);
CREATE INDEX idx_sale_item_discounts_item     ON sale_item_discounts (sale_item_id);
CREATE INDEX idx_sale_item_discounts_discount ON sale_item_discounts (tenant_id, discount_id);
```
Tipos de `id`/FK: copiar los de `promotions` y `sale_items` en develop al escribir la migración.

### Entidades
- `Promotion.applyMode` (enum `PromotionApplyMode`).
- `Discount` (`@TenantId`, `@ManyToMany` a `Business` y a `Category` sobre las tablas de unión).
- `SaleItem.listPrice` + `@OneToMany List<SaleItemDiscount> discounts` (cascade ALL, orden por `position`).
- `SaleItemDiscount` (`@TenantId`, snapshot de nombre y %).

## API / Contratos

### Descuentos — `DiscountController` `/api/discounts`
| Método | Ruta | Permiso | Notas |
|---|---|---|---|
| GET | `/api/discounts` | `PERM_DESCUENTOS_VER` | Lista completa con ETag (`CachedResponses`, como promociones). La usa el POS y la caché SQLite. |
| POST | `/api/discounts` | `PERM_DESCUENTOS_GESTIONAR` | Crea. |
| PUT | `/api/discounts/{id}` | `PERM_DESCUENTOS_GESTIONAR` | Edita. |
| PATCH | `/api/discounts/{id}/status` | `PERM_DESCUENTOS_GESTIONAR` | `{ "status": "ACTIVE" \| "PAUSED" }` |
| PUT | `/api/discounts/order` | `PERM_DESCUENTOS_GESTIONAR` | `{ "ids": ["…", "…"] }` → reescribe `sort_order`. |
| DELETE | `/api/discounts/{id}` | `PERM_DESCUENTOS_GESTIONAR` | Borrado físico; las ventas conservan el snapshot. |

```jsonc
// DiscountRequestDto
{ "name": "10% Fiambrería", "percent": 10,
  "businessIds": ["…"], "categoryIds": [],
  "combinableWithPromotions": false, "combinableWithDiscounts": false,
  "appliesToCredit": true }
// Validaciones: name no vacío ≤ 120; 0 < percent ≤ 100 (2 decimales);
// businessIds ∪ categoryIds no vacío; ids existentes del tenant → 400 DISCOUNT_SCOPE_INVALID

// DiscountResponseDto
{ "id": "…", "name": "10% Fiambrería", "percent": 10, "status": "ACTIVE", "sortOrder": 1,
  "businessIds": ["…"], "categoryIds": [],
  "effectiveCategoryIds": ["cat-fiambres", "cat-quesos", "cat-quesos-duros"],
  "combinableWithPromotions": false, "combinableWithDiscounts": false, "appliesToCredit": true }
```
`effectiveCategoryIds` lo resuelve el servicio: categorías de los negocios + categorías elegidas + todas sus descendientes (recorrido de `Category.parent`). Así el POS no necesita el árbol de categorías.

**Caché:** el ETag de descuentos se invalida al crear, editar o borrar un descuento **y** al cambiar categorías o negocios (cambia `effectiveCategoryIds`): mismo evento que hoy invalida productos.

### Promociones (cambio)
`PromotionRequestDto` / `PromotionResponseDto` suman `applyMode` (opcional en el request, default `ALL_UNITS`).

### Ventas (cambio compatible)
```jsonc
// SaleItemRequestDto: campos nuevos, todos opcionales
{ "productId": "123", "quantity": 2, "unitPrice": 1500, "total": 3000,
  "promotionId": "promo-1", "promotionName": "2 pancho",
  "listPrice": 2000,
  "discounts": [ { "discountId": "d-1", "discountName": "10% Fiambrería", "percent": 10, "amount": 1000 } ],
  "saleUnit": "UNIT" }
```
Aplica a `POST /api/sales` y a la subida offline (outbox). Un POS viejo no manda los campos y todo sigue como hoy.

### Validación liviana (`SaleDiscountValidator`, puro y testeado)
Por ítem con `discounts`:
1. El descuento existe en el tenant **o** existió (si fue borrado entre la venta offline y la subida, se acepta el snapshot).
2. El `percent` coincide con el del descuento (si existe).
3. La categoría del producto está en `effectiveCategoryIds`.
4. `|total − esperado| ≤ 0,01 × cantidad de descuentos`, con `esperado` = `listPrice` (o `unitPrice` de la promo) encadenando los %.

Si falla algo, la venta **se guarda igual** con `review_reasons += DISCOUNT_MISMATCH` (constante nueva en `ReviewReasons`). Nunca se rechaza: la venta ya ocurrió en la caja.

### Crédito (`CreditMath`)
Se agrega `adjustmentsStillValid(item)`: la promo (`promotionId`) está `ACTIVE` y cada descuento de `sale_item_discounts` existe, está `ACTIVE` y aplica a crédito.
- `listPrice != null` y ajustes válidos → `base = creditAmount × max(1, precioListaActual / listPrice)`: mantiene promo y descuento y acompaña las subidas.
- `listPrice != null` y algún ajuste ya no vale → `base = creditAmount × max(1, precioListaActual / unitPrice)`: precio de lista vigente.
- `listPrice == null` (ventas viejas) → la fórmula de hoy, sin cambios.

La vigencia horaria de una promo **no** cuenta como "dejó de existir": solo borrado, pausa o finalización.

### Estadísticas
`PromotionStatsRepository` ya agrupa por `sale_items.promotion_id`. Con los tramos, solo las unidades en promo llevan `promotionId`, así que "vendido con la promo" pasa a ser exacto (antes incluía las unidades sueltas). Los reportes de descuentos quedan fuera de alcance; el índice `(tenant_id, discount_id)` los deja listos.

## Admin (omero)
- **Promos (editor de promociones-v2):** en el paso "Productos y precios" (VOLUME) y en "Cuándo aplica" (el resto), switch **"Solo combos completos"** con una línea de ayuda ("3 panchos → 1 combo + 1 a precio normal"). `promoMath.ts` usa el modo para la vista previa "Así queda en el ticket" y el resumen.
- **Descuentos:** pantalla nueva `src/app/admin/discounts/` (lista + alta/edición), misma estética que promociones:
  - Lista: índice en el POS, nombre, %, alcance ("Fiambrería · Quesos"), chips de combinabilidad, estado, reordenar con flechas.
  - Formulario: nombre, %, buscador multi de negocios y de categorías, 3 switches (combinable con promos, combinable con otros descuentos, aplica a crédito) con su explicación, vista previa con un ejemplo.
- `src/lib/discountsApi.ts` (+ test), entrada de menú bajo Promociones, permisos `DESCUENTOS_VER` / `DESCUENTOS_GESTIONAR`.
- **Guía `descuentos`** (paso a paso para el usuario, como exige el CLAUDE.md) y actualización de la guía `promociones` con el modo combos completos.

## Fixture compartido
`promo-cases.json` ya existe en las 3 apps (POS, admin, backend). Se extiende con casos `FULL_SETS` (incluida la tabla de escalones 2…8), exclusiones y descuentos (alcance, combinabilidad, encadenado, KG, crédito) y **se copia idéntico** a los 3 repos. Un test de contrato compara el hash del archivo para detectar divergencias.

## Dependencias
| Paquete | Versión | Propósito | Alternativa considerada |
|---|---|---|---|
| — | — | Sin dependencias nuevas. Dinero en centavos enteros con `number`. | `decimal.js`/`big.js`: innecesario si se trabaja en centavos y se redondea en un solo lugar. |

## Performance
- Motor `O(líneas × promos)` con memo (ver arriba).
- `GET /api/discounts` con ETag + caché Redis de corta duración y snapshot SQLite en el POS: costo ~0 por venta.
- `effectiveCategoryIds` se calcula al responder la lista (decenas de categorías), no por venta.
- La validación de la venta carga los descuentos referenciados en una sola query (`findAllById`).
- Índices: `discounts(tenant_id, sort_order)`, `sale_item_discounts(sale_item_id)`, `sale_item_discounts(tenant_id, discount_id)`.

## Seguridad
- CRUD con `PERM_DESCUENTOS_GESTIONAR`; lectura con `PERM_DESCUENTOS_VER` (rol cajero por default, para que el POS pueda leer).
- Multi-tenant: `@TenantId` en las tablas nuevas; los IDs de negocio y categoría del request se validan contra el tenant.
- Validación de entrada con Bean Validation en los DTO y `percent` acotado también por `CHECK` en la base.
- El POS no es confiable: la validación liviana marca para revisión cualquier descuento que no cierre, sin bloquear la caja.
- Aplicar un descuento no requiere PIN (fuera de alcance); queda trazado por venta y usuario.

## Plan de tests
### Cobertura obligatoria
- `web/src/lib/pricing/**` ≥ 90 % (se suma al umbral del 85 % de `web/`).
- `SaleDiscountValidator`, `CreditMath` (casos nuevos) y `DiscountService.effectiveCategoryIds` al 100 % de ramas.

### Tipos
- **Unit (vitest, POS):** motor con `promo-cases.json` (tabla de la spec funcional: 2/3/4 panchos, escalones 2…8, VOLUME_ASSOCIATION con precios mezclados, exclusión y re-evaluación por huella, descuentos combinables/no combinables, 10 % + 5 % = 14,5 %, pesada con descuento, `fixedTotal`, precio libre, crédito que quita descuentos), `buildSalePayload` (tramos, suma exacta), `DiscountsModal` e índice de varios dígitos, `ProductsModal` (buscador vacío al reabrir), teclas `P` y `/`.
- **Unit (vitest, admin):** `promoMath` con `FULL_SETS`, `discountsApi`, lógica del formulario de descuentos.
- **Unit (JUnit, backend):** `SaleDiscountValidator`, `CreditMath`, resolución de `effectiveCategoryIds`.
- **Integración (Testcontainers, backend):** CRUD de descuentos y permisos; ETag e invalidación al cambiar categorías; venta online y offline con descuentos (persistencia de `sale_item_discounts` y `list_price`); venta con descuento inválido → `DISCOUNT_MISMATCH`; cobro de fiado con descuento activo, pausado y borrado; promo `apply_mode` por default en promos existentes.
- **Integración (POS):** flujo del carrito en `__tests__/` (como `weightFlow.test.tsx`): cargar, quitar promo, agregar descuento con `/`, cobrar y verificar el payload; caché SQLite del recurso `discounts`; outbox con payload nuevo.

Mocks: backend real con Testcontainers (Postgres). En el POS, `apiFetch` mockeado como en los tests actuales.

## Alternativas exploradas y descartadas
| Alternativa | Por qué se descartó |
|---|---|
| Enviar promos y descuentos como ítems negativos al backend | Rompe stock, costos, márgenes, estadísticas de promos y el crédito por línea; el usuario pidió repartirlo en el precio de los productos. |
| Precio promedio por línea en vez de tramos | No se puede atribuir a la promo ni al descuento ni prorratear el fiado, y genera precios con decimales raros. |
| Columnas `discount_*` en `sale_items` | Solo un descuento por tramo; los descuentos combinables necesitan N. |
| Árbol de categorías en el POS para resolver el alcance | Más datos en la caché y lógica duplicada; `effectiveCategoryIds` desde el backend es más simple. |
| `FULL_SETS` como tipo de promo nuevo | Multiplica los tipos × escalones; es un modo ortogonal al tipo. |
| Rechazar la venta si el descuento no valida | La venta ya ocurrió en la caja (sobre todo offline); se sigue el patrón de revisión. |
| Exclusión de promo permanente en la venta | El usuario eligió que se recalcule al cambiar la cantidad (huella). |

## Flujo técnico
```mermaid
flowchart LR
  subgraph POS [omero-electron]
    RC[rawCart] --> E[pricing.price]
    PR[promotions<br/>SQLite/ETag] --> E
    DS[discounts<br/>SQLite/ETag] --> E
    SEL[removedPromos<br/>selectedDiscountIds<br/>isCreditSale] --> E
    E --> ROWS[filas: productos + promos + descuentos]
    E --> SEG[segmentos]
    SEG --> PL[buildSalePayload] --> OB[outbox / POST /api/sales]
  end
  subgraph BE [omero-backend]
    OB --> SS[SaleService] --> V[SaleDiscountValidator]
    V -- ok --> DB[(sale_items + sale_item_discounts)]
    V -- falla --> RV[review_reasons: DISCOUNT_MISMATCH] --> DB
    DB --> CM[CreditMath: listPrice + ajustes vigentes]
  end
  subgraph AD [omero admin]
    UI[Promos: Solo combos completos<br/>Descuentos: CRUD + orden] --> API[/api/promotions · /api/discounts/]
  end
```

## Orden sugerido de entrega (para sdd-plan)
1. Backend: migración, entidades, `/api/discounts`, `applyMode`, payload de venta, validador, `CreditMath`.
2. POS: motor `lib/pricing` + fixture (sin UI), después hooks, UI del carrito, modal de descuentos, teclas, fix del buscador, payload, caché SQLite.
3. Admin: switch en promos, pantalla de descuentos, guías.
Un PR por app, empezando por el backend (el POS y el admin dependen del contrato).
