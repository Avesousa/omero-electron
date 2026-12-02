/**
 * Resumen de la caja que abre TAB con el control activo, y sus teclas.
 *
 *   Enter   sobre la acción principal: terminar el cierre pendiente, o finalizar la caja (Enter dos veces seguidas)
 *   F       finalizar la caja (con un cierre pendiente explica por qué no se puede, R3)
 *   8 / 2   (o flechas) desplazar    ·    + recargar    ·    Esc / Tab cerrar
 *
 * El corte no se puede deshacer, por eso pide confirmación; cualquier otra tecla la cancela (un código escaneado con el
 * resumen abierto, que termina en Enter, nunca llega a confirmarlo).
 */
import { useCallback, useRef, useState } from 'react'
import type { CashSession } from '@/lib/cash/types'
import { NO_CLOSE_PERMISSION_MESSAGE, pendingClosingMessage, type useCashSession } from './useCashSession'
import { useCashSummary } from './useCashSummary'

type Cash = ReturnType<typeof useCashSession>

export const NO_OPEN_CASH_MESSAGE = 'No hay una caja abierta para cerrar.'

interface Options {
  cash: Cash
  showNotification: (message: string, type: 'success' | 'error' | 'info') => void
  /** Abre el asistente de cierre sobre una caja ya cortada. */
  openClosing: (session: CashSession) => void
}

export function useCashPanel({ cash, showNotification, openClosing }: Options) {
  const [isOpen, setOpen] = useState(false)
  const [armed, setArmed] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const visible = isOpen && cash.active
  const summary = useCashSummary(visible ? cash.open?.id ?? null : null)

  const close = useCallback(() => {
    setOpen(false)
    setArmed(false)
  }, [])

  const toggle = () => {
    if (isOpen) close()
    else {
      setArmed(false)
      setOpen(true)
      void cash.refresh()
    }
  }

  const resumePending = () => {
    if (!cash.pendingClosing) return
    if (!cash.canClose) return showNotification(NO_CLOSE_PERMISSION_MESSAGE, 'error')
    close()
    openClosing(cash.pendingClosing)
  }

  /** «Finalizar caja»: la primera vez pide confirmación; la segunda hace el corte y abre el asistente. */
  const finish = async () => {
    if (cash.closingBusy) return
    if (!cash.canClose) return showNotification(NO_CLOSE_PERMISSION_MESSAGE, 'error')
    if (cash.pendingClosing) return showNotification(pendingClosingMessage(cash.pendingClosing), 'error')
    if (!cash.open) return showNotification(NO_OPEN_CASH_MESSAGE, 'info')
    if (!armed) return setArmed(true)
    setArmed(false)
    const r = await cash.startClosing()
    if (!r.ok) return showNotification(r.error, 'error')
    close()
    openClosing(r.data)
  }

  const pressKey = (key: string) => {
    if (key === 'Escape') {
      if (armed) setArmed(false)
      else close()
    } else if (key === 'Enter') {
      if (cash.pendingClosing) resumePending()
      else void finish()
    } else if (key === 'f' || key === 'F') {
      void finish()
    } else {
      setArmed(false)
      if (key === '8' || key === 'ArrowUp') scrollRef.current?.scrollBy?.({ top: -120 })
      else if (key === '2' || key === 'ArrowDown') scrollRef.current?.scrollBy?.({ top: 120 })
      else if (key === '+') summary.reload()
    }
  }

  return { isOpen: visible, armed, summary, scrollRef, toggle, close, pressKey, finish, resumePending }
}
