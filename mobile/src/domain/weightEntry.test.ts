import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Product } from './types'
import { loadWeightPrefs, saveWeightPrefs, openWeightEntry } from './weightEntry'

const queso = { id: '1', code: 'Q1', name: 'Queso', price: 9000, saleFormat: 'GRAMS', stock: 10 } as unknown as Product

function fakeStorage() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

describe('preferencia de gramos', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('la primera vez abre en gramos', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    expect(loadWeightPrefs(queso).gramsMode).toBe(true)
  })
  it('sin localStorage también abre en gramos', () => {
    expect(loadWeightPrefs(queso).gramsMode).toBe(true)
  })
  it('recuerda si la última vez se eligió kilos', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    saveWeightPrefs({ ...openWeightEntry(queso, { gramsMode: false, tab: 'KG' }) })
    expect(loadWeightPrefs(queso).gramsMode).toBe(false)
  })
})
