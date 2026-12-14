import { useRef, type PointerEvent } from 'react'

const LONG_PRESS_MS = 450
const MOVE_SLOP_PX = 10

/** Toque corto y toque largo sobre un mismo elemento (si el dedo se mueve, es scroll: no hace nada). */
export function useLongPress(onTap: () => void, onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const start = useRef<{ x: number; y: number; fired: boolean } | null>(null)

  const cancel = () => {
    clearTimeout(timer.current)
    start.current = null
  }

  return {
    onPointerDown: (e: PointerEvent) => {
      start.current = { x: e.clientX, y: e.clientY, fired: false }
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (!start.current) return
        start.current.fired = true
        onLongPress()
      }, LONG_PRESS_MS)
    },
    onPointerMove: (e: PointerEvent) => {
      const s = start.current
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_SLOP_PX) cancel()
    },
    onPointerUp: () => {
      const s = start.current
      cancel()
      if (s && !s.fired) onTap()
    },
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
  }
}
