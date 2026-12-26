import { describe, expect, it } from 'vitest'
import { daysBetween, makePeriod, parseOverview, percentChange, presetPeriod } from './dashboard'

describe('períodos', () => {
  const today = new Date(2026, 11, 26)
  it('hoy compara con ayer', () => {
    expect(presetPeriod('hoy', today)).toMatchObject({ start: '2026-12-26', end: '2026-12-26', previousStart: '2026-12-25', previousEnd: '2026-12-25' })
  })
  it('7 días compara con los 7 anteriores', () => {
    expect(presetPeriod('7d', today)).toMatchObject({ start: '2026-12-20', end: '2026-12-26', previousStart: '2026-12-13', previousEnd: '2026-12-19' })
  })
  it('30 días cruza el mes', () => {
    const p = presetPeriod('30d', today)
    expect(p.start).toBe('2026-11-27')
    expect(daysBetween(p.previousStart, p.previousEnd)).toBe(30)
    expect(p.previousEnd).toBe('2026-11-26')
  })
  it('un rango elegido a mano', () => {
    expect(makePeriod('otro', '2026-12-01', '2026-12-10')).toMatchObject({ previousStart: '2026-11-21', previousEnd: '2026-11-30' })
  })
})

describe('percentChange', () => {
  it('sube y baja', () => {
    expect(percentChange(120, 100)).toBe(20)
    expect(percentChange(50, 100)).toBe(-50)
  })
  it('sin base para comparar', () => {
    expect(percentChange(10, 0)).toBeNull()
    expect(percentChange(0, 0)).toBe(0)
    expect(percentChange(10, null)).toBeNull()
  })
})

describe('parseOverview', () => {
  it('lee totales, días, medios y últimas ventas', () => {
    const d = parseOverview({
      stats: {
        sales: { total: 1500.5, transactions: 3, averageTicket: '500.17', byPaymentMethod: [
          { name: 'Efectivo', color: '#16a34a', amount: 500 },
          { name: 'Mercado Pago', color: null, amount: 1000.5 },
          { name: 'Tarjeta', amount: 0 },
        ] },
        profit: { total: 300 },
      },
      previousStats: { sales: { total: 1000, transactions: 2, averageTicket: 500 }, profit: { total: 200 } },
      dailySeries: [{ date: '2026-12-26', sales: 1500.5 }],
      recentSales: [
        { id: 9, total: 700, createdAt: '2026-12-26T13:00:00Z', creditAmount: 0, payments: [{ name: 'Efectivo' }, { name: 'Efectivo' }], items: [{}, {}] },
        { id: 10, total: 300, createdAt: '2026-12-26T14:00:00Z', creditAmount: 300, payments: [], items: [{}] },
      ],
    })
    expect(d.totals).toEqual({ sales: 1500.5, transactions: 3, averageTicket: 500.17, profit: 300 })
    expect(d.previous?.sales).toBe(1000)
    expect(d.methods.map(m => m.name)).toEqual(['Mercado Pago', 'Efectivo'])
    expect(d.recentSales?.[0]).toMatchObject({ methods: 'Efectivo', items: 2, credit: false })
    expect(d.recentSales?.[1]).toMatchObject({ methods: 'Fiado', credit: true })
  })
  it('tolera secciones que no vinieron', () => {
    const d = parseOverview({ stats: null })
    expect(d.totals.sales).toBe(0)
    expect(d.previous).toBeNull()
    expect(d.recentSales).toBeNull()
    expect(d.days).toEqual([])
  })
})
