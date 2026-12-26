import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'

const on = () => Capacitor.isNativePlatform()

/** Toque corto al presionar un botón. */
export const tap = () => void (on() && Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}))
/** Producto encontrado / venta cobrada. */
export const success = () => void (on() && Haptics.notification({ type: NotificationType.Success }).catch(() => {}))
/** Código no encontrado / error. */
export const failure = () => void (on() && Haptics.notification({ type: NotificationType.Error }).catch(() => {}))
