import { useEffect, useRef } from 'react'
import { mapPhysicalKey } from './keypad'
import { ScanDetector } from './scanDetector'

interface Handlers {
  /** Un código leído por un lector Bluetooth/USB (ráfaga que termina en Enter). */
  onScan(code: string): void
  /** Una tecla lógica del POS tipeada en un teclado físico ('1', '+', '*', 'Enter', 'Backspace'…). */
  onKey(key: string): void
}

const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)

/**
 * Teclado físico y lectores de código de barras que funcionan como teclado. Mientras `enabled`, escucha las teclas
 * de la ventana (salvo cuando se escribe en un campo de texto) y separa los escaneos del tipeo.
 */
export function useHardwareKeys(handlers: Handlers, enabled = true): void {
  const ref = useRef(handlers)
  ref.current = handlers

  useEffect(() => {
    if (!enabled) return
    const detector = new ScanDetector()
    let timer: ReturnType<typeof setTimeout> | undefined

    const dispatch = (outputs: ReturnType<ScanDetector['push']>) => {
      for (const out of outputs) {
        if (out.type === 'scan') ref.current.onScan(out.code)
        else out.keys.forEach(k => ref.current.onKey(k))
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      if (detector.pending) timer = setTimeout(() => dispatch(detector.flush(performance.now())), detector.maxGapMs + 10)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTextField(e.target)) return
      const key = mapPhysicalKey(e.code, e.key)
      if (!key) return
      e.preventDefault()
      dispatch(detector.push(key, performance.now()))
      schedule()
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [enabled])
}
