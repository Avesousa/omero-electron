import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }))
vi.mock('@capacitor/status-bar', () => ({ StatusBar: {}, Style: { Dark: 'DARK', Light: 'LIGHT' } }))

let systemDark = false
const listeners: ((e: { matches: boolean }) => void)[] = []
const store = new Map<string, string>()
const root = { dataset: {} as Record<string, string> }

beforeEach(() => {
  vi.resetModules()
  systemDark = false
  listeners.length = 0
  store.clear()
  root.dataset = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  })
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return systemDark
    },
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
  }))
  vi.stubGlobal('document', { documentElement: root, querySelector: () => null })
})

describe('tema', () => {
  it('sigue al celular si no se eligió nada', async () => {
    systemDark = true
    const { startTheme, useTheme } = await import('./theme')
    startTheme()
    expect(useTheme.getState()).toMatchObject({ choice: 'system', theme: 'dark' })
    expect(root.dataset.theme).toBe('dark')
  })

  it('cambia sola cuando el celular cambia, si está en "como el celular"', async () => {
    const { startTheme, useTheme } = await import('./theme')
    startTheme()
    expect(root.dataset.theme).toBe('light')
    listeners.forEach(fn => fn({ matches: true }))
    expect(useTheme.getState().theme).toBe('dark')
    expect(root.dataset.theme).toBe('dark')
  })

  it('una elección fija se guarda y no cambia con el celular', async () => {
    const { startTheme, useTheme } = await import('./theme')
    startTheme()
    useTheme.getState().setChoice('dark')
    expect(store.get('ui.theme')).toBe('dark')
    listeners.forEach(fn => fn({ matches: false }))
    expect(root.dataset.theme).toBe('dark')
  })

  it('al abrir de nuevo recuerda la elección', async () => {
    store.set('ui.theme', 'light')
    systemDark = true
    const { startTheme, useTheme } = await import('./theme')
    startTheme()
    expect(useTheme.getState()).toMatchObject({ choice: 'light', theme: 'light' })
  })

  it('ignora un valor guardado raro', async () => {
    store.set('ui.theme', 'violeta')
    const { startTheme, useTheme } = await import('./theme')
    startTheme()
    expect(useTheme.getState().choice).toBe('system')
  })
})
