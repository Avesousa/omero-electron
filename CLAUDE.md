# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**omero-electron** es el proyecto del **POS de Omero**, independiente del admin (`omero`). Contiene dos paquetes:

- **`web/`** — app Next.js del POS. Un mismo build corre en dos modos (`OMERO_RUNTIME`):
  - `web`: servicio en Railway (Root Directory `web/`), se usa desde el navegador.
  - `desktop`: lo levanta Electron en `127.0.0.1:3000` dentro del instalador.
  En ambos, `/api/*` se reenvía al `omero-backend` de Railway con un **proxy en runtime** (`BACKEND_URL`).
- **`main/`** — wrapper de Electron (frameless, teclado numérico). Ya **no** incluye Java/JRE/JAR: solo levanta el Next local.

Si `omero` (admin) cae, el POS sigue funcionando. En **desktop** el Next mantiene una **caché SQLite de solo lectura del catálogo** (productos y promociones, una base por tenant) que sirve las lecturas cuando el backend no responde (fase 2). En **desktop** las ventas y gastos se guardan primero en un **outbox SQLite** y se suben en segundo plano (fase 3). En **desktop** la caja tiene una **sesión de dispositivo** de 14 días deslizante, renovable en silencio, revocable desde el admin y limitada al POS (fase 4).

## Commands

```bash
# Electron (raíz)
npm run dev               # Electron cargando OMERO_POS_URL (default http://localhost:3000/pos)
npm run typecheck         # tsc --noEmit
npm test                  # vitest (main/*.test.ts)
npm run check             # typecheck + tests con cobertura
npm run fetch:native      # descarga los binarios de better-sqlite3 para el ABI de Electron (checksums fijados)
npm run verify:native     # carga el binario con el ABI REAL de Electron (ELECTRON_RUN_AS_NODE)

# POS (web/)
npm run dev:web           # = npm --prefix web run dev
npm --prefix web run check   # typecheck + tests con cobertura (umbral 85 % en runtime, backend-proxy, data-layer y catalog/**)

# Instalador (requiere OMERO_DEFAULT_BACKEND_URL)
npm run build:win         # Windows NSIS x64
npm run build:mac         # macOS DMG universal
npm run prepare:app       # build:config + fetch:native + build:web + prepare:frontend + verify:native (sin electron-builder)
```

`build:*` encadenan: `build:config` → `build:web` → `prepare:frontend` → `tsc` → `electron-builder`. Nunca correr `electron-builder` directo.

## Architecture

```
main/                         Electron (CommonJS, tsc → dist/main)
├── main.ts                   instancia única → splash → findFreePort (3000, 3001…, SO) → startFrontend → waitForFrontend (reintenta en otro puerto si el Next muere) → ventana; falla → failStartup (cierra con app.exit)
├── process-manager.ts        utilityProcess.fork(resources/frontend/server.js); espera /api/_local/health;
│                             inyecta OMERO_DATA_DIR (<userData>/catalog-cache) y OMERO_SQLITE_BINDING (resources/native/…)
├── paths.ts                  RESOURCES_DIR (process.resourcesPath empaquetado: correcto en Windows y macOS)
├── config.ts                 buildPosUrl(port), resolveBackendUrl(env, buildConfig) — puras, 100 % testeadas
├── ports.ts                  findFreePort/probeListen: sondea en 127.0.0.1 (mismo host que el Next) — pura, 100 % testeada
├── build-config.ts           lee resources/build-config.json (default del backend embebido)
├── keyboard.ts               bloquea F1 a nivel Electron (el resto lo filtra el renderer)
├── preload.ts                contextBridge: electronAPI.isElectron / .platform
└── logger.ts                 electron-log + Better Stack opcional

web/                          Next.js 16 (ESM, standalone). Su propio package.json (npm)
├── src/app/pos, login/       POS y login — COPIADOS de omero (ver web/README.md)
├── src/app/api/[...path]/    proxy → proxyToBackend()
├── src/app/api/%5Flocal/health/       GET /api/_local/health (readiness local, NO se proxea)
├── src/app/api/%5Flocal/connectivity/ GET  → estado del backend + de la caché (solo VERIFICA conexión)
├── src/app/api/%5Flocal/cache/        DELETE → borra la base del tenant (logout)
├── src/lib/runtime.ts        getRuntime(), getBackendUrl(), getProxyTimeoutMs()
├── src/lib/backend-proxy.ts  proxyToBackend(request)
├── src/lib/data-layer.ts     handleApiRequest(): web → proxy directo; desktop → outbox (POST /api/sales|expenses) o proxyWithCatalog
├── src/lib/outbox/           outbox de ventas/gastos (ver sección abajo)
├── src/lib/device/           sesión de la caja: estado, cliente, token-provider (ver sección abajo)
├── src/lib/catalog/          caché SQLite del catálogo (ver sección abajo)
├── src/instrumentation*.ts   valida entorno al arrancar (process.exit(1) si es inválido)
└── Dockerfile                modo web
```

### Proxy `/api/*` (web/src/lib/backend-proxy.ts)

- Lee `BACKEND_URL` en **runtime** (los `rewrites` de Next se resuelven en build, por eso no se usan).
- Destino = origen configurado + path `/api/...`; rechaza (400) cualquier otro path/origen.
- **No reenvía** hop-by-hop, `host`, `content-length`, **`origin` ni `referer`** (llamada servidor-a-servidor: el backend aplica CORS con `CORS_ALLOWED_ORIGINS` y rechazaría el origen del POS). `Authorization` sí.
- Streaming sin bufferizar (SSE de MercadoPago, multipart). El `content-encoding`/`content-length` de respuestas comprimidas se elimina (fetch ya descomprimió).
- Timeout hasta headers `PROXY_TIMEOUT_MS` (30 s); sin timeout una vez que llegan (SSE). Cancelación del cliente aborta el upstream.
- Errores propios con contrato `{ success:false, error }`: 502 (inalcanzable), 504 (timeout), 400 (ruta), 500 (config).
- **App Router**: una carpeta `_local` sería privada (sin ruta); por eso la carpeta se llama `%5Flocal` y la URL es `/api/_local/health`.

### Caché SQLite del catálogo (fase 2, solo desktop)

`web/src/lib/catalog/`: `cache-policy` (qué rutas), `tenant` (JWT → tenantId), `migrations` + `sqlite-store` (una base por tenant),
`store-registry` (carga lazy de `better-sqlite3`, degrada a null), `catalog-proxy` (read-through + fallback), `syncer` (refresco) y
`connectivity` (`GET {BACKEND_URL}/api/health`).

- **Rutas cacheadas:** solo `GET /api/products` y `GET /api/promotions` (sin query) y `GET /api/products/{code}` con código **numérico**
  (así `/search` y `/bulk-upload` no se capturan). El resto pasa por el proxy.
- **Con conexión:** el 200 del backend pasa tal cual y actualiza SQLite (snapshot **completo y transaccional**, hash-skip si no cambió;
  el backend no tiene `updatedSince` y borra físicamente, así se detectan eliminados). **Sin conexión** (502/503/504, que incluye red caída y
  timeout mapeados por el proxy) y con datos locales: 200 con `X-Omero-Cache: hit` + `X-Omero-Cache-At`/`-Age`. 401/403/404/500 pasan sin tocar.
- **Syncer:** cada 5 min (`CATALOG_SYNC_INTERVAL_MS`) refresca con el último `Authorization` de cada tenant, guardado **solo en memoria**;
  si falla entra en recuperación (sondea `/api/health` cada 30 s y sincroniza al volver). 401 o token vencido → olvida el token.
- **Almacenamiento:** `<OMERO_DATA_DIR>/<tenantId>.sqlite` (JSON crudo por ítem; `PRAGMA user_version` + migraciones; base corrupta o de esquema
  más nuevo → se elimina y recrea). El tenant sale del claim `tenantId` **sin verificar la firma** y solo elige el archivo (UUID validado).
- **UI (POS):** en desktop el header muestra `ConnectionStatus` **solo** sin conexión o con pendientes; su botón "Actualizar" **solo verifica la
  conexión** (no sincroniza). En web el header conserva el botón de refresco de productos. El logout llama `DELETE /api/_local/cache`; el 401 por
  expiración **no** borra la caché.
- **Degradación:** modo web, sin `OMERO_DATA_DIR` (producción), módulo nativo ausente/ABI equivocado o directorio sin permisos → pass-through
  sin error (la caché jamás rompe una request).
- **Limitación (resuelta en la fase 4):** el JWT de caja dura 26 h; con caja registrada se renueva al hacer falta (ver "Sesión de dispositivo"). Sin caja (web, backend viejo) sigue pidiendo login.

### Outbox de ventas y gastos (fase 3, solo desktop)

`web/src/lib/outbox/`. Toda venta/gasto se confirma al cajero **después de escribirse en SQLite** y un sender la sube al backend en segundo plano.

