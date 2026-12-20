# Functional Spec: Promos por múltiplos, ítem de promo eliminable y descuentos por negocio/categoría en el POS

## Metadata
- **Tipo:** feature
- **Rama:** `feature/pos-promos-descuentos` (un worktree por app desde `develop`)
- **Ticket:** N/A
- **Tests requeridos:** sí
- **Fecha:** 2026-11-28
- **Estado:** WIP

## Resumen
El POS (omero-electron) pasa a mostrar cada promo como un **ítem propio del carrito con importe negativo**, que el cajero puede eliminar. Cada promo puede configurarse para aplicarse **solo a múltiplos completos** de la cantidad mínima (2 panchos sí, el 3.º a precio de lista), y así empujar la venta del siguiente combo. Además se suman **descuentos porcentuales por N negocios y/o N categorías**, que el cajero agrega con `/` eligiendo por índice y que viajan al backend ya repartidos en el precio de cada producto alcanzado. De paso, `/` deja de abrir la lista de productos (pasa a la tecla `P`) y se corrige el buscador de productos, que hoy conserva el texto al cerrar.

## Contexto del proyecto
- **omero-electron / web** (Next.js, POS): `usePromotions.ts` (detección y aplicación), `useCart.ts`, `lib/cartLines.ts`, `useSales.ts` (`buildSalePayload`), `components/cart/CartList.tsx`, `components/modals/ProductsModal.tsx`, `components/keyboard/KeyboardGuide.tsx`, `page.tsx` (`handleKeyPress`), caché SQLite del catálogo (`lib/catalog/*`) y outbox offline (`lib/outbox/*`).
- **omero-backend** (Spring Boot): `Promotion` / `PromotionProduct` (tipos `ASSOCIATION`, `ASSOCIATION_VOLUME`, `VOLUME`, `VOLUME_ASSOCIATION`), `SaleItem` (ya guarda `promotionId` y `promotionName`), `Business` → `Category.businessId` (el concepto "negocio" ya existe), `SaleService` (confía en el `unitPrice` y el `total` que manda el POS, no recalcula).
- **omero** (admin, Next.js): pantallas de promociones y una nueva de descuentos.

### Cómo funciona hoy
- Al llegar a la cantidad mínima, la promo **reemplaza el precio unitario de todas las unidades** de la línea (3 panchos con "2 × $3000" → 3 × $1500 = $4500). No existe una línea de promo y no se puede quitar.
- Las líneas por peso (KG) no participan en promos.
- `/` abre la lista de productos. El texto del buscador interno (`internalSearch`) vive en un `useState` de un componente que nunca se desmonta, así que queda escrito al cerrar y al volver a abrir.

## Descripción detallada

### 1. Modo de aplicación de la promo (configurable por promo)
Nuevo atributo de la promo en el admin: **"Aplicar solo por combos completos"** (`applyMode`).
- **`ALL_UNITS` (default, el comportamiento de hoy):** cumplido el mínimo, el precio promocional se aplica a todas las unidades. Las promos existentes quedan en este modo.
- **`FULL_SETS`:** el precio promocional se aplica solo a `floor(cantidad / mínimo) × mínimo` unidades; el resto va a precio de lista.

Ejemplo con pancho a $2000 y promo "2 × $3000" (precio promocional $1500 c/u) en `FULL_SETS`:

| Panchos | Combos | Ítem de promo | Total |
|---|---|---|---|
| 2 | 1 | 1 × promo 2 pancho −$1000 | $3000 |
| 3 | 1 | 1 × promo 2 pancho −$1000 | $5000 |
| 4 | 2 | 2 × promo 2 pancho −$2000 | $6000 |

Por tipo de promo, en `FULL_SETS`:
- **VOLUME:** combos por producto = `floor(cant / minQuantity)`.
- **ASSOCIATION / ASSOCIATION_VOLUME:** combos = el mínimo, entre los slots, de `floor(cant del slot / minQuantity)`. Se descuentan `combos × minQuantity` unidades de cada slot.
- **VOLUME_ASSOCIATION:** combos = `floor(suma de cantidades / minTotalQuantity)`. Las unidades que entran en el combo se toman de las más baratas primero (protege el margen).

