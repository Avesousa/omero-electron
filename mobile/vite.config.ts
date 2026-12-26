import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

// La versión que se ve en Ajustes sale de package.json, salvo que VITE_APP_VERSION diga otra.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
process.env.VITE_APP_VERSION ??= pkg.version

export default defineConfig(({ mode }) => {
  // beta = "Omero Caja Beta" (backend de develop); produccion = "Omero Caja" (el de las tiendas).
  process.env.VITE_APP_FLAVOR ??= mode === 'produccion' ? 'produccion' : 'beta'
  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    build: { outDir: 'dist', sourcemap: false, target: 'es2020' },
    server: { port: 5173, host: true },
    test: {
      environment: 'node',
      globals: true,
      include: ['src/**/*.test.{ts,tsx}'],
    },
  }
})