- **Intercepción** (`outbox-proxy` + `data-layer`): `POST /api/sales` y `POST /api/expenses` en desktop → valida liviano, arma el payload con **lista blanca** (jamás viaja el costo; el backend lo resuelve), lo inserta en el outbox y responde `201 { id:null, clientId, queued:true, createdAt, … }`. Sin tenant/token, sin outbox o con error de disco devuelve `null` → proxy directo (degradación sin error). En web **nunca** intercepta.
- **Base** (`outbox-store`, `outbox-migrations`, `outbox-registry`): `<OMERO_DATA_DIR>/<tenantId>.outbox.sqlite` (archivo distinto de la caché), `synchronous=FULL`, WAL. Filas `PENDING → SENT | REVIEW | FAILED` con `client_id` UUID único (idempotencia), `created_at` = hora de la caja. Base corrupta o de esquema más nuevo → se aparta a `.corrupt-<ts>`, **nunca se borra**. Retención: `SENT` 7 d; `REVIEW` y `FAILED` descartados 30 d. **El logout borra la caché de catálogo pero NO el outbox.**
- **Sender** (`outbox-sender`): lotes de hasta 50 (más viejo primero) → `POST {BACKEND_URL}/api/sync/batch`. Reintentos de transporte (red/timeout/5xx/404/respuesta inválida) a **30 s → 90 s → 270 s → 810 s y luego cada 810 s**; un lote exitoso reinicia la cuenta; `413` parte el lote. Por ítem: `CREATED/DUPLICATE` → `SENT` (o `REVIEW` si el backend lo marcó), `REJECTED/VALIDATION` → `FAILED` (sin reintento), `INTERNAL_ERROR` → sigue `PENDING`. **401/403 → se detiene y olvida el token** (`backend:"unauthorized"`; lo pendiente no se pierde); 404 → `unsupported`. Nunca sube con el token de otro tenant. Estados en `GET /api/_local/outbox` (`backend`, `nextAttemptAt`).
- **Token**: sale del `CatalogSyncer` (solo en memoria, `getAuthorization`). `rememberSession()` (`outbox-runtime`) crea el sender **antes** de registrar el token: el evento "token nuevo" es lo que sube los pendientes tras reiniciar la caja. El syncer publica `online` (al recuperar conexión → reintento inmediato) y `authorization`.
- **Stock mostrado** (`stock-adjust`): en `GET /api/products` y `/{code}` (en vivo y desde caché) = stock del backend − ventas `PENDING` (o enviadas después del snapshot − 2 s), piso 0, el código `000` no se ajusta. Solo ajusta la **respuesta**; la caché guarda el valor crudo.
- **Endpoints locales** (no se proxean; tenant del JWT): `GET /api/_local/outbox` (`counts`, `backend`, `items` sin payload; `?status=`, `?limit=`, `?detail=<clientId>` con payload), `POST /api/_local/outbox/import` (cola vieja de localStorage, idempotente por `clientId` derivado), `POST /api/_local/outbox/{clientId}/dismiss` (un `FAILED` deja de contarse). `GET /api/_local/connectivity` suma `outbox:{pending,review,failed,backend,nextAttemptAt}`. En web/sin outbox responden `available:false`.
- **Configuración offline**: la caché de catálogo también guarda `mp_offline` (`settings`). En el POS, el botón MercadoPago se bloquea sin conexión salvo `mp_offline` (`useBusinessFlag`, `PaymentModal`); el negocio lo activa en el admin.
- **UI**: `ConnectionStatus` (chips "N pendientes sin sync" / "N para revisar", "Sesión vencida: iniciá sesión…"), `OutboxListModal` (lista y "Entendido" para rechazos), `useOutboxStatus` (5 s con pendientes / 20 s en reposo). Cerrar sesión con pendientes pregunta antes (no los borra). `useSales` hace **un solo intento** (sin reintentos ni `localStorage`); `useOfflineQueue` solo **migra** la cola vieja (desktop → import al outbox; web → la sube una vez).
- **Limitación conocida**: el JWT no se renueva por reloj; con caja registrada se renueva solo al hacer falta (fase 4) para subir lo pendiente (fase 4: sesión de dispositivo de semanas, revocable).
- Tests: unit por módulo + `outbox.integration.test.ts` (backend HTTP falso + SQLite real: envío, `DUPLICATE`, mixto, red caída, 401 y reanudación, 404, reinicio, aislamiento de tenants, cola vieja, web y degradación). `npm --prefix web run check` (umbral 85 % también en `lib/outbox/**`).

### Sesión de dispositivo de la caja (fase 4, solo desktop)

`main/device-store.ts` (Electron) + `web/src/lib/device/` (Next local) + `web/src/lib/{deviceSession,useSessionRenewal}.ts` (renderer). Resuelve el JWT de caja (26 h): la caja se registra al hacer login y renueva sola su sesión.

- **Identidad y secreto** (Electron main): `device-id` (UUID plano, no secreto) y `device-session.bin` (secretos por tenant **cifrados con `safeStorage`**: Keychain/DPAPI) en `<userData>/device/`. `safeStorage` solo existe en el main, así que `process-manager` descifra al arrancar y pasa al Next por env `OMERO_DEVICE_ID/NAME/PLATFORM/SECRETS/PERSIST` y `OMERO_APP_VERSION`; el Next avisa cada cambio por IPC (`parentPort` → `omero:device-secrets`) y el main lo persiste (debounce, escritura atómica). Sin cifrado del SO (o Linux `basic_text`) **no se persiste**: la sesión larga vive solo en memoria. Archivo ilegible → se aparta a `.corrupt-<ts>`, nunca se borra.
- **Login** (`session-proxy`): `POST /api/auth/login` se intercepta en desktop, agrega `device{…}`, guarda el `deviceSecret` y lo **quita de la respuesta** (el renderer nunca ve el secreto; solo recibe el JWT de caja). Sin identidad de caja (web / dev sin Electron) o con un backend viejo → comportamiento de siempre.
- **Renovación** (`device-session`, un refresh en vuelo por tenant porque el secreto **rota** en cada uno): `POST /api/_local/session/refresh` (sin Authorization; el tenant sale de una pista o de la última sesión) → 200 `{accessToken,expiresIn,user}` | 401 `LOGIN_REQUIRED|DEVICE_EXPIRED|NO_DEVICE` | 403 `DEVICE_REVOKED` | 503 `UNAVAILABLE`. `GET/DELETE /api/_local/session` (estado de la caja y logout: conserva el secreto para subir lo pendiente, renovar exige un nuevo login). **Sin guardia local** (decisión): riesgo aceptado, mitigación futura = nonce por arranque.
- **Outbox** (`token-provider`): `authorize(tenant)` = JWT `pos` vigente (>2 min) → `refresh` → (revocada / vencida / sin sesión) **`sync-token`** (JWT `scope=sync`, solo `/api/sync/batch`, ventana de 30 d) → `unauthorized` (el outbox no se toca). El sender reintenta **una vez** ante un 401/403 renovando; el `syncer` renueva en vez de olvidar un token vencido (solo con tokens `pos`). Un "volvió la conexión" durante un envío que falla reintenta ya (`forceAgain`). `device-wiring` cablea sesión ↔ syncer sin ciclos de imports (`rememberSession` lo invoca).
- **Renderer**: `useSessionRenewal` reacciona a eventos (montar, recuperar red / volver a la pestaña; sin timers) y renueva solo si el JWT ya venció; `LoginForm` renueva en silencio al montar (el middleware nos manda a `/login` apenas vence el JWT) y muestra el motivo (`?reason=device-revoked|device-expired|login-required`); `logout` llama `DELETE /api/_local/session`. Web: nada cambia.
- **Alcance**: el backend impone la lista blanca del POS (`scope=pos`). `web/src/lib/device/allowlist.contract.test.ts` **extrae las rutas `/api/...` que el POS llama y falla si alguna no está en la lista**: si el POS agrega una llamada nueva, agregarla también en `DeviceScopeFilter` del backend.
- Comandos: `npm run verify:safestorage` (compila y corre `safeStorage` **real** con Electron: cifra/descifra, comprueba que el archivo no tiene el secreto en claro; requiere sesión gráfica).
- Tests: `main/device-store.test.ts` (100 %), unit de `lib/device/**` (≥ 99 %), `device.integration.test.ts` (backend HTTP falso: activación, renovación con JWT vencido, rotación y reinicio, revocada → sync-token, ventana cerrada, logout, aislamiento de tenants, web/backend viejo), renderer (`useSessionRenewal`, `LoginForm`, `deviceSession`, logout).

### Sesión en modo web (added 2026-11-02, branch: feat/sesion-modo-web)

