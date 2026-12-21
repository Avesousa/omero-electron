import { create } from 'zustand'
import clsx from 'clsx'

type Kind = 'success' | 'error' | 'info'
interface ToastState {
  msg: string | null
  kind: Kind
  show(msg: string, kind?: Kind): void
}

let timer: ReturnType<typeof setTimeout> | undefined
export const useToast = create<ToastState>(set => ({
  msg: null,
  kind: 'info',
  show: (msg, kind = 'info') => {
    clearTimeout(timer)
    set({ msg, kind })
    timer = setTimeout(() => set({ msg: null }), 2500)
  },
}))
export const toast = (msg: string, kind?: Kind) => useToast.getState().show(msg, kind)

export function Toast() {
  const { msg, kind } = useToast()
  if (!msg) return null
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4"
      // Debajo de la barra de estado y de la isla o el notch del iPhone.
      style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
      role="status"
    >
      <div
        className={clsx(
          'rounded-2xl px-4 py-3 text-sm font-medium shadow-lg',
          kind === 'success' && 'bg-brand text-white',
          kind === 'error' && 'bg-red-600 text-white',
          kind === 'info' && 'bg-inverse text-on-inverse',
        )}
      >
        {msg}
      </div>
    </div>
  )
}
