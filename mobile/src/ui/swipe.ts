/** Deslizar con el dedo para pasar de paso: hace falta un gesto claro de costado, rápido y no un scroll. */
export const SWIPE_MIN_PX = 70
export const SWIPE_MAX_MS = 700

export type SwipeDirection = 'left' | 'right'

export function swipeDirection(dx: number, dy: number, ms: number): SwipeDirection | null {
  if (ms > SWIPE_MAX_MS) return null
  if (Math.abs(dx) < SWIPE_MIN_PX) return null
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return null
  return dx < 0 ? 'left' : 'right'
}

/** Gestos que empiezan en estos lugares no cambian de paso (ventanas, campos, filas que se deslizan solas). */
export const SWIPE_IGNORE_SELECTOR = '[role="dialog"], [data-no-swipe], input, textarea, select'
