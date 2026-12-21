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
cp .env.example .env      # completá VITE_API_URL (sin claves)
npm install               # .npmrc ya trae legacy-peer-deps
npm run dev               # en el navegador (sin escáner ni huella)
npm run check             # tipos + tests
```

## Versiones de prueba para mandar a los probadores

Nada de esto publica en Play Store ni en el App Store, y no usa GitHub Actions. Antes, en `mobile/.env`
(copiado de `.env.example`), `VITE_API_URL` tiene que apuntar al backend de beta en https.

### Android (APK)

```bash
npm run apk:clave         # una sola vez: crea la clave de prueba en ~/.omero/ (fuera del repo)
npm run apk:prueba        # → release/omero-caja-<versión>-<build>.apk (y release/omero-caja-prueba.apk, el último)
```

Desde la raíz de omero-electron también: `npm run mobile:apk`.

- Necesita Node 24+, JDK 21 y el Android SDK (Android Studio).
- Firma con la clave de prueba, así cada APK nuevo se instala encima del anterior sin perder datos. La contraseña
  te la pide al armar (o la toma de `OMERO_KEYSTORE_PASSWORD`). Guardá una copia de la clave: si se pierde, los
  probadores tienen que desinstalar para poner la nueva.
- Sin clave también arma, con la firma de depuración de tu máquina, y avisa.
- El APK se manda por WhatsApp, Drive o mail. El celular pide una vez permiso para "instalar apps desconocidas".

### iPhone (TestFlight)

```bash
cp .env.ios.example .env.ios   # y completá APPLE_TEAM_ID
npm run ios:archivo            # arma ios/App/build/OmeroCaja.xcarchive, sin subir nada
npm run ios:testflight         # arma y sube el build a App Store Connect
```

Desde la raíz de omero-electron también: `npm run mobile:ios`.

- Solo en una Mac con Xcode (con tu cuenta de Apple Developer en Xcode > Settings > Accounts) y CocoaPods.
- Una vez: crear la app "Omero Caja" en App Store Connect con el bundle `ar.omero.caja`.
- Cada build de TestFlight dura 90 días. Los probadores internos lo ven al rato; para externos, el primer build pasa
  una revisión corta de Apple.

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
Ajustes > Apariencia. Los colores son los del sistema de diseño de Omero y están en `src/index.css` como nombres por
significado (`bg-surface`, `text-ink-2`, `ring-line`…): usá esos y no colores fijos como `bg-white` o `text-slate-500`.

## Estructura

- `src/api`: cliente HTTP (sobre `ApiResponse`, renovación de sesión ante 401).
- `src/state`: sesión de caja (secreto en el Keystore, JWT en memoria), catálogo guardado en el celular, carrito.
- `src/outbox`: cola de ventas → `POST /api/sync/batch` (idempotente por `clientId`), funciona sin señal.
- `src/native`: wrappers de plugins (con fallback para el navegador).
- `src/features`: pantallas (auth, venta, cobro, caja).
