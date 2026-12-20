# Adendo funcional — Fondos (reemplaza R9 «Apartados»)

> Estado: **borrador para revisión** (2026-12-11). Se hace dentro del mismo PR de caja (`feature/caja-apertura-cierre`, backend #93 · admin #119 · POS #45).
> Los apartados actuales no están en producción, así que se reemplazan sin migrar datos reales. Esta feature **no** edita `V54`: va en una migración nueva.
> Técnica: ver `funds-technical-addendum.md` (borrador 2026-12-11). Falta: plan y build.

## 1. Idea

Hoy el retiro del cierre se divide en «Casa» y apartados, y ninguno es gasto ni acumula saldo. Los **fondos** lo reemplazan: son lugares donde el dinero retirado de la caja queda guardado, con saldo propio **en efectivo y en Mercado Pago**.

## 2. Glosario

| Término | Significado |
|---|---|
| **Fondo** | Lugar con nombre y saldo propio donde queda el dinero retirado de la caja. Tiene saldo en efectivo y, si reserva en Mercado Pago, también ahí. |
| **Fondo de gasto** | Apartar dinero **ya es un gasto** (cuenta para el resultado del día del cierre). Es fijo o variable. Tiene su categoría de gasto. Ej.: Alquiler, Luz, Sueldos. |
| **Fondo de dinero guardado** | Dinero resguardado que **no es gasto**: se saca de la caja y se guarda, normalmente para hacer compras. Casa es de este tipo. |
| **General** | Fondo de sistema (no se edita ni se borra). Recibe el retiro sin dividir y se reparte después desde el admin. |
| **Retiro sin dividir** | Retiro único que hace el cajero cuando no se usan fondos en el cierre. Va al fondo General. |

## 3. Configuración

### 3.1 General (Configuración → Caja)
- **Usar fondos** (sí/no, por defecto no). **No**: todo el dinero retirado se registra en el fondo General, sin desvíos, como un retiro único. Al desactivar se conservan fondos, saldos e historial; al reactivar se retoman.

### 3.2 Por fondo
| Campo | Detalle |
|---|---|
| Nombre | ≤ 80 caracteres. |
| Tipo | Gasto / Dinero guardado. |
| Fijo o variable | Solo fondos de gasto. Es la clasificación que hoy no existe en los gastos. |
| Categoría de gasto | Solo fondos de gasto. Se crea o asocia una categoría por fondo. |
| Alcance | Global, un negocio o una categoría de productos (como los apartados actuales). Un fondo de un negocio es el que las compras de ese negocio proponen por defecto. |
| Base del sugerido | Total vendido · costo · % de la venta · monto fijo · libre (sin sugerido). |
| Cobros que cuentan | **Solo efectivo** · **total** · **repartido según cómo se cobró** (efectivo y Mercado Pago por separado). Cada fondo lo define; no hay una regla general. |
| Reservar en Mercado Pago | Sí/no. No: el fondo solo existe en efectivo. Sí: tiene saldo en efectivo y en Mercado Pago. |
| Se aparta en el cierre | Sí/no. Sí: el cajero ve la fila del fondo al cerrar. No: se reparte después desde el admin. |
| Activo · orden | Como las reglas actuales. |

## 4. Reglas

**F1. Cierre de caja (POS).** Si «Usar fondos» está activo, el cajero ve una fila por cada fondo con «Se aparta en el cierre», con su sugerido (editable). Siempre hay además **una fila de retiro sin dividir** (General) en efectivo. Si «Usar fondos» está apagado, o ningún fondo se aparta en el cierre, el cajero ve solo el retiro sin dividir.
- La parte en **efectivo** sale del cajón: cuenta como retiro en la matemática de caja, igual que hoy.
- La parte en **Mercado Pago** se muestra en el POS solo si el fondo reserva en Mercado Pago **y** se aparta en el cierre. No mueve el cajón: registra lo que se guarda en la reserva. Si el fondo no se aparta en el cierre, esa parte se registra en el admin.
- Con «repartido según cobro», el sugerido sale así: 10 % de ventas, $100.000 cobrados en efectivo y $50.000 por Mercado Pago → $10.000 en efectivo y $5.000 en Mercado Pago. Con «solo efectivo», lo cobrado por Mercado Pago no se aparta.
- En cierre **ciego** las filas quedan vacías hasta que el conteo se bloquea (misma lógica que hoy).
- Con **monto fijo** y varios cierres el mismo día, el cierre siguiente sugiere solo lo que falte del fijo del día.

**F2. Fondo de gasto: cuenta al apartar.** Al apartar a un fondo de gasto, en el cierre o al distribuir, se registra un **gasto del día del cierre** (categoría del fondo, fijo/variable, medio efectivo o Mercado Pago). Es solo contable: **no** descuenta del cajón por segunda vez (el retiro ya lo descontó) y **no** cambia la diferencia de caja. Si el cajero corrige el monto, el gasto se corrige.

**F3. Fondo de dinero guardado: no es gasto.** Apartar a Casa o a un fondo guardado nunca genera gasto.

**F4. Distribuir lo sin dividir (admin).** En **Caja → Asientos**, cada asiento con retiro en General permite repartir ese monto entre fondos: uno o varios, en efectivo. Un fondo de gasto genera su gasto **con la fecha del cierre original**; uno guardado, no. No se recalcula el cierre ni la diferencia. Se puede corregir una distribución. Lo no repartido sigue en General y se muestra como «sin distribuir». La reserva en Mercado Pago de un fondo que no se aparta en el cierre se registra también aquí, indicando el día.

**F5. Cargar un gasto desde un fondo (solo admin).** Al cargar un gasto en Gastos con la categoría de un fondo, y solo quien tenga el permiso, se elige el fondo y el medio. La pantalla muestra el total del gasto, lo disponible en el fondo (en ese medio), **cuánto se toma del fondo** (por defecto el menor entre ambos, editable) y **el resto**. En la misma carga se confirma:
- Lo tomado del fondo **solo mueve dinero**: baja el saldo y no es gasto nuevo, porque ya contó al apartar.
- El resto se registra como **gasto normal**.
- En Gastos se ve el gasto completo con el detalle de cuánto vino del fondo. En el resultado no se cuenta dos veces.

**F6. Compras.** Cada compra elige el **medio** (efectivo o Mercado Pago) y el **fondo de origen**. Los fondos que se ofrecen son los de **dinero guardado** y General, y por defecto el del negocio. Baja el saldo de ese medio en ese fondo. Como el dinero guardado no fue gasto, la compra se cuenta como hasta ahora y no hay doble conteo.

**F7. Saldos negativos.** Un saldo puede quedar en negativo y **nunca bloquea** una carga. Se muestra el aviso «Gastaste $X de más de este fondo» al cargar y en la vista de fondos. Cada medio (efectivo, Mercado Pago) se evalúa por separado. El siguiente apartado va cubriendo el negativo. Si un día se aparta menos que el sugerido, lo que faltó **no se arrastra**.

**F8. Vista de fondos (admin).** Pantalla con saldo en efectivo y en Mercado Pago por fondo, total general, y los movimientos de cada uno (apartado, distribución, gasto, compra, ajuste) con fecha, usuario y origen.

**F8b. Definir saldo.** Acción en la vista de fondos, para el saldo inicial o para corregir cuando haga falta: eliges el fondo y el medio (efectivo o Mercado Pago) y escribes **cuánto hay realmente**. El sistema guarda la diferencia como un movimiento «Saldo definido». No hay que justificar el dinero: la nota es opcional, no se registra gasto, no toca ninguna caja y no cambia ningún cierre. Queda visible en los movimientos del fondo con quién y cuándo lo hizo. También se puede cargar el saldo inicial al crear un fondo. Requiere el permiso de gestionar fondos.

**F8c. Gastos que no son compras.** «Gasto» en F5 es cualquier gasto que no sea una compra (alquiler, luz, sueldos…). Si se paga solo con plata del fondo, en Gastos se ve únicamente el movimiento «Pagado desde el fondo X», sin fila de gasto nueva.

**F9. Offline (POS).** El POS guarda los fondos en caché (como hoy las reglas), calcula los sugeridos sin conexión y los retiros por fondo viajan en el outbox con la caja.

**F10. Migración.** Las reglas de apartados actuales pasan a ser fondos de dinero guardado, sin reserva en Mercado Pago y con «se aparta en el cierre» activo. Casa pasa a ser un fondo de dinero guardado por defecto.

## 5. Criterios de aceptación

- [ ] Con «Usar fondos» apagado, el cierre muestra un solo retiro y todo queda en General.
- [ ] Con fondos activos y dos fondos que se apartan en el cierre, el cajero ve ambas filas más el retiro sin dividir, cada una con su sugerido editable.
- [ ] Un fondo con 10 % de ventas, base «repartido según cobro», con $100.000 en efectivo y $50.000 en Mercado Pago, sugiere $10.000 y $5.000.
- [ ] El mismo fondo con «solo efectivo» sugiere $10.000 y nada en Mercado Pago.
- [ ] Un fondo que no reserva en Mercado Pago no muestra la columna de Mercado Pago.
- [ ] Apartar $10.000 a un fondo de gasto registra un gasto de $10.000 con la fecha del cierre, y el efectivo esperado del cajón no baja otra vez.
- [ ] Apartar a Casa no registra gasto.
- [ ] Un retiro sin dividir se reparte después en el admin entre un fondo de gasto y Casa: solo la parte del fondo de gasto genera gasto, con la fecha del cierre original, y la diferencia de caja no cambia.
- [ ] Cargar un alquiler de $300.000 con $290.000 en el fondo: se toman $290.000 del fondo (saldo 0), se registra un gasto nuevo de $10.000, y Gastos muestra los $300.000 con el detalle.
- [ ] Definir el saldo en efectivo de «Alquiler» en $120.000 cuando tiene $0 deja el saldo en $120.000 sin registrar gasto, sin tocar ninguna caja y sin pedir justificación; el movimiento muestra quién y cuándo.
- [ ] Definir un saldo menor al actual (de $120.000 a $100.000) registra −$20.000 y tampoco genera gasto.
- [ ] Al crear un fondo se puede cargar su saldo inicial en efectivo y en Mercado Pago.
- [ ] Un gasto pagado solo con plata del fondo no crea fila de gasto: se ve como «Pagado desde el fondo X».
- [ ] Una compra de $80.000 desde un fondo guardado con $50.000 lo deja en −$30.000 y muestra el aviso, sin bloquear.
- [ ] Una compra no ofrece fondos de gasto como origen.
- [ ] Sin el permiso, el usuario no puede cargar gastos desde un fondo.
- [ ] Un monto fijo con dos cierres el mismo día: el segundo sugiere solo lo que falta.
- [ ] Desactivar «Usar fondos» conserva saldos e historial y el POS vuelve al retiro único.
- [ ] Sin conexión, el POS calcula los sugeridos y los retiros por fondo se sincronizan al volver.

## 6. Pendiente

- **Spec técnica y plan:** modelo (`cash_funds`, `fund_movements`), migración nueva, impacto en `CashMovement` (retiros por fondo), exclusión del gasto de fondo del efectivo esperado y de liquidez, y revisar cómo suma liquidez las compras.
- **Permisos:** uno para gestionar fondos (configurar, distribuir, definir saldo) y otro para cargar gastos y compras desde un fondo.
- **Nombre y etiqueta** de la fila sin dividir cuando no hay fondos (hoy es «Casa», editable).
- **Contrato de API:** fondos, movimientos, distribución, gasto y compra con origen de fondo.
- **Cruce con compras (ya existe):** hoy una compra puede pagarse con plata de la caja (`moneySource=CASH_REGISTER`, `cashSessionId` o `cashAllocations` sobre movimientos `PURCHASE`) y registra pagos por medio (V52, `purchase_payments`). Definir cómo convive el «fondo de origen» con eso: un fondo reemplaza a `cashAllocations` o se suma como otra fuente.
- **Migración:** próxima versión libre después de `V54` (revisar `develop` al empezar). Una base local con `V54` ya aplicada recibe la nueva sin recrearse.
