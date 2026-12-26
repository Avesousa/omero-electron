/**
 * Lectores de código de barras Bluetooth/USB: se comportan como un teclado que "tipea" el código muy rápido y
 * termina con Enter. Este detector separa esas ráfagas (un escaneo) de lo que tipea una persona.
 *
 * Los caracteres se guardan un instante: si llega Enter con todos los caracteres a menos de `maxGapMs` entre sí, es un
 * escaneo; si pasa ese tiempo sin más teclas, se sueltan como teclas comunes (la persona no nota la demora).
 * Lógica pura: el reloj lo pasa quien la usa.
 */

export type DetectorOutput = { type: 'scan'; code: string } | { type: 'keys'; keys: string[] }

export interface ScanDetectorOptions {
  /** Separación máxima entre caracteres de un escaneo. */
  maxGapMs?: number
  /** Largo mínimo de un escaneo (lo más corto que imprime un lector: EAN-8 son 8; 4 deja pasar códigos internos). */
  minLength?: number
}

export class ScanDetector {
  readonly maxGapMs: number
  private readonly minLength: number
  private buffer: string[] = []
  private last = 0

  constructor({ maxGapMs = 50, minLength = 4 }: ScanDetectorOptions = {}) {
    this.maxGapMs = maxGapMs
    this.minLength = minLength
  }

  /** Hay caracteres esperando (todavía no se sabe si son un escaneo). */
  get pending(): boolean {
    return this.buffer.length > 0
  }

  /** Una tecla lógica (un carácter, 'Enter', 'Backspace'…) en el instante `at` (ms). Devuelve qué despachar ya. */
  push(key: string, at: number): DetectorOutput[] {
    const out: DetectorOutput[] = []
    if (this.buffer.length && at - this.last > this.maxGapMs) out.push(...this.release())

    if (key === 'Enter') {
      if (this.buffer.length >= this.minLength) {
        out.push({ type: 'scan', code: this.buffer.join('') })
        this.buffer = []
        return out
      }
      out.push(...this.release(), { type: 'keys', keys: ['Enter'] })
      return out
    }
    if (key.length === 1) {
      this.buffer.push(key)
      this.last = at
      return out
    }
    // Teclas de control (⌫, Esc): no forman parte de un escaneo.
    out.push(...this.release(), { type: 'keys', keys: [key] })
    return out
  }

  /** Lo llama un temporizador: si pasó el tiempo sin más teclas, lo guardado era tipeo. */
  flush(at: number): DetectorOutput[] {
    return this.buffer.length && at - this.last > this.maxGapMs ? this.release() : []
  }

  private release(): DetectorOutput[] {
    if (!this.buffer.length) return []
    const keys = this.buffer
    this.buffer = []
    return [{ type: 'keys', keys }]
  }
}
