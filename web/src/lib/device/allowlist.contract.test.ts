// @vitest-environment node
/**
 * Contrato con el backend (`DeviceScopeFilter`): un JWT de caja con `scope=pos` SOLO puede llamar a estas rutas; todo
 * lo demás da 403 aunque el usuario sea ADMIN. Este test extrae las rutas `/api/...` que el POS realmente llama
 * (renderer y servidor local) y falla si alguna no está en la lista: si el POS agrega una ruta nueva hay que
 * agregarla también en `omero-backend/.../DeviceScopeFilter.java` (y acá).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

interface Rule {
  method: string
  pattern: string
}

/** Espejo de `DeviceScopeFilter.POS` + `ANY_SCOPE` (mantener sincronizado con el backend). */
export const POS_ALLOWLIST: Rule[] = [
  { method: 'GET', pattern: '/api/health' },
  { method: 'GET', pattern: '/api/auth/me' },
  { method: 'GET', pattern: '/api/billing/entitlement' },
  { method: 'GET', pattern: '/api/products' },
  { method: 'GET', pattern: '/api/products/search' },
  { method: 'GET', pattern: '/api/products/*' },
  { method: 'GET', pattern: '/api/promotions' },
  { method: 'GET', pattern: '/api/payment-methods/active' }, // medios de pago del cobro (backend: DeviceScopeFilter.POS)
  { method: 'GET', pattern: '/api/business/config' },
  { method: 'GET', pattern: '/api/business/config/*' },
  { method: 'GET', pattern: '/api/dashboard/daily-summary' },
  { method: 'GET', pattern: '/api/mercadopago/events' },
  { method: 'POST', pattern: '/api/mercadopago/events/ticket' }, // ticket SSE (backend: agregar a DeviceScopeFilter.POS)
  { method: 'GET', pattern: '/api/mercadopago/transactions' },
  { method: 'POST', pattern: '/api/mercadopago/polling/start' },
  // Crédito/fiado (backend: DeviceScopeFilter.POS). El detalle por cliente es `/api/customers/{id}/detail`.
  { method: 'GET', pattern: '/api/customers' },
  { method: 'GET', pattern: '/api/customers/fields' },
  { method: 'GET', pattern: '/api/customers/*/detail' },
  { method: 'POST', pattern: '/api/customers/quick' },
  { method: 'POST', pattern: '/api/credit/collect' },
  { method: 'POST', pattern: '/api/sales' },
  { method: 'POST', pattern: '/api/expenses' },
  { method: 'POST', pattern: '/api/sync/batch' },
  // Caja (contrato de caja §8; backend: DeviceScopeFilter.POS). Revisar, corregir y los asientos son del admin.
  { method: 'POST', pattern: '/api/cash-sessions' },
  { method: 'GET', pattern: '/api/cash-sessions/current' },
  { method: 'GET', pattern: '/api/cash-sessions/*/summary' },
  { method: 'POST', pattern: '/api/cash-sessions/*/closing/start' },
  { method: 'POST', pattern: '/api/cash-sessions/*/closing' },
  { method: 'GET', pattern: '/api/cash-set-aside-rules' },
  { method: 'POST', pattern: '/api/auth/**' },
  // Público (sin token, no pasa por el scope filter del backend): ¿el negocio ofrece login con clave numérica?
  { method: 'GET', pattern: '/api/auth/login-options/*' },
]

function matches(pattern: string, p: string): boolean {
  const re = new RegExp(
    '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '§§').replace(/\*/g, '[^/]+').replace(/§§/g, '.*') + '$',
  )
  return re.test(p)
}

export const isAllowed = (p: string) => POS_ALLOWLIST.some((r) => matches(r.pattern, p))

