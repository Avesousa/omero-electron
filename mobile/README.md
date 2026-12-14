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

## APK de prueba (beta)

```bash
npm run apk:beta          # → release/omero-caja-beta.apk
```

Necesita Node 24+, JDK 21 y el Android SDK (Android Studio). No usa GitHub Actions ni publica en Play Store.

El backend tiene que aceptar el origen de la app: en Railway (beta) sumá `https://localhost` a `CORS_ALLOWED_ORIGINS`.

## iPhone (base preparada, sin publicar)

La carpeta `ios/` ya tiene el proyecto de Xcode con el mismo código (`ar.omero.caja`, iOS 16+, solo vertical) y los
textos de permisos de cámara y Face ID. Para probarlo hace falta una Mac:

```bash
npm install
npm run cap:sync:ios      # arma la web y la copia al proyecto
cd ios/App && pod install # el lector usa ML Kit, que solo viene por CocoaPods
cd ../.. && npm run ios:open
```

En Xcode elegí tu equipo en Signing & Capabilities y corré en un iPhone. ML Kit no corre en el simulador de Macs con
chip Apple; probá el lector en un iPhone real. En iPhone el origen de la app es `capacitor://localhost`: sumalo a
`CORS_ALLOWED_ORIGINS` del backend beta.

## Estructura

- `src/api`: cliente HTTP (sobre `ApiResponse`, renovación de sesión ante 401).
- `src/state`: sesión de caja (secreto en el Keystore, JWT en memoria), catálogo guardado en el celular, carrito.
- `src/outbox`: cola de ventas → `POST /api/sync/batch` (idempotente por `clientId`), funciona sin señal.
- `src/native`: wrappers de plugins (con fallback para el navegador).
- `src/features`: pantallas (auth, venta, cobro, caja).
