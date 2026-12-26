import { Capacitor } from '@capacitor/core'
import { BiometryType, NativeBiometric } from '@capgo/capacitor-native-biometric'
import { prefGet, prefSet } from './prefs'

/**
 * Entrada con huella / Face ID. No reemplaza la sesión: el secreto de la caja sigue en el Keystore y la huella solo
 * destraba su uso al abrir la app. Si falla, queda el bloqueo del celular o email y contraseña.
 */
const KEY = 'biometric.enabled'

export type BiometricKind = 'face' | 'fingerprint' | 'other'

export async function biometricAvailable(): Promise<{ available: boolean; kind: BiometricKind }> {
  if (!Capacitor.isNativePlatform()) return { available: false, kind: 'other' }
  try {
    const r = await NativeBiometric.isAvailable({ useFallback: false })
    const t = r.biometryType
    const kind: BiometricKind =
      t === BiometryType.FACE_ID || t === BiometryType.FACE_AUTHENTICATION
        ? 'face'
        : t === BiometryType.FINGERPRINT || t === BiometryType.TOUCH_ID
          ? 'fingerprint'
          : 'other'
    return { available: r.isAvailable, kind }
  } catch {
    return { available: false, kind: 'other' }
  }
}

export const biometricLabel = (kind: BiometricKind): string =>
  kind === 'face' ? 'Face ID' : kind === 'fingerprint' ? 'huella' : 'huella o rostro'

/** null = nunca se preguntó (se ofrece después del primer ingreso). */
export const biometricEnabled = () => prefGet<boolean>(KEY)
export const setBiometricEnabled = (on: boolean) => prefSet(KEY, on)

/** Pide huella/rostro. `deviceCredential` = usar el PIN o patrón del celular. */
export async function verifyBiometric(deviceCredential = false): Promise<boolean> {
  try {
    await NativeBiometric.verifyIdentity({
      title: 'Omero Caja',
      reason: 'Entrá a tu caja',
      negativeButtonText: 'Cancelar',
      maxAttempts: 5,
      useFallback: true,
      ...(deviceCredential ? { allowedBiometryTypes: [BiometryType.DEVICE_CREDENTIAL] } : {}),
    })
    return true
  } catch {
    return false
  }
}