const SRC = path.resolve(__dirname, '../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === 'api' || e.name === '__tests__' || e.name === 'test') continue // app/api = rutas locales/proxy
      walk(full, out)
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) out.push(full)
  }
  return out
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/** Rutas `/api/...` entre comillas/backticks (sin query; `${x}` → `*`). */
export function extractRoutes(code: string): string[] {
  const found = new Set<string>()
  // La ruta empieza tras una comilla/backtick o tras `${base}` (p. ej. `${backendUrl()}/api/sync/batch`).
  for (const m of stripComments(code).matchAll(/(?:['"`]|\})(\/api\/[^'"`\s?)]*)/g)) {
    const raw = m[1]
    if (raw.endsWith('/')) continue // prefijo (`'/api/auth/'`, `'/api/'`): no es una llamada
    const route = raw.replace(/\$\{[^}]*\}/g, '*')
    if (route.startsWith('/api/_local')) continue // servidor local: no llega al backend
    found.add(route)
  }
  return [...found]
}

describe('extractRoutes / matcher (el detector funciona)', () => {
  it('ignora comentarios, queries y rutas locales; normaliza placeholders', () => {
    const code = `
      // fetch('/api/sales/review')
      /* apiFetch('/api/devices') */
      apiFetch('/api/products/\${code}')
      fetch(\`\${BACKEND_URL}/api/mercadopago/polling/start\`)
      fetch('/api/_local/outbox?limit=1')
      if (!path.startsWith('/api/auth/')) x()
      const u = \`\${backendUrl()}/api/sync/batch\`
      apiFetch('/api/dashboard/daily-summary?byUser=true')
    `
    expect(extractRoutes(code).sort()).toEqual(['/api/dashboard/daily-summary', '/api/products/*', '/api/mercadopago/polling/start', '/api/sync/batch'].sort())
  })

  it('detecta una ruta que NO está en la lista (p. ej. una de administración)', () => {
    const routes = extractRoutes("apiFetch('/api/sales/review'); apiFetch('/api/devices'); apiFetch('/api/products')")
    expect(routes.filter((r) => !isAllowed(r)).sort()).toEqual(['/api/devices', '/api/sales/review'])
  })

  it('el matcher respeta un segmento vs. varios', () => {
    expect(isAllowed('/api/products/001')).toBe(true)
    expect(isAllowed('/api/products/1/2')).toBe(false)
    expect(isAllowed('/api/auth/device/refresh')).toBe(true)
    expect(isAllowed('/api/expenses')).toBe(true)
    expect(isAllowed('/api/expenses/1')).toBe(false)
  })

  it('conciliación MercadoPago: la caja solo lee transacciones; conciliar es del admin (rutas fuera de la lista)', () => {
    expect(isAllowed('/api/mercadopago/transactions')).toBe(true)
    for (const no of ['/api/mercadopago/sales', '/api/mercadopago/credit-payments', '/api/mercadopago/links', '/api/mercadopago/links/42', '/api/mercadopago/sales/7/validate', '/api/mercadopago/credit-payments/abc/reset', '/api/mercadopago/transactions/abc/link']) {
      expect(isAllowed(no), no).toBe(false)
    }
  })

  it('caja: solo las rutas del POS; revisión, corrección, asientos, terminales y backfill quedan fuera', () => {
    for (const ok of ['/api/cash-sessions', '/api/cash-sessions/current', '/api/cash-sessions/abc-123/summary', '/api/cash-sessions/abc-123/closing/start', '/api/cash-sessions/abc-123/closing', '/api/cash-set-aside-rules']) {
      expect(isAllowed(ok), ok).toBe(true)
    }
    for (const no of ['/api/cash-sessions/abc-123', '/api/cash-sessions/abc-123/review', '/api/cash-sessions/review/count', '/api/cash-sessions/a/b/summary', '/api/cash-ledger', '/api/cash-ledger/export', '/api/terminals', '/api/cash-set-aside-rules/1', '/api/cash-movements/unallocated-purchases']) {
      expect(isAllowed(no), no).toBe(false)
    }
  })

  it('crédito: solo las rutas del POS; el resto de clientes (alta completa, edición) queda fuera', () => {
    for (const ok of ['/api/customers', '/api/customers/fields', '/api/customers/abc-123/detail', '/api/customers/quick', '/api/credit/collect']) {
      expect(isAllowed(ok), ok).toBe(true)
    }
    for (const no of ['/api/customers/abc-123', '/api/credit/collections/review', '/api/credit/collect/1', '/api/customers/a/b/detail']) {
      expect(isAllowed(no), no).toBe(false)
    }
  })
})

describe('contrato: todo lo que llama el POS está en la lista blanca de la caja (scope=pos)', () => {
  const files = walk(SRC)
  const routes = new Map<string, string[]>()
  for (const f of files) {
    for (const r of extractRoutes(fs.readFileSync(f, 'utf8'))) routes.set(r, [...(routes.get(r) ?? []), path.relative(SRC, f)])
  }

  it('el escáner encontró las llamadas conocidas del POS (no está ciego)', () => {
    for (const known of ['/api/products', '/api/promotions', '/api/sales', '/api/expenses', '/api/sync/batch', '/api/mercadopago/events', '/api/dashboard/daily-summary',
      '/api/cash-sessions', '/api/cash-sessions/current', '/api/cash-sessions/*/summary', '/api/cash-sessions/*/closing/start', '/api/cash-sessions/*/closing', '/api/cash-set-aside-rules']) {
      expect([...routes.keys()], known).toContain(known)
    }
  })

  it('ninguna ruta llamada por el POS queda fuera de la lista', () => {
    const outside = [...routes].filter(([r]) => !isAllowed(r)).map(([r, where]) => `${r}  ← ${[...new Set(where)].join(', ')}`)
    expect(outside, `Rutas del POS fuera de la lista blanca de la caja:\n${outside.join('\n')}`).toEqual([])
  })
})
