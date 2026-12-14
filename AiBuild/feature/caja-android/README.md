# Caja Android (Omero Caja)

App aparte para celular, en `mobile/`, con registro e ingreso y solo las funciones de caja del POS.

Specs completas (funcional y técnica): doc "App de caja Omero para Android: specs" (Claude Docs).

## Decisiones confirmadas (Avelino, 14 dic 2026)

- Stack: Capacitor 9 + React 18 + Vite + TypeScript + Tailwind 4 (Android ahora; iOS después con el mismo código).
- Cobro con QR **dinámico** de Mercado Pago por venta (omero-backend `feature/mp-qr-dinamico`).
- Cada celular **cuenta como una caja** (terminalKey = id del dispositivo).
- Ingreso con huella / Face ID opcional; respaldo con bloqueo del celular o email y contraseña.
- Todo queda en beta: APK de prueba armado en la máquina (`npm run apk:beta`), sin Play Store ni Actions.

## Frentes

| Frente | Carpeta | Qué hace |
|---|---|---|
| Base | `src/api`, `src/state`, `src/outbox`, `src/native`, `src/features/auth` | Sesión de caja (secreto en Keystore), huella, catálogo offline, carrito, cola a `/api/sync/batch` |
| Venta | `src/features/venta`, `src/domain/promotions` | Teclado propio con las teclas del POS, escáner de cámara y lectores HID, balanza, lista de productos, promociones |
| Cobro | `src/features/cobro` | Medios de pago, efectivo con vuelto, pagos divididos, QR dinámico de Mercado Pago, venta a la cola |
| Caja | `src/features/caja`, `src/domain/cash`, `src/state/cashSession.ts` | Apertura, resumen, cierre a ciegas por pasos, ventas de hoy; offline por la cola |

## Para usar en beta

- Railway (beta): sumar `https://localhost` a `CORS_ALLOWED_ORIGINS`.
- Unir `feature/mp-qr-dinamico` (backend) para el QR; el negocio necesita su Mercado Pago conectado y al menos una sucursal en su cuenta de MP.
