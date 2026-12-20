#!/usr/bin/env node
// Levanta todo junto: backend falso + POS (Next, modo desktop) + ventana de Electron. Ctrl+C cierra todo.
//   npm run demo               # con Electron
//   npm run demo -- --browser  # sin Electron: abrí la URL en el navegador
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import path from 'node:path'
import { startMockBackend, MOCK_PORT } from './backend.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const PORT = Number(process.env.DEMO_PORT ?? 3010)
const browser = process.argv.includes('--browser')
const nextBin = createRequire(path.join(WEB, 'package.json')).resolve('next/dist/bin/next')

const env = {
  ...process.env,
  OMERO_RUNTIME: 'desktop',
  BACKEND_URL: `http://127.0.0.1:${MOCK_PORT}`,
  NEXT_PUBLIC_API_URL: '', // todo pasa por el proxy local, también el SSE
  OMERO_DATA_DIR: '', // sin caché ni outbox: nada del demo queda en disco
  NEXT_TELEMETRY_DISABLED: '1',
}

const children = []
let closing = false
function shutdown(code = 0) {
  if (closing) return
  closing = true
  children.forEach((c) => c.kill('SIGTERM'))
  process.exit(code)
}
process.on('SIGINT', () => shutdown())
process.on('SIGTERM', () => shutdown())

const run = (bin, args, options) => {
  const child = spawn(bin, args, { stdio: 'inherit', ...options })
  children.push(child)
  return child
}

await startMockBackend().catch((err) => {
  console.error(`[demo] no se pudo abrir el puerto ${MOCK_PORT}: ${err.message}`)
  process.exit(1)
})

const url = `http://localhost:${PORT}/pos`
const busy = await fetch(url).then(() => true, () => false)
if (busy) {
  console.error(`[demo] el puerto ${PORT} ya está en uso. Probá con DEMO_PORT=3011 npm run demo`)
  process.exit(1)
}

console.log('[demo] compilando el POS (tarda un poco)…')
const build = run(process.execPath, [nextBin, 'build'], { cwd: WEB, env })
const buildCode = await new Promise((resolve) => build.on('exit', resolve))
if (buildCode !== 0) shutdown(1)

run(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(PORT)], { cwd: WEB, env })
  .on('exit', (code) => shutdown(code ?? 1))

for (let i = 0; i < 120; i++) {
  if (await fetch(`http://127.0.0.1:${PORT}/api/_local/health`).then((r) => r.ok, () => false)) break
  await sleep(500)
}

console.log(`\n[demo] POS listo en ${url}`)
console.log('[demo] entrá con cualquier email y contraseña (ej. demo@omero.test / 123456789)')
console.log('[demo] en otra terminal: ./dev.sh demo pago 15300   (o npm run demo:pago -- 15300)\n')

if (!browser) {
  const electron = createRequire(path.join(ROOT, 'package.json'))('electron')
  const tsc = run('npm', ['exec', '--', 'tsc'], { cwd: ROOT })
  await new Promise((resolve) => tsc.on('exit', resolve))
  run(electron, ['.'], { cwd: ROOT, env: { ...process.env, OMERO_POS_URL: url } })
    .on('exit', () => shutdown())
}
