import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { APP_VERSION } from '../config'

/** Versión de la app instalada (la del APK / TestFlight). En el navegador, la de package.json. */
export async function appVersionInfo(): Promise<{ version: string; build: string | null }> {
  if (!Capacitor.isNativePlatform()) return { version: APP_VERSION, build: null }
  try {
    const info = await App.getInfo()
    return { version: info.version || APP_VERSION, build: info.build || null }
  } catch {
    return { version: APP_VERSION, build: null }
  }
}