**Escalones (promos "Por cantidad" con varios escalones)**, ejemplo: lista $1500, desde 2 a $1200, desde 6 a $1100:
- **`ALL_UNITS` (escalona):** rige el escalón más alto alcanzado para todas las unidades (como hoy). 2 a 5 unidades a $1200; desde 6, todas a $1100.
- **`FULL_SETS`:** se arman combos completos del escalón mayor al menor y lo que sobra va a lista.

| Unidades | `FULL_SETS` |
|---|---|
| 2 | 2 a $1200 |
| 3 | 2 a $1200 + 1 a $1500 |
| 4 | 4 a $1200 |
| 5 | 4 a $1200 + 1 a $1500 |
| 6 | 6 a $1100 |
| 7 | 6 a $1100 + 1 a $1500 |
| 8 | 6 a $1100 + 2 a $1200 |

### 2. La promo como ítem del carrito
- Debajo de los productos alcanzados aparece una línea de promo: `N × <nombre de la promo>   −$importe`, en el color de promo actual.
- `importe = Σ (precio de lista − precio promocional) × unidades en promo`.
- Las líneas de producto se muestran a precio de lista (dejan de mostrar el precio promocional).
- El total de la venta es la suma de productos menos promos y descuentos.

### 3. Eliminar el ítem de promo
- El ítem de promo se elimina con el mismo flujo que cualquier ítem (tecla `-` → elegir el ítem).
- Al eliminarlo, los productos de esa promo vuelven a precio de lista en la venta.
- **Se recalcula si cambia la cantidad:** si después se modifica la cantidad de algún producto de esa promo (agregar, quitar, `*`), la promo se vuelve a evaluar y reaparece si corresponde.
- Al cobrar o vaciar el carrito se limpian todas las exclusiones.

### 4. Descuentos por negocio / categoría
**Definición (admin):** una pantalla nueva "Descuentos" con:
- Nombre (ej. "10% Fiambrería").
- Porcentaje (solo %; entre 0,01 y 100).
- Alcance: **N negocios y/o N categorías** (al menos uno). Un producto entra si su categoría está en la lista o si la categoría pertenece a uno de los negocios. Las subcategorías heredan de su categoría padre.
- **Combinable con promos** (sí/no): si es "no", el descuento solo aplica a las unidades que no tienen promo. Si es "sí", el % se calcula sobre el precio que ya tiene la promo.
- **Combinable con otros descuentos** (sí/no): define si en una misma unidad puede convivir con otros descuentos (ver reglas).
- **Aplica a ventas a crédito** (sí/no).
- Estado: activo / pausado.
- Orden de aparición en el POS (define el índice).

**Crédito (fiado):**
- Si la venta usa el medio Crédito y un descuento no aplica a crédito, el descuento se quita del carrito antes de cobrar y se avisa al cajero.
- Las promos y los descuentos que aplican a crédito se mantienen en la deuda **mientras sigan existiendo y activos**. Si al cobrar el fiado la promo o el descuento ya no existe (borrado, pausado o finalizado), esa parte se cobra a precio de lista vigente.
- Si el precio de lista sube, la deuda acompaña la suba manteniendo la promo/descuento (como hoy: nunca menos que lo fiado).

**Uso en el POS:**
- `/` abre el modal **Descuentos** con los descuentos activos numerados (1, 2, 3…). Con más de 9 se escribe el índice de varios dígitos (ej. `12` + `Enter`), sin buscador.
- El cajero escribe el índice y presiona `Enter`; el descuento se agrega como ítem: `<nombre>   −$importe`.
- Se puede agregar más de un descuento por venta; el mismo descuento no se agrega dos veces.
- El ítem de descuento se elimina con `-` igual que los demás ítems.
- El importe se recalcula en vivo cuando cambia el carrito. Si ningún producto entra, el ítem queda en $0 con la leyenda "sin productos alcanzados" (no bloquea la venta).
- Los descuentos **sí** aplican a las líneas por peso (ej. 1 kg de queso de Fiambrería). Las promos siguen sin aplicar a pesadas.
- Las líneas de precio libre (código `000`) no reciben descuentos.

**Reglas de combinación** (por unidad de producto, en el orden en que se agregaron los descuentos):
1. Primero se aplican las promos.
2. Para cada descuento, en orden: si la unidad tiene promo y el descuento no es combinable con promos, se saltea esa unidad.
3. Si la unidad ya tiene otro descuento y alguno de los dos (el que ya tiene o el nuevo) no es combinable con otros descuentos, se saltea.
4. Si se combinan, los % se encadenan sobre el precio ya descontado (10% + 5% = 14,5%, no 15%).

