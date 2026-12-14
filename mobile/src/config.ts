import { Capacitor } from '@capacitor/core'

/** Origen del omero-backend (sin barra final). Se define en mobile/.env → VITE_API_URL. */
export const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')

export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION ?? '0.1.0'


/** Plataforma con la que la caja se registra en el backend (DeviceInfo.platform): android, ios o web al probar. */
export const devicePlatform = (): string => Capacitor.getPlatform()
