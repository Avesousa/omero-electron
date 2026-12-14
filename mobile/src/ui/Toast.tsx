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
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4" role="status">
      <div
        className={clsx(
          'rounded-2xl px-4 py-3 text-sm font-medium text-white shadow-lg',
          kind === 'success' && 'bg-brand',
          kind === 'error' && 'bg-red-600',
          kind === 'info' && 'bg-ink',
        )}
      >
        {msg}
      </div>
    </div>
  )
}