El POS también corre en modo **web** (Railway, navegador, SIN identidad de caja) y ahí usa la sesión renovable portada de `omero` (PR #99): JWT web corto + refresh token que rota en cada uso y una sola sesión web por usuario.

- **`lib/sessionManager.ts`**: refresh token en `localStorage` (respaldo en memoria), `refreshSession` single-flight + `navigator.locks` entre pestañas, `getFreshAuthHeaders`, `handleSessionLost` (→ `/login?reason=replaced|expired`), `startSessionRenewal` (proactiva SOLO con actividad del usuario en los últimos 10 min, al volver a la pestaña, y sincroniza otras pestañas por `storage`). Un fallo de red no cierra la sesión; `SESSION_REPLACED` / `TOKEN_INVALID` (401, en el refresh o en CUALQUIER request) sí.
- **Cookies**: `omero_has_refresh=1` (no sensible, 7 días deslizantes) deja pasar al `middleware` con el JWT vencido para que el cliente renueve; no da acceso a datos (el backend siempre valida el JWT).
- **Login**: `409 SESSION_ACTIVE` (con `data.lastSeenAt`, o en la raíz) → `sessionConflict` en `useAuth`, `SessionConflictModal` en `LoginForm` ("Cerrar la otra y continuar" = `confirmReplaceSession`, reintenta con `replaceSession:true`). `logout` revoca la sesión en el backend (`postLogout`).
- **`apiFetch`**: 401 → `refreshSession` y UN reintento; si falla de forma definitiva → `/login?reason=replaced|expired`.
- **Coexistencia con la CAJA de escritorio** (los dos mecanismos NO se mezclan): el discriminante es el refresh token. Un login con identidad de caja (`fetchDeviceInfo()`: desktop && hasDevice) llama `setSession(jwt, user, null)`, que **descarta** el `refreshToken` que venga y cualquier refresh previo: la caja jamás guarda refresh token ni `omero_has_refresh`, no arranca `startSessionRenewal`, no llama al refresh web ni muestra el modal de conflicto (un 409 en una caja se trata como error común), y su logout es `deviceLogout` (no el logout web). Su sesión sigue siendo la de dispositivo: `omero_device_until`, validador pasivo de 24 h, corte por 403 `DEVICE_*` y renovación obligatoria por `/api/_local/session/refresh` (en `apiFetch`, ese camino se usa solo si NO hay refresh token). `clearSession` limpia todo lo de ambos (token, usuario, refresh, `omero_has_refresh`, `omero_device_until`).

### Validación pasiva de la sesión de la caja (added 2026-11-02, branch: feat/sesion-renovable)

La sesión de la caja dura 14 días; cada `/refresh` la vuelve a extender 14 días y rota el secreto. El JWT de caja (`scope=pos`) dura **26 h** (el `sync` sigue en 1 h) y **no hay endpoint de solo-JWT**: obtener un JWT nuevo implica un `/refresh` completo. **No hay renovaciones por reloj**: ni timers, ni backoff, ni reintento por evento `online`.

- **Validador pasivo** (`DeviceSession.validateIfDue`): se guarda `lastCheckedAt` junto al secreto (`device-state`, `main/device-store.ts`). Cuando ocurre una operación de la caja y pasaron ≥ 24 h, renueva en ese momento (single-flight). Operaciones que lo disparan: el arranque del Next local (`instrumentation-node` → `validateDevicesOnStart`), cualquier request de `/api/*` en desktop (`validateDeviceOnRequest`, sin frenar la request), cada ciclo del outbox (`token-provider.authorize`) y cada ciclo del syncer (`CatalogSyncer.setValidator`).
- **Éxito**: `lastCheckedAt = ahora`, `expiresAt` nuevo (+14 d), secreto rotado y persistido de forma atómica. **Falla transitoria** (red, timeout, 5xx): no se corta nada ni se toca el secreto y se pone `lastCheckedAt = ahora` (no se valida de nuevo hasta dentro de 24 h). **14 días sin éxito** (`expiresAt` local vencido): `endedReason` = `DEVICE_EXPIRED` y la sesión se cierra sin llamar al backend. **Errores definitivos** (`DEVICE_REVOKED`, `DEVICE_EXPIRED`, `LOGIN_REQUIRED`/usuario inactivo): `markEnded`, no se vuelve a llamar al backend, se conserva el secreto para el `sync-token`. `GET /api/_local/session` expone `endedReason`, `lastCheckedAt` y `sessionExpiresAt`.
- **Renovación obligatoria** (no es validación, es obtener credencial; igual extiende los 14 días): `refresh` siempre llama al backend, sin mirar las 24 h. La usan el JWT vencido al montar/volver (`useSessionRenewal`, solo eventos) y el `401` de `apiFetch` (renueva y reintenta UNA vez; sin conexión no cierra la sesión; con revocada/vencida va al login con el motivo). Offline las ventas siguen en el outbox y suben con el ciclo existente.
- **Persistencia atómica del secreto rotado**: `DeviceState.setDurable` pide a Electron escribir YA (`ackId`) y espera `omero:device-secrets-ack` (3 s) antes de entregar el JWT; `SecretsPersister` (main) responde tras `save` (temporal + `fsync` + `rename`).
- **Corte instantáneo por revocación**: el backend verifica la caja en CADA request con JWT `scope=pos` y responde `403` con `DEVICE_REVOKED` / `DEVICE_EXPIRED` / `LOGIN_REQUIRED` aunque el JWT siga vigente (el scope `sync` no pasa por esa verificación). Es un fin DEFINITIVO, igual que en el refresh: **no** es un 401 y **no** dispara la renovación obligatoria.
  - `device/session-ended.ts`: detecta el 403; `DeviceSession.reportEnded` marca `endedReason` YA, conserva el secreto y olvida el JWT pos del syncer. Lo invocan `data-layer` (toda request `/api/*` de desktop: proxy, catálogo, entitlement, polling de MP), el ciclo del `syncer`, el sender del outbox (solo si usó un JWT pos) y `apiFetch` en el renderer (limpia la sesión y va a `/login?reason=...`, sin renovar ni reintentar).
  - Con la sesión terminada, `data-layer` corta localmente TODA request con el JWT pos (403 + code, sin ir al backend) hasta un nuevo login (el login pasa y limpia el motivo).
  - **Outbox**: `token-provider.authorize` ignora el JWT pos si la sesión terminó y entrega el `sync-token`; el sender reintenta UNA vez por ese camino y sube lo ya vendido (el backend lo marca "a revisar"). Si la ventana sync se cerró o rechaza → `unauthorized` sin insistir ni mostrar error crudo.
  - **Ventas/gastos NUEVOS con la sesión terminada NO se encolan**: `POST /api/sales|expenses` recibe el 403 local (no entra al outbox) y el POS vuelve al login con el motivo en español. Es lo más seguro: lo posterior a la revocación el backend lo rechazaría igual, y encolarlo escondería el problema. Limitación: sin conexión no hay forma de enterarse; el corte ocurre en el primer intento de subir/pedir algo al reconectar (outbox/syncer/request), que NO pasa por el gate de 24 h (ese gate es solo del refresh).
- **Mensaje de caja vencida**: "Esta caja estuvo 14 días sin conectarse. Ingresá de nuevo."
- **JWT vencido dentro de la sesión de 14 días (aplicado, aprobado por el dueño)**: un JWT de caja vencido NO manda al login mientras la sesión de la caja siga vigente. Solo con identidad de caja confirmada por el servidor local; la web normal no cambia. Cómo: `sessionManager.setDeviceSessionUntil(ms)` escribe la cookie `omero_device_until` (fin de la sesión, ms epoch) y alarga a ese plazo las cookies `omero_session`/`omero_user`; la fijan `renewSession` (con `sessionExpiresAt` de la renovación) y `syncDeviceSessionCookie` tras el login (si el servidor local aún no conoce el fin, se fija en la primera renovación). `middleware.ts` deja pasar un JWT bien formado pero vencido si esa cookie está vigente; `getSessionUser` y la rehidratación entre pestañas hacen lo mismo. `getAuthToken` sigue devolviendo `null` con el JWT vencido: la request sale sin credencial, el backend responde 401 y se dispara la renovación obligatoria. `clearSession` borra también la cookie, así que al terminar la sesión (revocada, vencida, logout) no hay bucle `/login` ↔ `/`. La cookie solo habilita la pantalla: el backend siempre rechaza el JWT vencido y el servidor local solo usa el `tenantId` para elegir archivos, nunca para autorizar. Tests: `middleware.test.ts`, `lib/sessionManager.test.ts`.
- Un `409 SESSION_ACTIVE` del login web pasa tal cual por `session-proxy`/`authService`; el login de caja (con `device`) no lo recibe.

### Suscripción del negocio / entitlement (solo control de acceso)

`web/src/lib/entitlement/` + `web/src/lib/{useEntitlement,subscriptionGate}.ts` + `app/pos/components/SubscriptionBlockedScreen.tsx`. El acceso lo decide omero-billing → omero-backend; el POS solo lo consulta (`GET /api/billing/entitlement`, permitido al token de caja).

- **Caché persistente** (`store`, desktop): `<OMERO_DATA_DIR>/<tenantId>.entitlement.json` (`{entitlement, fetchedAt}`, escritura atómica, espejo en memoria). `entitlement-proxy` (en `data-layer`) hace read-through: 200 → guarda; 502/503/504 con caché → 200 con `X-Omero-Cache: hit` + `X-Omero-Cache-At`. Se refresca porque el renderer consulta al montar, al volver la conexión/pestaña y cada 5 min (30 s si está bloqueado).
- **Regla** (`rule.isAccessBlocked`, pura): `enforced && status != ADMIN_APPROVED && (!accessGranted || now > accessUntil)`; sin caché → permite. `outbox-proxy` la aplica a `POST /api/sales` ANTES de encolar (también offline) y responde 403 `SUBSCRIPTION_INACTIVE`; los gastos y lo ya encolado no se tocan.
- **403 `SUBSCRIPTION_INACTIVE`** (`apiClient` → `subscriptionGate`): pantalla bloqueante; NO cierra sesión ni revoca la caja. El outbox sigue subiendo (`/api/sync/batch` siempre se permite) y el `syncer` no olvida el token ante ese 403. Se desbloquea solo cuando una consulta EN VIVO del entitlement vuelve con acceso.

### Caché con ETag y stock en vivo (branch: feature/cache-redis-multitenant)

Consume el ETag/304 y el delta de stock de `omero-backend` (caché Redis multi-tenant). Specs en `AiBuild/feature/cache-redis-multitenant/`.

- **Quién posee el ETag:** en **web** el navegador (revalida solo; `useEntitlement` ya no usa `no-store`). En **desktop** el Next local: guarda el ETag por tenant en SQLite (migración v3, tabla `etags`; el entitlement lo guarda en su JSON), manda su propio `If-None-Match`, **descarta el del navegador** y **no deja salir** el `ETag` (el body se ajusta con pendientes del outbox, un 304 del navegador mostraría stock viejo).
- **304 en desktop:** se sirve desde SQLite como 200 con `X-Omero-Cache: fresh` (**no** `hit`: `hit` = sin conexión, dato posiblemente viejo; `useEntitlement` solo desbloquea con dato en vivo). Nunca se manda condicional sin snapshot local.
- **ETag de productos** `"<cat>-<stock>"`: la versión de stock sale de ahí (`lib/catalog/etag.ts`); tras un delta se recompone para que el siguiente ciclo dé 304. `GET /api/products` agrega `X-Omero-Stock-Version`.
- **Stock en vivo:** el evento SSE `stock` (mismo stream de MP) es solo un **disparador**: `useStockSync` (debounce 250 ms, respaldo cada 30 s sin SSE) llama `useProducts.syncStock()` → `GET /api/products/stock?since=`; en desktop esa ruta pasa por `catalog-proxy` (kind `stockDelta`): fusiona en SQLite y ajusta con pendientes. 410/error → catálogo completo (máx. 1 cada 5 min); reconciliación completa cada 30 min.
- **Syncer:** delta primero, después `If-None-Match` por ruta (products, promotions, settings; no medios de pago ni clientes). Backend viejo (sin ETag/delta) = comportamiento anterior.
- **Dependencia backend:** el ticket SSE exigía permiso de MP; un PR aparte lo abre a `PERM_PRODUCTOS_VER` filtrando `payment`/`status` por canal. Sin él, quien no tiene permiso de MP se actualiza por el respaldo de 30 s.

### Productos por peso, por unidad + peso y balanza (added 2026-10-06, branch: feat/productos-peso-unidad)

Contrato y decisiones en `omero-backend` (CLAUDE.md, "Productos por peso y por unidad + peso") y
`omeroShop/AiBuild/feature/productos-peso-unidad/`. **Requiere el backend con V24 desplegado antes**: contra un backend
anterior una cantidad decimal falla.

- **`web/src/lib/quantity.ts`** — espejo de `QuantityMath` del backend y de `lib/quantity.ts` del admin; los tres corren
  los mismos casos (`lib/__fixtures__/quantity-cases.json`). Formatos: `UNIT`, `GRAMS` (por peso; stock, costo y precio
  **por kg**) y `MIXED` (por kg, y además se vende por unidad con `unitWeightKg`). Redondeos: dinero a centavos, kilos a
  gramos. Un producto sin `saleFormat` (backend anterior, caché vieja) es `UNIT`.
- **Carrito** (`app/pos/lib/cartLines.ts`, `useCart`): una línea por unidad por producto (se acumula, como siempre) y
  **una línea por pesada** (`saleUnit: 'KG'`, nunca se acumulan ni entran en promociones). Las unidades de un `MIXED`
  llevan `stockPerUnit` (kg que descuenta cada una). `fixedTotal` = el importe vino de la etiqueta de la balanza.
- **Panel de peso** (`app/pos/lib/weightEntry.ts` + `WeightEntryModal`): se abre al ingresar un producto con peso y
  **no deja agregarlo sin kilos o unidades**. Solo teclado numérico: dígitos, `.`, `⌫`, `*` kg↔g, `/` peso↔unidades
  (solo `MIXED`), `Enter`/`+` agrega, `Esc` cancela. 100 kg o más pide un segundo Enter. `*` sobre la última pesada
  del carrito reabre el panel para corregirla. La caja recuerda kg/g y, por producto mixto, la última pestaña
  (`localStorage`: `pos_weight_grams`, `pos_mixed_tab_<code>`). Mientras está abierto, `handleKeyPress` no deja pasar
  ninguna tecla al resto del POS.
- **Stock**: siempre en la unidad base del producto (`stockInCart`): se bloquea si lo cargado más lo que ya está en el
  carrito supera el stock (misma política que con unidades).
- **Balanza** (`web/src/lib/scale/`): motor genérico de plantillas EAN-13 (`template.ts`; dígitos = prefijo fijo, `P`
  PLU, `I` importe, `C` peso) + perfiles por marca (`profiles/systel.ts`, `registry.ts`). **Para sumar una marca: un
  archivo en `profiles/` y una línea en `registry.ts`.** La configuración sale de las claves `scale_*` del negocio
  (`useScaleConfig`; el `syncer` las cachea para leer etiquetas sin conexión). Con la balanza activada, un código de
  13 dígitos que ningún producto tiene como código de barras se interpreta como etiqueta
  (`app/pos/lib/scaleScan.ts`): busca el producto por `scalePlu` y agrega la pesada sin abrir el panel. Con importe
  en la etiqueta se cobra **ese importe** y el peso se deduce del precio por kg (solo para el stock).
- **Venta** (`useSales.buildSalePayload`, `outbox-proxy.parseSale`): cada ítem lleva `saleUnit` y `stockQuantity`
  (lo que descuenta en la unidad base; lo usa `outbox-store.activeSaleQuantities` para el stock mostrado y el backend
  lo ignora). Cantidad decimal solo con `saleUnit: 'KG'` y hasta 3 decimales. Un payload sin esos campos (venta ya
  encolada antes de actualizar) sigue siendo válido.
- Tests: `lib/quantity.test.ts`, `lib/scale/scale.test.ts`, `app/pos/lib/__tests__/*`, `WeightEntryModal.test.tsx`,
  `useCart`/`useProducts`/`useScaleConfig`/`useSales`, y `app/pos/__tests__/weightFlow.test.tsx` (la pantalla completa
  con teclas reales: peso, mixto, etiquetas y el cuerpo de la venta). La cobertura mínima ahora incluye
  `lib/quantity.ts`, `lib/scale/**` y `app/pos/lib/**`.
- Pendiente: etiquetas de venta por unidad (`21`) y de sumatoria (`22`) — el POS avisa que no las soporta; confirmar
  `scale_amount_decimals` con una etiqueta real de cada negocio.

### Empaquetado del módulo nativo

Hay **tres ABIs distintos**: Node del sistema (dev), Node 20 de Docker/CI y **Electron 40 = ABI 143**. Un `.node` con ABI equivocado no carga.
- `better-sqlite3` **12.11.1 exacta** en `web/` como `optionalDependencies` (la 13.x no publica binarios y exige Node ≥22; Electron 41+ aún sin binarios 12.x).
- `scripts/fetch-native.mjs` baja los binarios de Electron para win32-x64, darwin-arm64 y darwin-x64 a `resources/native/`, verificados contra
  `scripts/native-checksums.json` (`--update` para registrar; revisar el diff). `scripts/verify-native.mjs` los carga con el Electron real.
- `better-sqlite3` se carga con **`createRequire`** (no con un `require` estático): así Turbopack no lo resuelve en build y el modo web/Docker compila
  aunque la dependencia opcional no esté instalada (con `require` estático el build de Docker fallaba: `Module not found`). Consecuencia: Next **no lo traza**
  al standalone; `prepare-frontend.mjs` copia explícitamente `lib/` y `package.json` (~60 KB) desde `web/node_modules`, sin el `.node` (ABI de Node).
  En runtime se usa `OMERO_SQLITE_BINDING` (`better_sqlite3-${platform}-${arch}.node`, elegido por `process.arch`; el DMG universal lleva los dos de macOS).

## Dev vs. Packaged Behavior

**Dev** (`npm run dev`): Electron carga `OMERO_POS_URL` (default `http://localhost:3000/pos`) y **no** administra procesos; hay que levantar `npm run dev:web` aparte (`web/.env.local` desde `web/.env.example`). `./dev.sh up` levanta el Next de `omero` también en :3000: usar `PORT=3001` para el POS de este repo.

**Packaged**: splash → elige puerto libre (3000 preferido; si no, otro, **sin diálogo**) → `startFrontend(port)` con `OMERO_RUNTIME=desktop` y `BACKEND_URL` (env override > `resources/build-config.json`) → `waitForFrontend(port)` (falla rápido si el Next muere y reintenta en otro puerto, hasta 4 veces) → ventana en ese puerto. Cualquier falla definitiva: diálogo simple para el cajero (sin mencionar logs), splash cerrado y `app.exit(1)`; el detalle queda en `main.log`. Si no hay URL de backend: diálogo "Configuración incompleta".

## Environment Variables

| Variable | Dónde | Propósito |
|---|---|---|
| `OMERO_RUNTIME` | Next | `web` \| `desktop`, obligatoria (Electron inyecta `desktop`) |
| `BACKEND_URL` | Next / Electron | Origen del omero-backend (sin path). En desktop es override del default del build |
| `PROXY_TIMEOUT_MS` | Next | Timeout hasta headers (default 30000) |
| `OMERO_DEFAULT_BACKEND_URL` | build | Se embebe en `resources/build-config.json` |
| `OMERO_DATA_DIR` | Next (desktop) | Carpeta de las bases SQLite. Electron: `<userData>/catalog-cache`. Dev sin definir → `web/.data`; producción sin definir → sin caché |
| `OMERO_SQLITE_BINDING` | Next (desktop) | Ruta al `.node` de Electron; sin definir se usa el binding por defecto (dev con Node del sistema) |
| `CATALOG_SYNC_INTERVAL_MS` | Next (desktop) | Refresco de la caché (default 300000) |
| `OMERO_DEVICE_ID/NAME/PLATFORM`, `OMERO_APP_VERSION` | Next (desktop) | Identidad de la caja; los inyecta Electron (sin `OMERO_DEVICE_ID` válido no hay sesión de dispositivo) |
| `OMERO_DEVICE_SECRETS`, `OMERO_DEVICE_PERSIST` | Next (desktop) | Secretos descifrados por Electron (JSON por tenant) y si se pueden persistir (`1`/`0`); **no definir a mano en producción** |
| `OMERO_POS_URL` | Electron dev | URL de la ventana |
| `BETTERSTACK_TOKEN` | Electron | Logs remotos opcionales |

No definir `NEXT_PUBLIC_API_URL` en el POS (mismo origen + proxy).

## Bundled Resources

`electron-builder` empaqueta desde `resources/` (todo generado, ignorado por git):
- `frontend/` — Next standalone (`npm run prepare:frontend`: `web/.next/standalone` + `.next/static` + `public`)
- `native/` — binarios de better-sqlite3 (ABI de Electron) por plataforma/arquitectura (`npm run fetch:native`)
- `build-config.json` — `{ defaultBackendUrl }` (`npm run build:config`)
- `betterstack.token` (opcional, gitignored)

## Build Targets

- **Windows**: `release/omero-pos-setup.exe` (NSIS x64). **macOS**: `release/omero-pos.dmg` (universal).
- Sin firma de código. CI: `.github/workflows/installer.yml` (tags `v*.*.*`); publica en DonWeb (`https://downloads.omero.ar/pos/` o `.../pos/beta/`). Requiere `OMERO_BACKEND_URL_PRODUCTION` / `OMERO_BACKEND_URL_BETA` y secrets `DONWEB_SSH_*`.

## Key Gotchas

- **npm 10.9 (arborist)** falla con `Cannot read properties of null (reading 'edgesOut')`: `.npmrc` con `legacy-peer-deps=true` en la raíz y en `web/`. `npm ls` no muestra peers inválidos.
- **Next no termina el proceso si falla `instrumentation`**: por eso `instrumentation-node.ts` hace `process.exit(1)` si la env es inválida (Railway reinicia; Electron lo detecta).
- **El POS copiado diverge de `omero`**: no arreglar solo en un lado sin decidir; origen y commit en `web/README.md`.
- **Sesión no compartida** con el admin (orígenes distintos): el cajero inicia sesión en el POS.
- **Electron 40** (Node 24, ABI 143): 33 estaba fuera de soporte. Electron ≥38 exige **macOS 12+**. Subir de versión implica revisar los binarios de `better-sqlite3` (ABI) y `native-checksums.json`.
- **No usar `npm ci --omit=optional`** en el Dockerfile del POS: omite TODAS las optionals, incluidas las binarias de Tailwind 4 (`lightningcss-*`) y de SWC de Next, y rompe el build.
- **`resources/` en macOS** es `Contents/Resources`, no `dirname(exe)/resources`: usar siempre `RESOURCES_DIR` (`main/paths.ts`). La fase 1 asumía Windows.
- **SQLite y orden:** `upsert` usa `ON CONFLICT DO UPDATE`; `INSERT OR REPLACE` borra y reinserta la fila y la mueve al final, alterando el orden de la lista del backend.
- **Auto-updater** consulta el feed genérico en `downloads.omero.ar` (solo avisa; sin firma de código no instala solo).
- Solo F1 se bloquea en Electron; el resto del filtrado está en el renderer (`useKeyboard.electron.ts`).
- Windows: `javaw.exe`/JRE ya no existen; no debe aparecer ningún proceso `java`.
- **Puerto y errores de arranque:** el usuario final no es técnico; nada de puertos/logs en los diálogos. `listen UNKNOWN 127.0.0.1:3000` se vio en Windows aunque el sondeo del main decía libre → por eso el reintento en otro puerto. El splash es `alwaysOnTop` y tapaba el diálogo de error (parecía colgado): `failStartup` lo destruye antes. Hay `requestSingleInstanceLock` (antes el "puerto en uso" hacía de guardia). Logs: `%APPDATA%\omero-pos\logs\main.log` (ver README, "Soporte y logs").

## Pendientes registrados

- Eliminar `/pos` de `omero` tras validar este POS.
- Idea futura: tabla de sobreventas (hoy el stock se limita a 0 y no queda registro de lo vendido de más).
- Node 20 (Docker/CI del POS web) está fuera de soporte; el desktop corre en Node 24. Base SQLite sin cifrar (SQLCipher fuera de alcance).

## SDD Features

### pos-standalone-next-web-mode (added 2026-09-21, branch: feature/pos-standalone-next-web-mode, commit b8f58be)

#### What it does
Fase 1 de separar el POS del admin: `omero-electron` contiene el Next del POS (`web/`) que corre en modo **web** (Railway) o **desktop** (Electron, sin Java) y en ambos reenvía `/api/*` al `omero-backend` de Railway con un proxy en runtime.

#### Key files
- `web/src/lib/backend-proxy.ts` — `proxyToBackend()`: proxy con streaming (SSE/multipart), anti-SSRF, sin `Origin`/`Referer`.
- `web/src/lib/runtime.ts` — `getRuntime()`, `getBackendUrl()`, `getProxyTimeoutMs()` (leen `process.env` al llamarse).
- `web/src/instrumentation-node.ts` — valida el entorno al arrancar y sale con código 1 si es inválido.
- `web/src/app/api/[...path]/route.ts` y `api/%5Flocal/health/route.ts` — proxy y readiness local.
- `main/process-manager.ts`, `main/config.ts`, `main/build-config.ts` — Electron levanta el Next local; `resolveBackendUrl()`.
- `scripts/prepare-frontend.mjs`, `scripts/write-build-config.mjs` — empaquetado del instalador.
- `web/Dockerfile`, `.github/workflows/installer.yml`.

#### Technical decisions
- Proxy como route handler en runtime (no `rewrites`): permite override de `BACKEND_URL` en desktop y es la base de las fases 2-3.
- No se reenvía `Origin`/`Referer`: el backend aplica CORS por lista y rechazaría el origen del POS.
- Dos paquetes (`main/` CommonJS y `web/` ESM), npm en ambos, `legacy-peer-deps` por bug de arborist.
- POS duplicado desde `omero` (no compartido) hasta el rediseño; el origen se documenta en `web/README.md`.
- Modo por `OMERO_RUNTIME` explícito; `BACKEND_URL` solo origen, validado igual en Electron y Next.

#### How it works
Desktop: `main.ts` verifica el puerto 3000 → `startFrontend()` forkea `resources/frontend/server.js` (`OMERO_RUNTIME=desktop`, `BACKEND_URL`) → `waitForFrontend()` consulta `/api/_local/health` → abre `localhost:3000/pos`. Web: el mismo standalone en Railway. El navegador llama `/api/*` del mismo origen; `proxyToBackend` construye el destino con el origen de `BACKEND_URL`, filtra headers, transmite el body y devuelve la respuesta (descomprimida, sin `content-encoding`).

#### Useful commands
```bash
npm --prefix web run check        # typecheck + tests (92) con cobertura
npm run check                     # Electron: typecheck + tests (16)
OMERO_DEFAULT_BACKEND_URL=https://<backend> npm run build:win
docker build web/                 # imagen del modo web
```

#### TODOs / Technical debt
- [ ] Eliminar `/pos` de `omero` tras validar este POS (PR aparte); `NEXT_PUBLIC_POS_URL` ya está en la rama `feat/pos-external-url` de `omero`.
- [ ] Verificación manual: instalador Windows/macOS y deploy en Railway (`AiBuild/.../done/manual-checklist.md`).
- [ ] CI de PR (solo hay workflow por tags); `middleware.ts` usa la convención deprecada de Next 16.
- [ ] Fases 2 (SQLite caché), 3 (outbox, `mp_offline`, ventas a revisar) y 4 (sesión de dispositivo larga).

**Archivo de specs:** `AiBuild/feature/pos-standalone-next-web-mode/done/`

### pos-sqlite-catalog-cache (added 2026-09-21, branch: feature/pos-sqlite-catalog-cache, commit dea94ac)

#### What it does
Fase 2: en modo desktop el Next del POS mantiene una **caché SQLite de solo lectura del catálogo** (productos y promociones, una base por tenant) y la sirve cuando el backend no responde; el POS avisa "Sin conexión" con un botón que solo verifica la conexión. Incluye la actualización de Electron 33 → 40. Detalle en las secciones "Caché SQLite del catálogo" y "Empaquetado del módulo nativo" de este archivo.

#### Key files
- `web/src/lib/data-layer.ts` — `handleApiRequest()`: web → proxy directo; desktop → `proxyWithCatalog` (punto de extensión de la fase 3).
- `web/src/lib/catalog/{cache-policy,tenant,migrations,sqlite-store,store-registry,catalog-proxy,syncer,connectivity,snapshot,types}.ts`.
- `web/src/app/api/%5Flocal/{connectivity,cache}/route.ts` — endpoints locales.
- `web/src/app/pos/{hooks/useConnectionStatus.ts,components/ConnectionStatus.tsx,page.tsx}` y `web/src/shared/contexts/auth.tsx` (logout borra la caché).
- `main/{paths,process-manager}.ts`, `scripts/{fetch-native,verify-native,prepare-frontend}.mjs`, `scripts/native-checksums.json`.

#### Technical decisions
- Snapshot completo por sync (el backend no tiene `updatedSince` y borra físicamente); guarda el JSON crudo para servir el DTO exacto.
- `better-sqlite3` 12.11.1 exacta, opcional, cargada con `createRequire`; binarios de Electron (ABI 143) por plataforma/arquitectura con checksum fijado.
- Electron 40 (33 sin soporte); techo por disponibilidad de binarios de `better-sqlite3` 12.x. `node:sqlite` sigue experimental.
- El tenant sale del JWT sin verificar la firma y solo elige el archivo local; el token vive solo en memoria.
- Limitación aceptada: JWT de 1 h sin renovar (lo resuelve la fase 4).

#### How it works
El route handler `/api/*` llama a `handleApiRequest`. En desktop, para las 3 lecturas de catálogo hace read-through: 200 → actualiza SQLite; 502/503/504 con datos locales → 200 con `X-Omero-Cache: hit`; otros estados pasan sin tocar. Un syncer en el proceso del Next refresca cada 5 min y, tras un fallo, sondea `/api/health` cada 30 s. El header del POS consulta `/api/_local/connectivity` (30 s, eventos online/offline). Cualquier fallo de la caché degrada a pass-through.

#### Useful commands
```bash
npm --prefix web run check     # typecheck + 299 tests con cobertura
npm run fetch:native           # binarios de better-sqlite3 para Electron (--update para registrar checksums)
npm run verify:native          # los carga con el Electron real (ELECTRON_RUN_AS_NODE)
OMERO_DEFAULT_BACKEND_URL=https://<backend> npm run prepare:app   # arma resources/ sin electron-builder
```

#### TODOs / Technical debt
- [ ] Verificación manual: Electron 40 (numpad/F1/foco), aviso en pantalla, instaladores Windows y macOS (arm64 e Intel) — `AiBuild/.../done/manual-checklist.md`.
- [ ] Fase 3: outbox de ventas/gastos, `mp_offline`, ventas a revisar en admin, stock en 0. Fase 4: sesión de dispositivo de semanas.
- [ ] Node 20 (Docker/CI del POS web) fuera de soporte; `electron-builder` 25 sin probar empaquetando con Electron 40; base SQLite sin cifrar.
- [ ] Eliminar `/pos` de `omero`; `middleware` → `proxy` de Next 16.

**Archivo de specs:** `AiBuild/feature/pos-sqlite-catalog-cache/done/`

### roles-permisos-fundacion (added 2026-09-22, branch: feature/roles-permisos-fundacion)

#### What it does
Mismo catálogo de permisos que `omero`/`omero-backend`, disponible en el contexto de auth del POS de
escritorio. Contrato completo en `omero-backend` (ver su CLAUDE.md, sección "Sistema de permisos
granulares"). No gatea ninguna acción del POS todavía — no existe ninguna hoy — queda la
infraestructura lista para cuando se decida cuál requiere permiso (spec futuro).

#### Key files
- `web/src/shared/permissions.ts` — copia idéntica de `omero/src/shared/permissions.ts` (mismo
  backend, mismo catálogo), con su propio `permissions.contract.test.ts`.
- `web/src/shared/hooks/useHasPermission.ts` — sobre `useAuth().user.permissions`.
- `web/src/lib/device/device-client.ts` (`DeviceUser`) y `web/src/shared/types/auth.ts` (`User`) —
  suman `permissions: string[]`.

#### Technical decisions
- **Los permisos SÍ se actualizan en cada rotación silenciosa de la sesión de caja** (no recién al
  relogin del cajero, a diferencia de la web): `DeviceTxService.refresh` en el backend ya devolvía
  `user` fresco en cada rotación antes de este spec — se le sumó `permissions` con el mismo criterio.
  Con una sesión de 14 días, esperar al relogin para propagar una revocación sería demasiado lento.
- Catálogo duplicado a mano (no compartido vía paquete) — mismo criterio que el resto del POS
  ("copiado desde `omero`, no compartido hasta el rediseño", ver `web/README.md`).

#### How it works
`session-api.ts` (`/api/_local/session/refresh`) y `device-session.ts` pasan `user` (con
`permissions`) tal cual lo devuelve `omero-backend` — no hay mapeo campo por campo, es un passthrough
genérico. `deviceSession.ts` (renderer) lo guarda con `setSession()` igual que el resto de la sesión.

#### Useful commands
```bash
npm --prefix web run check     # typecheck + tests con cobertura
```

#### TODOs / Technical debt
- [ ] Definir qué acciones del POS empiezan a requerir permiso (anular venta, descuento, precio
  libre) cuando exista la UI de gestión de roles (`roles-permisos-autogestion`, spec futuro).

**Archivo de specs:** `omero-backend/AiBuild/feature/roles-permisos-fundacion/done/`

## SSE de Mercado Pago con ticket (perf memoria fase 1)

`web/src/lib/mpEvents.ts` (usado por `useMercadoPagoEvents`) pide un ticket de un solo uso con `POST /api/mercadopago/events/ticket` (pasa por el proxy directo; NO matchea el outbox, que solo captura `POST /api/sales` y `/api/expenses`) y abre `EventSource(.../api/mercadopago/events?ticket=)`. En `onerror` cierra y reconecta con ticket nuevo y backoff exponencial 1→60 s con jitter (reset al abrir). Sin red el ticket falla (502 del proxy) y simplemente se reintenta; 403 espera el backoff máximo.

Ojo: `POST /api/mercadopago/events/ticket` debe estar en la lista blanca del backend (`DeviceScopeFilter.POS`), si no la caja (scope=pos) recibe 403 y el SSE nunca conecta. Espejado en `allowlist.contract.test.ts`.

### Conciliación MercadoPago N↔N: el POS es SOLO LECTURA (branch: feature/mp-conciliacion-multiple)

El backend (V40) concilia N↔N con montos (una venta o cobro de crédito con varias transacciones y una transacción repartida entre varios destinos, cada vínculo con su monto). **Conciliar (vincular, quitar, validar, reiniciar) se hace solo desde el admin de `omero`; la caja no concilia.**
- `MpTransactionsModal` (tecla `T`) lee únicamente `GET /api/mercadopago/transactions` (permiso `POS_MERCADOPAGO_VER`, ya permitido a la caja) y muestra por transacción: vínculos (`Venta #id` / `Cobro de crédito` con su monto), `Vinculado` y `Sin repartir` (`links`, `linkedAmount`, `unallocatedAmount`), y el chip `Sin relacionar` / `Parcial` / `Relacionada`. Sin acciones ni pestañas; el teclado es el de siempre (↑/↓ desplazan, Esc cierra). Con un backend viejo (sin `links`) cae a `saleId`/`saleTotal`.
- **Allowlist de la caja**: no incluye `/api/mercadopago/sales`, `/credit-payments`, `/links` ni `validate`/`reset` (test en `allowlist.contract.test.ts`). No hay cliente HTTP de conciliación en el POS ni permisos `MERCADOPAGO_VER`/`MERCADOPAGO_CONCILIACION_GESTIONAR` usados en la caja.
- Las rutas de MP no se cachean ni van al outbox (la lectura siempre es en vivo).
- Tests: `MpTransactionsModal.test.tsx`.

### Formato de importes (lib/money.ts, added 2026-10-11)

Todo importe se muestra con **dos decimales** y los separadores de la región del negocio: `$ 1.234.567,89` en
Argentina. Usar siempre `formatMoney` (con símbolo), `formatAmount` (sin símbolo) o `formatDecimal`/`formatNumber` de
`@/lib/money` — nunca `toLocaleString()` sin locale ni `toFixed(2)` para mostrar (dependen del idioma del equipo y en
una caja con Windows en inglés salía `1,234.5`). La región sale de la zona horaria del negocio (clave `timezone`,
`localeForTimeZone`) y la moneda de la clave `currency`; la carga `tenantTime` las aplica con
`setMoneyLocaleFromConfig` y quedan guardadas en el navegador (`omero_money_locale`), así la primera pantalla ya sale
con el formato correcto. Default: `es-AR` / `ARS`. `lib/quantity` usa los mismos separadores para kilos y unidades.
Mismo `money.ts` en `omero` y `omero-electron/web`.

### Login con clave numérica (branch: feature/login-clave-rapida)

Backend: ver `omero-backend/CLAUDE.md` ("Login con clave numérica"). La primera vez en una caja el login es SIEMPRE email + contraseña.

- **Pista de login** (`lib/login-hint/store.ts` + `/api/_local/login-hint` + renderer `lib/loginHint.ts`): tras cada login exitoso (`AuthProvider.login`) se guarda `{tenantId, quickKeyLoginEnabled}`. Desktop: archivo `<OMERO_DATA_DIR>/login-hint.json` (userData, sobrevive a reinicios y al logout; NO localStorage porque su origen incluye el puerto, que puede cambiar). Web: `localStorage`. No es secreto.
- **`LoginForm`:** con pista y `quickKeyLoginEnabled`, el campo pasa a "Email o clave" (`type=text`). `classifyIdentifier`: solo dígitos con largo en [min, max] (6–10, o lo que informe `GET /api/auth/login-options/{tenantId}`) = clave → se oculta la contraseña y se envía `POST /api/auth/login-key {tenantId, key}`; cualquier otra cosa = email + contraseña. El flag se refresca al montar (sin conexión vale el último conocido).
- **Desktop:** `session-proxy` intercepta también `/api/auth/login-key` (registra la caja y oculta el `deviceSecret`, igual que el login con email).

## Crédito/fiado y permiso `POS_CREDITO_USAR`

El snapshot SQLite de medios de pago es por tenant, no por usuario: `catalog-proxy.filterPaymentMethodsBody` saca el medio `CREDIT` al servirlo offline si el JWT (claim `permissions`, sin verificar firma: solo UX) no trae `POS_CREDITO_USAR`, y la UI (`usePaymentMethods(canCredit)` + `checkoutMethods`) lo vuelve a filtrar. El backend es quien rechaza de verdad (403 `CREDIT_PERMISSION_REQUIRED`; en outbox la venta queda a revisar con `CREDIT_NOT_ALLOWED`/`CREDIT_METHOD_DISABLED`).

### UI de clientes y crédito en el POS (portada de `omero`)

`CustomerPicker`/`CustomerList`/`ClientsCreditModal`, `PaymentModal` (paso "elegí el cliente", `collectStep`), `useCustomers`/`useCustomerPicker`/`useCreditCollection`, `usePayment` (`collect*`, `creditCustomer`), tecla `C` ("Clientes con crédito", exige `POS_CREDITO_USAR`) y bloque de crédito en el resumen del día. `lib/customersApi.ts` tiene SOLO las rutas permitidas a la caja (lista `?onlyActive=true`, detalle, `quick`, `credit/collect`); el resto de la API de clientes es del admin.
- **Offline**: lista y detalle salen de la caché SQLite (el detalle solo si el cliente se consultó antes con conexión; si no, error claro). El cobro de deuda va SIEMPRE al outbox (`CREDIT_COLLECTION`, responde `queued` con `debtAfter` aproximada). La venta a crédito lleva `customerId` y va por el outbox como cualquier venta.
- **Sin soporte offline: alta rápida de cliente** (`POST /api/customers/quick`): el código lo asigna el backend, así que sin conexión se muestra "Sin conexión: no se puede crear un cliente nuevo ahora…". Decisión: no se inventa un alta local.
- Tests: `app/pos/__tests__/creditFlow.test.tsx` (pantalla completa con teclas), `PaymentModal.test`, `utils/credit.test`, `lib/customersApi.test`, `hooks/__tests__/useCustomers.test`.

## Guías de uso (onboarding in-app) — obligatorio en cada feature

Cada herramienta de Omero tiene una guía visual que explica **para qué sirve** y muestra **el paso a paso** la primera vez que el usuario entra. Spec: `AiBuild/feature/onboarding-guias/` (y `AiBuild/comunicaciones-onboarding-metricas.md` para el programa completo).

**Al crear una herramienta nueva o cambiar una existente, el trabajo no está terminado sin su guía:**

1. **Herramienta nueva** → crear `web/src/guides/<toolId>.guide.ts` y registrarla en `web/src/guides/index.ts`:
   - `purpose`: una frase (≤ 140 caracteres) de para qué le sirve al negocio, no qué hace técnicamente.
   - `steps`: mínimo 3 pasos, en el orden real de uso, cada uno anclado a un elemento con `data-tour="<toolId>-<paso>"`.
   - Texto en español rioplatense con voseo, imperativo y sin jerga ("Elegí el proveedor", no "Seleccione la entidad proveedor").
   - Estado vacío que enseña (`EmptyStateGuide`): si la herramienta no tiene datos, mostrar qué es y el botón para crear el primero.
2. **Cambio visible en una herramienta** (paso nuevo, campo nuevo, flujo distinto) → subir `version` y agregar `changes[version]`. Quienes ya la vieron reciben solo "Qué cambió".
3. **No borrar ni renombrar un `data-tour`** sin actualizar la guía que lo usa (el test de anclas falla si un `target` no existe).
4. **Spec SDD**: la spec funcional (`AiBuild/.../functional-spec.md`) incluye la sección **"Paso a paso para el usuario"**, fuente del texto de la guía.
5. **Métricas**: la pantalla usa `useToolGuide('<toolId>')`, que registra `tool.opened` y `guide.*`. No inventar nombres de evento: usar el catálogo de `AiBuild/feature/notificaciones-motor/WIP/functional-spec.md`.
6. **Avisos**: si la feature genera un momento que vale la pena comunicar (primer uso, algo que vence, un error del usuario), se agrega un evento al catálogo y una regla del motor; nunca se manda un mensaje armado a mano desde la pantalla.

Mientras `web/src/guides/` no exista (llega con `onboarding-guias`), dejar el paso a paso en `docs/guias/<toolId>.md` con la misma estructura (id, version, purpose, steps con su `data-tour`, changes) para migrarlo después.

Contrato:

```ts
export interface GuideStep { target: string; title: string; body: string; key?: string; waitFor?: 'click' | 'input' | 'route' | 'key' }
export interface ToolGuide {
  id: string                 // 'compras'
  version: number            // subir en cada cambio visible
  app: 'admin' | 'pos'
  route: string              // '/admin/purchases'
  permission?: Permission
  title: string
  purpose: string            // ≤ 140 caracteres
  media?: string             // WebM de 5–10 s en /public/guides
  steps: GuideStep[]
  changes?: Record<number, string[]>
}
```

**Particularidades del POS** (`web/src/guides/`): los pasos se piensan por teclado (`key`: `I` abrir caja, `Tab` cerrar, `000` precio libre, con `waitFor: 'key'`); una guía **nunca** se dispara con una venta en curso ni tapa el carrito; `Esc` durante una guía no debe llegar al handler del POS; los avisos in-app del POS son solo banner (y modal de suspensión con el carrito vacío).
## Promociones v2: vigencia y escalones en la caja (branch: feature/promociones-v2)

Backend: ver `omero-backend/CLAUDE.md` ("Promociones v2"). Cada promo de `GET /api/promotions` puede traer `startsAt`/`endsAt`, `days` (1=lunes..7), `timeFrom`/`timeTo` ("HH:mm") y `schedule`.
- **Vigencia:** `lib/promotions/schedule.ts` → `isPromotionActiveNow(promo, now, timeZone)` (puro). `usePromotions.detectApplicablePromotions` lo evalúa en cada cálculo del carrito con `new Date()` y `getTenantTimeZone()` (hora del negocio, no la del equipo); las promos fuera de vigencia no se detectan ni se aplican. La caja ignora `schedule` (puede venir viejo por un 304) y recalcula con los campos. Sin campos = siempre activa. La franja solo rige si vienen `timeFrom` y `timeTo`.
- **Carrito y cobro:** un carrito con productos se actualiza cada segundo si hay promociones con vigencia. Al abrir el cobro se recalcula en el instante y se conservan esas líneas durante el pago para mantener el total informado al cajero.
- **Escalones (VOLUME):** el producto se repite en `products` con distinto `minQuantity`; `lib/promotions/tiers.ts` → `pickTier` elige el más alto alcanzado y su precio rige para TODAS las unidades.
- **Offline / allowlist:** la caché guarda el JSON crudo (los campos viajan solos); no hay rutas nuevas.
- Tests: `lib/promotions/*.test.ts` y `hooks/__tests__/usePromotions.test.ts`, con `lib/__fixtures__/promo-cases.json` (copia del backend: mantener idéntico).


## App de caja Android (`mobile/`)

Proyecto aparte (Capacitor 9 + React 18 + Vite), habla directo con el backend (no usa el proxy de `web/`). Lógica de
dominio copiada de `web/` en `mobile/src/domain`: si cambiás reglas de cantidad, balanza, promociones o caja en `web/`,
revisá la copia. Rutas nuevas que llame la app → `DeviceScopeFilter` del backend y `mobile/src/api/allowlist.contract.test.ts`.
`npm install` usa `legacy-peer-deps` (`mobile/.npmrc`); el CLI de Capacitor pide Node 24+. Ver `mobile/README.md` y
`AiBuild/feature/caja-android/`.

## Apertura y cierre de caja (branch: feature/caja-apertura-cierre)

Backend: ver `omero-backend/CLAUDE.md` ("Apertura y cierre de caja"); contrato y fuente de verdad en `omero-backend/AiBuild/feature/caja-apertura-cierre/WIP/api-contract.md` (después de `sdd-finish`, en `done/`). Acá "caja" es la **sesión de caja** (la abre y la cierra un usuario en este equipo) y el equipo es la **terminal**. Todo queda detrás de `cash_control_enabled` (default apagado): con el flag apagado, o sin `POS_CAJA_ABRIR`, el POS no hace ninguna request de caja, las ventas salen exactamente como antes, TAB abre el `DailySummaryModal` de siempre y la tecla I no hace nada.

- **Flujo**: tecla **I** = Iniciar caja (`OpenCashModal`, propone el fondo `suggestedOpeningAmount`; `null` = "a definir" porque hay un cierre pendiente) o apertura **automática** al tipear/escanear un código sin caja abierta (en segundo plano, con reintento a los 30 s: **la venta nunca se frena por la caja**; si no se pudo abrir sale sin caja y el backend la asigna a la caja automática del día). Estado `none | open | closing-pending` (`useCashSession`); puede haber a la vez una abierta y un cierre pendiente de la anterior. `CashStatusBadge` en el header (abierta desde, fondo, aviso de `cash_open_warning_hours`, cierre pendiente). TAB abre `CashSummaryModal` (resumen de **esa caja**, no del día) con "Finalizar caja" (F): hace el **corte** (`closing/start`, la caja pasa a `CLOSING`) y las ventas siguientes van a una caja nueva (`cutSessionId` en la apertura). Un solo cierre pendiente por usuario y terminal: intentar finalizar la nueva antes muestra "Primero terminá el cierre de la caja del dd/mm hh:mm".
- **Vínculo con la caja** (`lib/cash/movementLink.ts`): `useSales`, `useExpenses` y `useCreditCollection` agregan `cashSessionId` (y en el outbox `cashTerminalKey`) a lo que cargan. Los gastos de la tecla `.` no mandan medio de pago (efectivo); el `paymentMethodId` (sin medio = efectivo) solo viaja en los gastos cargados dentro del cierre. Terminal (`lib/cash/terminal.ts`): desktop = el id de la caja registrada (`GET /api/_local/terminal`, tipo `DESKTOP`); navegador = UUID en `localStorage` `omero_terminal_id` (tipo `WEB`, con respaldo en memoria si el storage falla).
- **Asistente de cierre** (`CashClosingWizard`, `useClosingWizard`, lógica pura en `app/pos/lib/closingWizard.ts`; Modal oscuro sin cerrar con Esc, 100 % por teclado numérico): `summary` → `count` (efectivo contado) → `expenses` → `purchases` → `withdrawals` (Casa, con `cash_home_label`, y apartados con su monto sugerido) → `remaining` (negativo no se confirma) → `confirm`, y la pantalla extra "Hay una diferencia" **solo** si `cash_difference_check_enabled` y el umbral del signo está definido y se supera (`needsReview`, mismo criterio que el backend; offline usa la config cacheada). El POS manda lo que carga el cajero y su estimación (`posExpectedCash`, auditoría); el backend recalcula.
- **Cálculo** (`lib/cash/cashMath.ts`): espejo de `CashMath` del backend, en centavos enteros, con `web/src/lib/cash/__fixtures__/cash-cases.json` **idéntico** al del backend (y al del admin): si cambia una regla, cambiarlo en los tres repos. Sirve para el esperado offline (`lib/cash/summary.ts`: resumen del backend + ventas pendientes del outbox).
- **Cierre a ciegas** (`cash_show_expected=false`): el POS no muestra el efectivo esperado ni antes de contar, **aunque el backend lo mande** (usuario con `CAJAS_VER`). Hasta que el cajero llega a la confirmación se oculta además todo lo que permitiría reconstruirlo: fondo inicial (también en el badge), total de ventas, ventas y cobros en efectivo, gastos, compras y apartados; solo se ven las ventas por medios que no son efectivo. Al llegar a la confirmación (donde aparecen el esperado y la diferencia) **el efectivo contado queda bloqueado** (`countLocked`, también en el borrador): se corrige desde el admin; gastos, compras y retiros siguen editables.
- **Borrador de cierre** (`lib/cash/draftStore.ts`): se guarda en cada paso y se puede retomar sin conexión y después de cerrar sesión (el logout **nunca** lo borra; solo se borra cuando el backend confirma el cierre). Desktop → tabla `cash_drafts` del outbox SQLite vía `/api/_local/cash-drafts/{sessionId}` (respaldo `localStorage`); navegador → `localStorage` `omero_cash_draft:{tenant}:{usuario}` (hay un solo cierre pendiente por usuario). Guarda `clientId` del cierre (estable entre reintentos: idempotencia), paso, efectivo contado, movimientos y nota (≤500). Con el control apagado el borrador se conserva pero no se ofrece.
- **Outbox desktop** (`lib/outbox/cash-proxy.ts`, `cash-state.ts`, `cash-summary.ts`; `data-layer` los intercepta): `POST /api/cash-sessions`, `.../{id}/closing/start` y `.../{id}/closing` van **siempre** al outbox como `CASH_SESSION_OPEN`, `CASH_SESSION_CLOSING_START` y `CASH_SESSION_CLOSE` (payload armado campo por campo, lista blanca) y responden al instante con el estado local (`queued:true`; el cierre devuelve `{session, closing:null, duplicate:false, queued:true}`). `GET .../current` y `GET .../{id}/summary` consultan al backend y le aplican encima lo pendiente; sin conexión responden con el estado local (`X-Omero-Cache: hit`; `current` puede traer `suggestedOpeningAmount:null` y `userName` vacío). Otros estados (409 control apagado, 401, 403, 404) pasan sin tocar. **Estado local** = lo último que informó el backend + lo ya enviado (plegado en la tabla `cash_state`) + lo PENDIENTE del outbox; lo encolado manda. Cada corte o cierre aceptado por el backend se anota (`cash_end:*` en `outbox_meta`, no se purga) para que una apertura que llega tarde no resucite una caja ya cortada o cerrada (§6 octies). Si el backend responde `DUPLICATE` con otro id en una apertura, el POS remapea. En el navegador no hay outbox: todo va directo al backend. Esquema del outbox **v3** (`outbox-migrations.ts`: amplía el CHECK de `type`, agrega `local_meta`, `cash_drafts` y `cash_state`).
- **Config** (`lib/cash/config.ts`, `useCashConfig`): las claves `cash_*` se leen **una por una** (`GET /api/business/config/{key}`, así el servidor local las sirve desde la caché SQLite sin conexión), al entrar, cada 5 minutos y al volver la conexión; con el control apagado solo se consulta `cash_control_enabled`. Ante un error se conserva lo último conocido; si nunca hubo, el control queda apagado. Los apartados (`GET /api/cash-set-aside-rules`, `POS_CAJA_CERRAR`) reemplazan el cableado "cigarrillo" del resumen del día (que sigue en `DailySummaryModal`, usado solo con el flag apagado).
- **Allowlist y permisos**: el backend suma al scope `pos` las rutas de caja (`allowlist.contract.test.ts` las espeja: si el POS llama una ruta nueva, agregarla en `DeviceScopeFilter.POS` y en ese test). `shared/permissions.ts` suma `POS_CAJA_ABRIR`, `POS_CAJA_CERRAR`, `CAJAS_VER`, `CAJAS_REVISAR`, `CAJAS_CORREGIR` (con su test de contrato).
- **Despliegue y reversión**: orden backend → admin → POS. Con el flag apagado un POS nuevo contra un backend viejo no pide nada de caja. **Revertir el POS a una versión sin outbox v3** hace que la versión vieja vea un esquema más nuevo y **aparte la base del outbox (`<tenant>.outbox.sqlite.corrupt-<timestamp>`) con las ventas pendientes adentro** (nunca se borra, pero hay que recuperarlas a mano). Probar en beta el límite de 32 KB de cabeceras del backend (`server.max-http-request-header-size`) detrás del proxy.
- Tests: `lib/cash/*.test.ts` (`cashMath` con los fixtures, `cashClient`, `draftStore`, `summary`), `lib/outbox/cash-state.test.ts`, `cash-summary.test.ts`, `cash.integration.test.ts` (apertura → ventas → cierre offline, reinicio conserva el borrador, idempotencia, lote partido), `app/pos/lib/__tests__/closingWizard.test.ts`, `app/pos/__tests__/cashClosingFlow.test.tsx` y el contrato de allowlist. Umbral de cobertura 85 % también en `lib/cash` y `lib/outbox`.

### Deuda técnica y límites conocidos (caja)

- El sync del backend no exige `POS_CAJA_*` ni valida el `sourceUserId` más allá de lo documentado en el backend.
- Un gasto offline con un medio de pago que se borró antes de subir se rechaza; un cierre offline que nombra un negocio o una compra borrados también (la caja queda `CLOSING` y el admin la puede cerrar).
- El POS de escritorio **sin la config del negocio en caché** (nunca la leyó con conexión) no oculta nada a ciegas: asume `cash_show_expected=true` y control apagado.
- Un reloj del equipo corregido hacia atrás puede hacer que el backend trate una apertura como tardía (§6 octies).
- Una compra pagada desde la caja por error no se puede deshacer (no hay editar/anular compras).
- Nada de esto se probó todavía a mano en navegador ni en Electron (falta el flujo completo offline → online con el instalador).
