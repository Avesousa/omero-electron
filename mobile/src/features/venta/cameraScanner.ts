import { Capacitor } from '@capacitor/core'
import {
  BarcodeFormat,
  BarcodeScanner,
  GoogleBarcodeScannerModuleInstallState,
} from '@capacitor-mlkit/barcode-scanning'

/** Formatos de los productos de un comercio (leer menos formatos hace el escáner más rápido). */
const FORMATS = [
  BarcodeFormat.Ean13, BarcodeFormat.Ean8, BarcodeFormat.UpcA, BarcodeFormat.UpcE,
  BarcodeFormat.Code128, BarcodeFormat.Code39, BarcodeFormat.Code93, BarcodeFormat.Itf, BarcodeFormat.Codabar,
]

const INSTALL_TIMEOUT_MS = 90_000

export type CameraScanResult =
  | { kind: 'code'; code: string }
  | { kind: 'cancelled' }
  | { kind: 'unavailable'; message: string }

/** El escáner de Google viene en un módulo de Play Services que a veces no está instalado: se instala una vez. */
async function ensureGoogleModule(onInstalling: () => void): Promise<boolean> {
  const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable()
  if (available) return true
  onInstalling()
  return new Promise<boolean>(resolve => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void handle.then(h => h.remove())
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), INSTALL_TIMEOUT_MS)
    const handle = BarcodeScanner.addListener('googleBarcodeScannerModuleInstallProgress', ({ state }) => {
      if (state === GoogleBarcodeScannerModuleInstallState.COMPLETED) done(true)
      else if (state === GoogleBarcodeScannerModuleInstallState.FAILED || state === GoogleBarcodeScannerModuleInstallState.CANCELED) done(false)
    })
    BarcodeScanner.installGoogleBarcodeScannerModule().catch(() => done(false))
  })
}

/**
 * Abre el escáner de la cámara (la pantalla de Google, no hace falta pedir permiso de cámara) y devuelve el código.
 * `onInstalling` avisa que se está descargando el módulo del escáner (la primera vez, puede tardar).
 */
export async function scanWithCamera(onInstalling: () => void = () => {}): Promise<CameraScanResult> {
  if (!Capacitor.isNativePlatform()) {
    return { kind: 'unavailable', message: 'El escáner con cámara funciona en el celular. Acá escribí el código.' }
  }
  try {
    const { supported } = await BarcodeScanner.isSupported()
    if (!supported) return { kind: 'unavailable', message: 'Este celular no tiene una cámara para escanear' }
    if (Capacitor.getPlatform() === 'android' && !(await ensureGoogleModule(onInstalling))) {
      return { kind: 'unavailable', message: 'No se pudo instalar el escáner. Revisá la conexión y probá de nuevo.' }
    }
    const { barcodes } = await BarcodeScanner.scan({ formats: FORMATS, autoZoom: true })
    const code = (barcodes[0]?.rawValue ?? barcodes[0]?.displayValue ?? '').trim()
    return code ? { kind: 'code', code } : { kind: 'cancelled' }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (/cancel/i.test(message)) return { kind: 'cancelled' }
    return { kind: 'unavailable', message: 'No se pudo abrir el escáner' }
  }
}
