import { useSyncExternalStore } from 'react'

/**
 * true mientras el foco está en un campo de texto (se abre el teclado del celular). Los teclados numéricos propios se
 * esconden mientras tanto, así queda lugar para ver lo que se escribe.
 */
const TEXT_TYPES = new Set(['text', 'search', 'email', 'password', 'tel', 'url', ''])

export function isTextEntry(el: Element | null | undefined): boolean {
  if (!el) return false
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled
  if (el instanceof HTMLInputElement) return TEXT_TYPES.has(el.type) && !el.readOnly && !el.disabled
  return (el as HTMLElement).isContentEditable === true
}

const listeners = new Set<() => void>()
let typing = false
let installed = false

function update() {
  const next = isTextEntry(document.activeElement)
  if (next === typing) return
  typing = next
  listeners.forEach(l => l())
}

function subscribe(fn: () => void) {
  if (!installed && typeof document !== 'undefined') {
    installed = true
    document.addEventListener('focusin', update)
    // focusout llega antes de que el foco pase al siguiente elemento: se mira en el próximo ciclo.
    document.addEventListener('focusout', () => setTimeout(update, 0))
    update()
  }
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export function useTyping(): boolean {
  return useSyncExternalStore(subscribe, () => typing, () => false)
}