### 5. Envío al backend
- Los ítems de promo y descuento **no viajan como ítems de venta**: su efecto se reparte en el precio de los productos alcanzados.
- Si un producto tiene unidades con precios distintos (ej. 3 panchos, 2 en promo), se envía **partido en tramos de precio uniforme**: 2 × $1500 con `promotionId` y 1 × $2000.
- Cada ítem enviado agrega: `listPrice` (precio de lista), `discountId`, `discountName` y `discountPercent` (el % efectivo del tramo). Si un tramo tiene más de un descuento, se envía la lista de descuentos aplicados.
- Redondeo: precios a 2 decimales; la diferencia de redondeo se absorbe en el último tramo del descuento para que la suma de ítems coincida exactamente con el total que se muestra.
- Funciona igual en modo offline (outbox): el payload lleva todo resuelto.

### 6. Teclas y buscador de productos
- `P` abre la lista de productos (lo que hoy hace `/`).
- `/` abre el modal de descuentos.
- La guía de teclas (`KeyboardGuide`) muestra `P Productos` y `/ Descuentos`.
- Dentro del panel de peso, `/` sigue cambiando de pestaña como hoy (el modal activo tiene prioridad).
- **Fix del buscador:** al cerrar la lista de productos (Esc, elegir un producto o el click afuera) se vacía tanto la búsqueda escrita con el teclado numérico como la del campo de texto. Al volver a abrir, la lista arranca sin filtro.

## Flujos principales

### Flujo 1: Promo por combos completos
1. El admin edita la promo "2 pancho" y activa "Aplicar solo por combos completos".
2. El cajero carga 3 panchos.
3. El carrito muestra `3 × pancho $6000` y `1 × promo 2 pancho −$1000`. Total $5000.
4. Agrega 1 pancho más: `4 × pancho $8000`, `2 × promo 2 pancho −$2000`. Total $6000.

### Flujo 2: Quitar la promo
1. Carrito con 4 panchos y `2 × promo 2 pancho −$2000`.
2. El cajero presiona `-` y elige la línea de promo.
3. La promo desaparece y el total pasa a $8000.
4. Si agrega o quita un pancho, la promo se recalcula y vuelve a aparecer si corresponde.

### Flujo 3: Descuento por negocio
1. El admin crea "10% Fiambrería": 10%, negocio Fiambrería, no combinable con promos.
2. En el POS: 4 panchos (con promo) y 1 kg de queso ($10000, categoría de Fiambrería).
3. El cajero presiona `/`, ve `1. 10% Fiambrería`, escribe `1` y presiona `Enter`.
4. Aparece `descuento 10% fiambre −$1000`. Total $15000 ($8000 − $2000 + $10000 − $1000).
5. Cobra: se envía queso con `unitPrice` $9000, `listPrice` $10000 y `discountPercent` 10.

### Flujo 4: Buscador
1. `P` abre la lista y se escribe "pan".
2. `Esc` cierra.
3. `P` abre de nuevo: el buscador está vacío y se ve la lista completa.

## Casos borde
- La promo en `FULL_SETS` con cantidad menor al mínimo no muestra ítem de promo.
- Un producto en dos promos aplicables: gana la primera (como hoy). Las unidades usadas por una promo no se reusan en otra.
- Promo eliminada y después se quita un producto ajeno a la promo: la promo sigue eliminada (solo se recalcula si cambia un producto de esa promo).
- Descuento pausado en el admin mientras está en un carrito: se mantiene en esa venta. Al refrescar el catálogo, ya no aparece en el modal.
- Descuento al 100%: el producto se envía con precio $0 (permitido; no da stock gratis por error, sigue descontando stock).
- Producto sin categoría: no entra en ningún descuento.
- Pesada con importe fijo de etiqueta (`fixedTotal`): el % se aplica sobre ese importe.
- Venta con pago mixto (parte a crédito): se considera venta a crédito y se quitan los descuentos que no aplican a crédito.
- Sin conexión: los descuentos salen de la caché SQLite del catálogo igual que las promos.

