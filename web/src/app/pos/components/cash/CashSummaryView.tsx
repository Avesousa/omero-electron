'use client'

import type { CashSummary } from '@/lib/cash/types'
import { formatMoney } from '@/lib/money'
import { paymentColor } from '@/shared/constants/paymentMethods'
import { openingLabel, sinceLabel } from './format'

const GROUP_LABEL = { cash: 'Efectivo', transfer: 'Transferencia / Mercado Pago', credit: 'Crédito', other: 'Otros' } as const

/** Aclara de dónde salen las cifras en el POS de escritorio (sin conexión / con operaciones sin subir). */
export function localNotice(summary: CashSummary): string | null {
  const local = summary.local
  if (!local) return null
  const parts: string[] = []
  if (local.offline) parts.push('Sin conexión: cifras estimadas en este equipo.')
  if (local.pendingCount > 0) {
    parts.push(`Incluye ${local.pendingCount} ${local.pendingCount === 1 ? 'operación' : 'operaciones'} sin subir.`)
  }
  if (local.incomplete) parts.push('Puede faltar lo registrado fuera de este equipo.')
  return parts.length ? parts.join(' ') : null
}

interface Props {
  summary: CashSummary
  /** Cierre a ciegas según la configuración del negocio. */
  blind?: boolean
  /** Ya se mostró la confirmación del conteo: a ciegas también se ven las cifras que permiten reconstruir el efectivo. */
  revealed?: boolean
}

export const BLIND_NOTICE = 'Cierre a ciegas: contá el efectivo del cajón. El resto se muestra después de contar.'

/**
 * Resumen del sistema de una caja (solo lectura): lo usan el resumen de TAB y el primer paso del cierre. A ciegas NO se
 * muestra el efectivo esperado, aunque el backend lo mande (usuario con permiso de cajas): recién tras contar.
 */
export function CashSummaryView({ summary, blind = false, revealed = false }: Props) {
  const hidden = blind || !summary.showExpected
  // A ciegas, antes de contar, solo se ve lo que no permite reconstruir el efectivo (ventas por medios que no son efectivo).
  const concealed = hidden && !revealed
  const expected = hidden ? null : summary.expectedCash
  const notice = localNotice(summary)
  const sales = summary.salesByMethod.filter(m => m.amount !== 0 && (!concealed || m.group !== 'CASH'))
  const collections = concealed
    ? (() => {
      const byMethod = summary.creditCollections.byMethod.filter(m => m.group !== 'CASH' && m.amount !== 0)
      return { total: byMethod.reduce((sum, m) => sum + m.amount, 0), byMethod }
    })()
    : summary.creditCollections
  const expenses = concealed ? [] : (Object.keys(GROUP_LABEL) as (keyof typeof GROUP_LABEL)[]).filter(k => summary.expenses[k] !== 0)
  const expenseItems = concealed ? [] : summary.expenses.items
  const funds = concealed || !summary.fundsEnabled ? [] : (summary.funds ?? []).filter(f => f.showInSummary)

  return (
    <div className="space-y-4" data-testid="cash-summary">
      <p className="pos-muted text-sm">
        Abierta desde {sinceLabel(summary.session.openedAt)}{concealed ? '' : ` · ${openingLabel(summary.openingAmount)}`}
      </p>
      {notice && <div className="o-alert o-alert-warning" role="status">{notice}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {!concealed && <Figure label={`Total ventas (${summary.salesCount})`} value={formatMoney(summary.salesTotal)} />}
        {sales.map(m => (
          <Figure
            key={`${m.paymentMethodId}-${m.group}`}
            label={m.group === 'CREDIT' ? `${m.name} (fiado)` : `Ventas ${m.name}`}
            value={formatMoney(m.amount)}
            accent={m.color ? paymentColor(m.color).bg : undefined}
          />
        ))}
        {collections.total !== 0 && (
          <Figure
            label="Cobros de crédito"
            value={formatMoney(collections.total)}
            note={collections.byMethod.map(m => `${m.name} ${formatMoney(m.amount)}`).join(' · ')}
          />
        )}
        {expected !== null && (
          <Figure label="Efectivo esperado" value={formatMoney(expected)} color="pos-primary" testId="cash-expected" />
        )}
      </div>

      {expected === null && (
        <p className="pos-muted text-sm" data-testid="cash-expected-hidden">
          {concealed
            ? BLIND_NOTICE
            : !hidden && summary.openingAmount === null
              ? 'El efectivo esperado se conoce cuando se define el fondo inicial.'
              : 'Cierre a ciegas: el efectivo esperado se muestra después de contar.'}
        </p>
      )}

      {(expenses.length > 0 || expenseItems.length > 0) && (
        <section className="pos-card-2 p-4 space-y-2" data-testid="cash-summary-expenses">
          <div className="pos-eyebrow">Gastos de la caja</div>
          <div className="flex flex-wrap gap-x-6 text-sm">
            {expenses.map(k => <span key={k}>{GROUP_LABEL[k]}: <b className="pos-num pos-danger">{formatMoney(summary.expenses[k])}</b></span>)}
          </div>
          <ul className="text-sm pos-muted">
            {expenseItems.map(e => (
              <li key={e.id} className="flex justify-between gap-3"><span>{e.description}</span><span className="pos-num">{formatMoney(e.amount)}</span></li>
            ))}
          </ul>
        </section>
      )}

      {!concealed && summary.purchasesCash !== 0 && (
        <section className="pos-card-2 p-4 space-y-2">
          <div className="pos-eyebrow">Compras con plata de la caja: <span className="pos-num">{formatMoney(summary.purchasesCash)}</span></div>
          <ul className="text-sm pos-muted">
            {summary.purchases.map(p => (
              <li key={p.movementId} className="flex justify-between gap-3"><span>{p.description}</span><span className="pos-num">{formatMoney(p.amount)}</span></li>
            ))}
          </ul>
        </section>
      )}

      {funds.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="cash-funds">
          {funds.map(f => (
            <Figure
              key={f.fundId}
              label={`A apartar · ${f.name}`}
              value={formatMoney(f.cashSuggested)}
              note={f.reserveMp ? `En Mercado Pago: ${formatMoney(f.mpSuggested)}` : undefined}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Figure({ label, value, color, accent, note, testId }: {
  label: string; value: string; color?: string; accent?: string; note?: string; testId?: string
}) {
  return (
    <div className="pos-card-2 p-4" data-testid={testId}>
      <div className="pos-eyebrow mb-1">{label}</div>
      <div className={`text-2xl font-extrabold pos-num ${color ?? 'pos-ink'}`} style={accent ? { color: accent } : undefined}>{value}</div>
      {note && <div className="pos-muted text-sm mt-1">{note}</div>}
    </div>
  )
}
