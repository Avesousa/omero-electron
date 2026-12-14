# Omero Caja (Android)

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

## Estructura

- `src/api`: cliente HTTP (sobre `ApiResponse`, renovación de sesión ante 401).
- `src/state`: sesión de caja (secreto en el Keystore, JWT en memoria), catálogo guardado en el celular, carrito.
- `src/outbox`: cola de ventas → `POST /api/sync/batch` (idempotente por `clientId`), funciona sin señal.
- `src/native`: wrappers de plugins (con fallback para el navegador).
- `src/features`: pantallas (auth, venta, cobro, caja).