## Criterios de aceptación
- [ ] Dada una promo VOLUME "2 × $3000" en `FULL_SETS` y pancho a $2000, cuando se cargan 3 panchos, entonces se ve 1 ítem de promo de −$1000 y el total es $5000.
- [ ] Con la misma promo, cuando se cargan 4 panchos, entonces se ven 2 combos (−$2000) y el total es $6000.
- [ ] Dada la misma promo en `ALL_UNITS`, cuando se cargan 3 panchos, entonces el total es $4500 (sin cambios respecto de hoy).
- [ ] Dado un carrito con ítem de promo, cuando el cajero lo elimina, entonces los productos vuelven a precio de lista y el total se actualiza.
- [ ] Dada una promo eliminada, cuando cambia la cantidad de un producto de esa promo, entonces la promo se vuelve a evaluar.
- [ ] Dado un descuento "10% Fiambrería" activo, cuando el cajero presiona `/`, escribe `1` y `Enter`, entonces aparece el ítem de descuento con el importe correcto.
- [ ] Dado un descuento no combinable con promos, cuando hay unidades con promo de su alcance, entonces esas unidades no reciben el descuento.
- [ ] Dados dos descuentos combinables sobre el mismo producto (10% y 5%), entonces el descuento efectivo es 14,5%.
- [ ] Dados dos descuentos donde uno no es combinable, entonces sobre una unidad aplica solo el primero que se agregó.
- [ ] Dado un descuento de negocio, cuando hay una pesada de una categoría de ese negocio, entonces la pesada recibe el descuento.
- [ ] Dado un descuento agregado, cuando el cajero lo elimina, entonces el total vuelve al valor sin ese descuento.
- [ ] Al cobrar, la suma de `total` de los ítems enviados es exactamente igual al total mostrado.
- [ ] Al cobrar, cada ítem alcanzado lleva `listPrice`, `discountId`, `discountName` y `discountPercent`, y los productos con precios distintos se envían en tramos.
- [ ] Una venta con descuentos hecha sin conexión se sincroniza con los mismos datos.
- [ ] `P` abre la lista de productos y `/` abre descuentos; la guía de teclas lo refleja.
- [ ] Dado un texto en el buscador de productos, cuando se cierra y se vuelve a abrir, entonces el buscador está vacío.
- [ ] El admin permite crear, editar, pausar y ordenar descuentos con N negocios y N categorías.
- [ ] El admin permite marcar una promo como "Aplicar solo por combos completos"; las promos existentes quedan en el modo actual.

## Fuera de alcance
- Descuentos por monto fijo (solo %).
- Descuentos automáticos (sin que el cajero los elija), por cliente o por medio de pago.
- Vigencia por fecha/día/hora para descuentos (queda para una próxima entrega; las promos ya la tienen).
- Permisos o PIN de supervisor para aplicar descuentos.
- Promos sobre líneas por peso.
- Ticket fiscal / facturación ARCA con descuentos discriminados.
- Reportes de descuentos en el dashboard (el dato queda guardado para hacerlo después).

## Restricciones
- Compatibilidad con el cliente actual: promos existentes sin cambios (`ALL_UNITS`) y backend que acepta payloads viejos (campos nuevos opcionales).
- El cálculo de promos y descuentos vive en funciones puras testeables (cobertura ≥ 85 %, como el resto de `web/`).
- El cálculo no debe degradar el tiempo de respuesta del carrito con 100+ líneas.
- Los descuentos entran en la caché SQLite del catálogo (snapshot + ETag) igual que las promos.
- Migración Flyway nueva en omero-backend; multi-tenant (`@TenantId`) en las tablas nuevas.
- Flujo de ramas sandbox → develop → master; nunca tocar master directo.

## Preguntas resueltas (28/11)
- VOLUME_ASSOCIATION en combos completos: entran las unidades más baratas primero.
- Fiado: flag "Aplica a ventas a crédito" por descuento; promo/descuento se mantienen en la deuda mientras existan y estén activos.
- Escalones: `ALL_UNITS` escalona todas las unidades; `FULL_SETS` arma combos del escalón mayor al menor (ver tabla).
- Más de 9 descuentos: índice de varios dígitos, sin buscador.
- Base: promociones-v2 (vigencia y escalones) ya está en `origin/develop` en las 3 apps; se parte de develop actualizado.

## Preguntas abiertas
- Ninguna.
