import type { NextConfig } from 'next'
import path from 'path'
import { SECURITY_HEADER_SOURCE, buildSecurityHeaders } from './security-headers'

const nextConfig: NextConfig = {
  // No anunciar Next.js en las respuestas.
  poweredByHeader: false,
  // Build autocontenido: lo usa Electron (resources/frontend) y el Dockerfile de Railway.
  // Next 16.3 (dev) genera AGENTS.md/CLAUDE.md en el proyecto; se desactiva para no ensuciar el repo.
  agentRules: false,
  // better-sqlite3 (caché SQLite, solo desktop) NO se declara acá: se carga con createRequire en runtime
  // (catalog/store-registry.ts) para que el build no dependa de que la dependencia opcional esté instalada.
  output: 'standalone',
  // Con dos lockfiles en el repo (raíz y web/) Next podría inferir la raíz del repo y anidar
  // el standalone en `standalone/web/server.js`. Se fija a esta carpeta para que `server.js`
  // quede en la raíz del standalone.
  outputFileTracingRoot: path.join(__dirname),
  // El POS es la raíz de este servicio.
  async redirects() {
    return [{ source: '/', destination: '/pos', permanent: false }]
  },
  async headers() {
    return [{ source: SECURITY_HEADER_SOURCE, headers: buildSecurityHeaders() }]
  },
  // OJO: sin `rewrites` para /api/*. El proxy vive en `src/app/api/[...path]/route.ts` y lee
  // BACKEND_URL en *runtime* (los rewrites se resuelven en build y no permitirían override).
}

export default nextConfig
