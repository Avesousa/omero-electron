# Omero Caja (Android, base para iPhone)

App de caja para celular: registro e ingreso al negocio, y solo las funciones de la caja (escáner, teclado propio,
lista de productos con carrito, cobro con QR de Mercado Pago y cierre de caja). Habla directo con el omero-backend.

Specs: `AiBuild/feature/caja-android/`.

## Stack

Capacitor 9 + React 18 + Vite + TypeScript + Tailwind 4. Reusa la lógica de dominio del POS (`src/domain`, copiada de
`web/`). Plugins nativos: escáner ML Kit, huella/Face ID, Keystore, vibración, red, preferencias.

## Desarrollo

```bash
cd mobile
cp .env.example .env      # completá VITE_API_URL (sin claves), solo para npm run dev
npm install               # .npmrc ya trae legacy-peer-deps
npm run dev               # en el navegador (sin escáner ni huella)
npm run check             # tipos + tests
```

## Dos versiones: Omero Caja Beta y Omero Caja

| | Omero Caja Beta | Omero Caja |
|---|---|---|
| Para qué | probadores | las tiendas (cuando vos generes la release) |
| Servidor | `.env.beta` (backend de develop) | `.env.produccion` (backend de prod) |
| Android | `ar.omero.caja.beta` | `ar.omero.caja` |
| iPhone | `ar.omero.caja.beta` | `ar.omero.caja` |

Se pueden tener instaladas las dos en el mismo celular. La beta muestra una etiqueta BETA en Panel > Configuración.

```bash
cp .env.beta.example .env.beta              # VITE_API_URL del backend de beta, en https
cp .env.produccion.example .env.produccion  # VITE_API_URL del backend de producción, en https
```

Nada de esto publica en Play Store ni en el App Store, y no usa GitHub Actions.

### Android

```bash
npm run apk:clave         # una sola vez: crea la clave en ~/.omero/ (fuera del repo)
npm run apk:prueba        # Omero Caja Beta → release/omero-caja-beta-<versión>-<build>.apk
npm run apk:produccion    # Omero Caja en APK, para instalar a mano
npm run aab:tienda        # Omero Caja en AAB → release/omero-caja-<versión>-<build>.aab, el que se sube a Google Play
```

Desde la raíz de omero-electron también: `npm run mobile:apk` y `npm run mobile:aab`.

- Necesita Node 24+, JDK 21 y el Android SDK (Android Studio).
- Firma con la clave de `android/keystore.properties`, así cada versión se instala encima de la anterior sin perder
  datos. La contraseña te la pide al armar (o la toma de `OMERO_KEYSTORE_PASSWORD`). Guardá una copia de la clave:
  si se pierde, hay que desinstalar para poner la nueva, y en Google Play hay que pedir un cambio de clave.
- Para Google Play conviene activar la firma de apps de Google y usar esta clave como clave de subida.
- El APK sin clave también arma, con la firma de depuración de tu máquina, y avisa. El AAB no: necesita la clave.
- El APK se manda por WhatsApp, Drive o mail. El celular pide una vez permiso para "instalar apps desconocidas".

### iPhone (TestFlight)

```bash
cp .env.ios.example .env.ios   # y completá APPLE_TEAM_ID
npm run ios:archivo                 # arma Omero Caja Beta sin subir nada
npm run ios:testflight              # arma y sube Omero Caja Beta a TestFlight
npm run ios:testflight:produccion   # arma y sube Omero Caja a TestFlight
```

Desde la raíz de omero-electron también: `npm run mobile:ios`.

- Solo en una Mac con Xcode (con tu cuenta de Apple Developer en Xcode > Settings > Accounts) y CocoaPods.
- Una vez: crear las dos apps en App Store Connect, "Omero Caja Beta" (`ar.omero.caja.beta`) y "Omero Caja"
  (`ar.omero.caja`). El script pone el bundle y el nombre de cada una al armar.
- Cada build de TestFlight dura 90 días. Los probadores internos lo ven al rato; para externos, el primer build pasa
  una revisión corta de Apple.

## Panel

La última pestaña es el Panel: Dashboard (solo para quien tiene el permiso de ver el dashboard) y Configuración
(apariencia, huella, productos, borrar la cuenta, cerrar sesión y datos de la app). El dashboard usa
`GET /api/dashboard/overview` con el período elegido y el anterior; sin conexión muestra lo último guardado y su hora.

Borrar la cuenta (lo piden las dos tiendas) llama a `POST /api/account/deletion`: corta el acceso en el momento y deja
el pedido para borrar los datos a los 30 días. Viene en la rama `feature/borrar-cuenta` de omero-backend.

El backend tiene que aceptar el origen de la app: en Railway (beta) sumá `https://localhost` (Android) y
`capacitor://localhost` (iPhone) a `CORS_ALLOWED_ORIGINS`.

## iPhone desde Xcode (para desarrollar)

La carpeta `ios/` tiene el proyecto de Xcode con el mismo código (`ar.omero.caja`, iOS 16+, solo vertical) y los
textos de permisos de cámara y Face ID. Para probarlo hace falta una Mac:

```bash
npm install
npm run cap:sync:ios      # arma la web y la copia al proyecto
cd ios/App && pod install # el lector usa ML Kit, que solo viene por CocoaPods
cd ../.. && npm run ios:open
```

En Xcode elegí tu equipo en Signing & Capabilities y corré en un iPhone. ML Kit no corre en el simulador de Macs con
chip Apple; probá el lector en un iPhone real.

## Tema claro u oscuro

La app sigue el tema del celular, o queda siempre clara u oscura si se elige en el login (arriba a la derecha) o en
Panel > Configuración > Apariencia. Los colores son los del sistema de diseño de Omero y están en `src/index.css` como nombres por
significado (`bg-surface`, `text-ink-2`, `ring-line`…): usá esos y no colores fijos como `bg-white` o `text-slate-500`.

## Estructura

- `src/api`: cliente HTTP (sobre `ApiResponse`, renovación de sesión ante 401).
- `src/state`: sesión de caja (secreto en el Keystore, JWT en memoria), catálogo guardado en el celular, carrito.
- `src/outbox`: cola de ventas → `POST /api/sync/batch` (idempotente por `clientId`), funciona sin señal.
- `src/native`: wrappers de plugins (con fallback para el navegador).
- `src/features`: pantallas (auth, venta, cobro, caja).
