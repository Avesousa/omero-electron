import { localNotice } from '../../domain/cash/localSummary'
import { openingLabel, sinceLabel } from '../../domain/cash/format'
import type { CashSummary } from '../../domain/cash/types'
import { formatMoney } from '../../domain/money'
import { paymentColor } from '../../domain/paymentMethods'
import { Card, Figure, Notice, Row } from './parts'

const GROUP_LABEL = { cash: 'Efectivo', transfer: 'Transferencia / Mercado Pago', credit: 'Crédito', other: 'Otros' } as const

export const BLIND_NOTICE = 'Cierre a ciegas: al cerrar contás el efectivo del cajón. El resto se muestra después de contar.'

/**
 * Resumen del sistema de una caja (solo lectura), como el resumen de TAB del escritorio. A ciegas NO se muestra nada que
 * permita reconstruir el efectivo esperado (ni siquiera si el backend lo manda a un usuario con permiso de cajas).
 */
export function CashSummaryView({ summary, blind }: { summary: CashSummary; blind: boolean }) {
  const concealed = blind || !summary.showExpected
  const expected = concealed ? null : summary.expectedCash
  const notice = localNotice(summary)
  const sales = summary.salesByMethod.filter(m => m.amount !== 0 && (!concealed || m.group !== 'CASH'))
  const collections = concealed
    ? (() => {
      const byMethod = summary.creditCollections.byMethod.filter(m => m.group !== 'CASH' && m.amount !== 0)
      return { total: byMethod.reduce((sum, m) => sum + m.amount, 0), byMethod }
    })()
    : summary.creditCollections
  const expenseGroups = concealed ? [] : (Object.keys(GROUP_LABEL) as (keyof typeof GROUP_LABEL)[]).filter(k => summary.expenses[k] !== 0)
  const expenseItems = concealed ? [] : summary.expenses.items
  const setAsides = concealed ? [] : summary.setAsides.filter(s => s.showInSummary)

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-slate-500">
        Abierta desde {sinceLabel(summary.session.openedAt)}
        {concealed ? '' : ` · ${openingLabel(summary.openingAmount)}`}
      </p>
      {notice && <Notice tone="warning">{notice}</Notice>}

      <div className="grid grid-cols-2 gap-3">
        {!concealed && <Figure label={`Ventas (${summary.salesCount})`} value={formatMoney(summary.salesTotal)} />}
        {sales.map(m => (
          <Figure
            key={`${m.paymentMethodId}-${m.group}`}
            label={m.group === 'CREDIT' ? `${m.name} (fiado)` : m.name}
            value={formatMoney(m.amount)}
            color={m.color ? paymentColor(m.color).bg : undefined}
          />
        ))}
        {collections.total !== 0 && (
          <Figure
            label="Cobros de crédito"
            value={formatMoney(collections.total)}
            note={collections.byMethod.map(m => `${m.name} ${formatMoney(m.amount)}`).join(' · ')}
          />
        )}
      </div>

      {expected !== null && expected !== undefined ? (
        <div className="rounded-2xl bg-brand/10 p-4 ring-1 ring-brand/30">
          <div className="text-sm font-medium text-brand-dark">Efectivo esperado en el cajón</div>
          <div className="mt-1 text-3xl font-extrabold tabular-nums text-brand-dark">{formatMoney(expected)}</div>
        </div>
      ) : (
        <Notice>
          {concealed
            ? BLIND_NOTICE
            : summary.openingAmount === null
              ? 'El efectivo esperado se conoce cuando se define el fondo inicial.'
              : 'El efectivo esperado se muestra después de contar.'}
        </Notice>
      )}

      {(expenseGroups.length > 0 || expenseItems.length > 0) && (
        <Card title="Gastos de la caja">
          {expenseGroups.map(k => (
            <Row key={k} label={GROUP_LABEL[k]} value={formatMoney(summary.expenses[k])} tone="danger" />
          ))}
          {expenseItems.length > 0 && (
            <ul className="mt-1 border-t border-slate-100 pt-1">
              {expenseItems.map(e => (
                <li key={e.id}>
                  <Row label={e.description} value={formatMoney(e.amount)} tone="muted" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {!concealed && summary.purchasesCash !== 0 && (
        <Card title={`Compras con plata de la caja · ${formatMoney(summary.purchasesCash)}`}>
          <ul>
            {summary.purchases.map(p => (
              <li key={p.movementId}>
                <Row label={p.description} value={formatMoney(p.amount)} tone="muted" />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {setAsides.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {setAsides.map(s => (
            <Figure key={s.ruleId} label={`Ventas ${s.name}`} value={formatMoney(s.saleTotal)} note={`A apartar: ${formatMoney(s.suggestedAmount)}`} />
          ))}
        </div>
      )}
    </div>
  )
}
