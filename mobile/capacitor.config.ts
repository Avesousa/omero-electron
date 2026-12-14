import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'ar.omero.caja',
  appName: 'Omero Caja',
  webDir: 'dist',
  android: {
    // La app corre en https://localhost: ese es el origen que el backend tiene que aceptar en CORS_ALLOWED_ORIGINS.
    allowMixedContent: false,
  },
  server: { androidScheme: 'https' },
}

export default config
