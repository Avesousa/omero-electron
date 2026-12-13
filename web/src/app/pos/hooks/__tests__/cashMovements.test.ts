/** `cashSessionId` en ventas, gastos y cobros de crédito: viaja solo cuando hay vínculo con una caja. */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as client from '@/lib/apiClient'
import type { CashLink } from '@/lib/cash/movementLink'
import { useCreditCollection } from '../useCreditCollection'
import { useExpenses } from '../useExpenses'
import { useSales } from '../useSales'

afterEach(() => vi.restoreAllMocks())
const link: CashLink = { getFields: async () => ({ cashSessionId: 'caja', cashTerminalKey: 'term' }) }
const bodyOf = (spy: { mock: { calls: unknown[][] } }, i = 0) => JSON.parse(String((spy.mock.calls[i][1] as RequestInit).body))
const spyApi = (data: unknown = {}) => vi.spyOn(client, 'apiFetch').mockResolvedValue({ success: true, data } as never)

describe('venta', () => {
  const item = { id: '1', code: '001', name: 'Coca', price: 10, quantity: 1, total: 10 }
  it('con caja suma sus campos; sin caja el cuerpo es el de siempre', async () => {
    const spy = spyApi({})
    const withCash = renderHook(() => useSales(link))
    await act(async () => { await withCash.result.current.createSale([item], [], 0) })
    expect(bodyOf(spy)).toMatchObject({ cashSessionId: 'caja', cashTerminalKey: 'term' })
    const without = renderHook(() => useSales())
    await act(async () => { await without.result.current.createSale([item], [], 0) })
    expect(Object.keys(bodyOf(spy, 1)).sort()).toEqual(['cashAmount', 'change', 'items', 'mpAmount', 'payments'])
  })
})

describe('gasto', () => {
  it.each([[link, { cashSessionId: 'caja', cashTerminalKey: 'term' }], [undefined, {}]])('suma los campos de la caja si hay', async (cash, extra) => {
    const spy = spyApi()
    const { result } = renderHook(() => useExpenses(undefined, cash))
    act(() => { result.current.openExpenseModal(); result.current.updateAmount('5') })
    await act(async () => { await result.current.createExpense(() => {}) })
    expect(bodyOf(spy)).toEqual({ description: 'Gasto general', amount: 5, type: 'GENERAL', ...extra })
  })
})

describe('cobro de crédito', () => {
  const detail = { customer: { id: 'c1', name: 'Ana' }, lines: [{ status: 'PENDING', debt: 50 }] }

  it('cobra la deuda cargada con la caja actual', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValueOnce({ success: true, data: detail } as never).mockResolvedValue({ success: true, data: {} } as never)
    const { result } = renderHook(() => useCreditCollection(link))
    await act(async () => { await result.current.load({ id: 'c1' } as never) })
    await act(async () => { await result.current.submit([{ paymentMethodId: 'm', amount: 50 }]) })
    expect(spy.mock.calls[1][0]).toBe('/api/credit/collect')
    expect(bodyOf(spy, 1)).toEqual({
      customerId: 'c1', clientId: result.current.getClientId(), payments: [{ paymentMethodId: 'm', amount: 50 }], expectedDebt: 50,
      cashSessionId: 'caja', cashTerminalKey: 'term',
    })
  })

  it('sin deuda cargada no llama a nada', async () => {
    const spy = spyApi()
    const { result } = renderHook(() => useCreditCollection())
    expect(await result.current.submit([])).toMatchObject({ success: false })
    expect(spy).not.toHaveBeenCalled()
  })
})
