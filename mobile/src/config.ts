import { Capacitor } from '@capacitor/core'

/** Origen del omero-backend (sin barra final). Se define en mobile/.env → VITE_API_URL. */
export const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')

export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION ?? '0.1.0'

/** beta = "Omero Caja Beta" (backend de develop); produccion = "Omero Caja". Sale del modo con que se armó la app. */
export const APP_FLAVOR: 'beta' | 'produccion' = import.meta.env.VITE_APP_FLAVOR === 'produccion' ? 'produccion' : 'beta'
export const APP_NAME = APP_FLAVOR === 'beta' ? 'Omero Caja Beta' : 'Omero Caja'


/** Plataforma con la que la caja se registra en el backend (DeviceInfo.platform): android, ios o web al probar. */
export const devicePlatform = (): string => Capacitor.getPlatform()

/** Canales de Omero que se muestran en Configuración. El WhatsApp es el mismo de soporte del panel web. */
export const OMERO_LINKS = {
  instagram: { label: '@omero.ar', url: 'https://www.instagram.com/omero.ar/' },
  // Ayuda, y no la portada: la app no lleva a precios ni a formas de pagar (lo piden las tiendas).
  help: { label: 'Ayuda de Omero', url: 'https://www.omero.ar/preguntas-frecuentes' },
  whatsapp: {
    label: 'Soporte por WhatsApp',
    url: `https://wa.me/5491178170739?text=${encodeURIComponent('Hola, necesito ayuda con Omero Caja')}`,
  },
} as const

/** Panel web de Omero, donde se cargan los productos. Se define en .env.beta / .env.produccion → VITE_WEB_URL. */
export const WEB_URL: string = (import.meta.env.VITE_WEB_URL || 'https://app.omero.ar').replace(/\/+$/, '')
