/**
 * Contrato con el backend (`DeviceScopeFilter`): el JWT de la caja (`scope=pos`) solo puede llamar a estas rutas.
 * Este test busca las rutas `/api/...` que usa la app y falla si alguna no está: si sumás una ruta nueva, agregala
 * también en `omero-backend/.../DeviceScopeFilter.java` (y acá).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const POS_ALLOWLIST = [
  '/api/auth/**',
  '/api/health',
  '/api/auth/me',
  '/api/billing/entitlement',
  '/api/products',
  '/api/products/search',
  '/api/products/*',
  '/api/promotions',
  '/api/payment-methods/active',
  '/api/business/config',
  '/api/business/config/*',
  '/api/dashboard/daily-summary',
  '/api/dashboard/overview',
  '/api/account/deletion',
  '/api/mercadopago/qr-orders',
  '/api/mercadopago/qr-orders/*',
  '/api/mercadopago/qr-orders/*/cancel',
  '/api/customers',
  '/api/credit/collect',
  '/api/sales',
  '/api/expenses',
  '/api/cash-sessions',
  '/api/cash-sessions/current',
  '/api/cash-sessions/*/summary',
  '/api/cash-sessions/*/closing/start',
  '/api/cash-sessions/*/closing',
  '/api/cash-set-aside-rules',
  '/api/sync/batch',
]

const toRe = (p: string) =>
  new RegExp('^' + p.replace(/\*\*/g, '§').replace(/\*/g, '[^/]+').replace(/§/g, '.*') + '$')
const allowed = (route: string) => POS_ALLOWLIST.some(p => toRe(p).test(route))

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(full)
  }
  return out
}

function routesIn(code: string): string[] {
  const clean = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const out = new Set<string>()
  for (const m of clean.matchAll(/['"`](\/api\/[^'"`\s?]*)/g)) {
    const r = m[1].replace(/\$\{[^}]*\}/g, '*')
    if (!r.endsWith('/')) out.add(r)
  }
  return [...out]
}

describe('rutas de la app vs DeviceScopeFilter (scope=pos)', () => {
  it('todas las rutas que llama la app están permitidas para la caja', () => {
    const src = path.resolve(__dirname, '..')
    const routes = walk(src).flatMap(f => routesIn(fs.readFileSync(f, 'utf8')))
    expect(routes.length).toBeGreaterThan(10)
    expect(routes.filter(r => !allowed(r))).toEqual([])
  })
})
