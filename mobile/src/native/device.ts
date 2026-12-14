import { Device } from '@capacitor/device'
import { APP_VERSION, devicePlatform } from '../config'
import { prefGet, prefSet } from './prefs'

export interface DeviceInfoPayload {
  deviceId: string
  name: string
  platform: string
  appVersion: string
}

const DEVICE_ID_KEY = 'device.id'

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

/** Id estable de esta caja: se genera la primera vez y se conserva (el backend la reconoce por él). */
export async function getDeviceId(): Promise<string> {
  const saved = await prefGet<string>(DEVICE_ID_KEY)
  if (saved) return saved
  const id = uuid()
  await prefSet(DEVICE_ID_KEY, id)
  return id
}

export async function getDeviceInfo(): Promise<DeviceInfoPayload> {
  const deviceId = await getDeviceId()
  let model = 'sin nombre'
  try {
    const info = await Device.getInfo()
    model = [info.manufacturer, info.model].filter(Boolean).join(' ') || model
  } catch {
    /* navegador de desarrollo */
  }
  const prefix = import.meta.env.VITE_DEVICE_NAME_PREFIX ?? 'Celular'
  return { deviceId, name: `${prefix} ${model}`.slice(0, 100), platform: devicePlatform(), appVersion: APP_VERSION }
}
