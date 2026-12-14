import { create } from 'zustand'

/**
 * Caja abierta en este celular (frente "Caja" la completa). Cobro la lee para mandar cashSessionId y cashTerminalKey
 * con cada venta; si es null, la venta viaja sin caja (el backend la acepta).
 */
export interface OpenCashSession {
  id: string
  terminalKey: string
  status: 'ABIERTA' | 'EN_CIERRE'
  openedAt: string
}

interface CashSessionState {
  session: OpenCashSession | null
}

export const useCashSession = create<CashSessionState>(() => ({ session: null }))
