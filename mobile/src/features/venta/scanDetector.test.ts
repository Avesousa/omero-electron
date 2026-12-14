import { describe, expect, it } from 'vitest'
import { ScanDetector, type DetectorOutput } from './scanDetector'

/** Teclas con su instante: [tecla, ms]. Devuelve todo lo despachado (incluido el temporizador final). */
function feed(events: [string, number][], detector = new ScanDetector()): DetectorOutput[] {
  const out: DetectorOutput[] = []
  for (const [key, at] of events) {
    out.push(...detector.flush(at))
    out.push(...detector.push(key, at))
  }
  const end = (events.at(-1)?.[1] ?? 0) + 1000
  out.push(...detector.flush(end))
  return out
}

const burst = (code: string, start = 0, gap = 10): [string, number][] =>
  [...code.split('').map((c, i) => [c, start + i * gap] as [string, number]), ['Enter', start + code.length * gap]]

describe('ScanDetector', () => {
  it('una ráfaga rápida que termina en Enter es un escaneo', () => {
    expect(feed(burst('7790895000997'))).toEqual([{ type: 'scan', code: '7790895000997' }])
  })

  it('códigos alfanuméricos también', () => {
    expect(feed(burst('AB-123'))).toEqual([{ type: 'scan', code: 'AB-123' }])
  })

  it('tipeo de una persona: cada tecla sale sola', () => {
    const out = feed([['1', 0], ['2', 200], ['3', 400], ['4', 600], ['Enter', 800]])
    expect(out).toEqual([
      { type: 'keys', keys: ['1'] },
      { type: 'keys', keys: ['2'] },
      { type: 'keys', keys: ['3'] },
      { type: 'keys', keys: ['4'] },
      { type: 'keys', keys: ['Enter'] },
    ])
  })

  it('ráfaga corta con Enter no es escaneo: salen las teclas', () => {
    expect(feed(burst('12'))).toEqual([{ type: 'keys', keys: ['1', '2'] }, { type: 'keys', keys: ['Enter'] }])
  })

  it('una pausa larga corta la ráfaga', () => {
    const out = feed([['1', 0], ['2', 10], ['3', 200], ['4', 210], ['5', 220], ['6', 230], ['Enter', 240]])
    expect(out).toEqual([{ type: 'keys', keys: ['1', '2'] }, { type: 'scan', code: '3456' }])
  })

  it('teclas de control sueltan lo guardado y pasan', () => {
    expect(feed([['9', 0], ['Backspace', 5]])).toEqual([{ type: 'keys', keys: ['9'] }, { type: 'keys', keys: ['Backspace'] }])
  })

  it('un escaneo después de tipear no se mezcla', () => {
    const out = feed([['5', 0], ...burst('12345678', 500)])
    expect(out).toEqual([{ type: 'keys', keys: ['5'] }, { type: 'scan', code: '12345678' }])
  })

  it('flush antes del tiempo no suelta nada', () => {
    const d = new ScanDetector()
    d.push('1', 0)
    expect(d.flush(30)).toEqual([])
    expect(d.pending).toBe(true)
    expect(d.flush(60)).toEqual([{ type: 'keys', keys: ['1'] }])
    expect(d.pending).toBe(false)
  })
})
