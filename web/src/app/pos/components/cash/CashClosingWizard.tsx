'use client'

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Modal, ModalButton } from '@/app/components/ui/Modal'
import { formatMoney } from '@/lib/money'
import { cashSessionLabel } from '../../hooks/useCashSession'
import type { ClosingResult, ClosingWizard } from '../../hooks/useClosingWizard'
import { STEP_TITLES, WIZARD_ERRORS, isConcealed, rowLabel, WIZARD_STEPS, sumLines, wizardRemaining, type WizardLine, type WizardStep } from '../../lib/closingWizard'
import { CashSummaryView, localNotice } from './CashSummaryView'
import { differenceLabel, signedMoney } from './format'

const HINTS: Record<WizardStep, string> = {
  summary: '8 / 2 desplazar',
  count: '0-9 escribir · ⌫ borrar',
  expenses: '0-9 importe · / medio · + agregar · - quitar la última · * descripción · Enter sin importe: seguir',
  purchases: '0-9 importe · + agregar · - quitar la última · * descripción · Enter sin importe: seguir',
  withdrawals: '0-9 importe · Enter siguiente · - anterior · + usar el sugerido',
  remaining: 'Si algo no cierra, volvé con Esc',
  confirm: '8 / 2 desplazar',
  difference: '* escribir un comentario',
}

const HINT_WITHDRAWALS_BLIND = '0-9 importe · Enter siguiente · - anterior'

/** Campo de texto del asistente: el teclado del POS no lo intercepta. Enter y Esc devuelven el control al POS. */
function TextField({ label, value, focusRequest, onChange, onEnter }: {
  label: string; value: string; focusRequest: number; onChange: (v: string) => void; onEnter?: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const seen = useRef(focusRequest)
  useEffect(() => {
    if (focusRequest !== seen.current) ref.current?.focus()
    seen.current = focusRequest
  }, [focusRequest])

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    e.preventDefault()
    ref.current?.blur()
    if (e.key === 'Enter') onEnter?.()
  }

  return (
    <input
      ref={ref}
      className="w-full rounded-2xl px-4 py-2 bg-[var(--pos-card-2)] text-[var(--pos-ink)] border border-[var(--pos-line)] outline-none focus:border-[var(--pos-primary-2)]"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={e => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      data-pos-text-input=""
    />
  )
}

function Amount({ label, input, testId }: { label: string; input: string; testId: string }) {
  return (
    <div className="pos-entry !border-[var(--pos-primary-2)] !shadow-[0_0_0_6px_var(--pos-primary-soft)] !py-4">
      <div className="pos-eyebrow mb-2">{label}</div>
      <div className="v pos-num !text-4xl" data-testid={testId}>{input ? `$ ${input}` : '$ —'}</div>
    </div>
  )
}

function Row({ label, value, strong, danger, testId }: { label: ReactNode; value: ReactNode; strong?: boolean; danger?: boolean; testId?: string }) {
  return (
    <div className={`flex justify-between gap-4 py-1 ${strong ? 'text-xl font-extrabold' : 'text-base'}`} data-testid={testId}>
      <span>{label}</span>
      <span className={`pos-num ${danger ? 'pos-danger' : ''}`}>{value}</span>
    </div>
  )
}

function Lines({ title, lines, describe }: { title: string; lines: WizardLine[]; describe?: (l: WizardLine) => string }) {
  if (lines.length === 0) return <p className="pos-muted text-sm">{title}: nada cargado.</p>
  return (
    <section className="pos-card-2 p-4" data-testid="cash-lines">
      <div className="pos-eyebrow mb-1">{title}: <span className="pos-num">{formatMoney(sumLines(lines))}</span></div>
      <ul>
        {lines.map(l => <li key={l.id}><Row label={describe ? describe(l) : l.description} value={formatMoney(l.amount)} /></li>)}
      </ul>
    </section>
  )
}

function Recorded({ title, items }: { title: string; items: { key: string; description: string; amount: number }[] }) {
  if (items.length === 0) return null
  return (
    <section className="pos-card-2 p-4" data-testid="cash-recorded">
      <div className="pos-eyebrow mb-1">{title} (ya registrados: no se vuelven a cargar)</div>
      <ul className="pos-muted">
        {items.map(i => <li key={i.key}><Row label={i.description} value={formatMoney(i.amount)} /></li>)}
      </ul>
    </section>
  )
}

function SummaryStatus({ wizard }: { wizard: ClosingWizard }) {
  const { summary } = wizard
  if (summary.error) return <div className="o-alert o-alert-error" role="alert">{summary.error}</div>
  if (summary.loading && !summary.summary) return <div className="pos-muted text-center py-6 text-xl">Cargando el resumen…</div>
  return null
}

function StepBody({ wizard }: { wizard: ClosingWizard }) {
  const state = wizard.state!
  const preview = wizard.preview!
  const summary = wizard.summary.summary
  const remaining = wizardRemaining(state, wizard.methods, wizard.rows)
  const concealed = isConcealed(state, wizard.blind)
  const methodName = (id: string | null) => (id === null ? 'Efectivo' : wizard.methods.find(m => m.id === id)?.name ?? 'Otro medio')

  switch (state.step) {
    case 'summary':
      return (
        <>
          <SummaryStatus wizard={wizard} />
          {summary && <CashSummaryView summary={summary} blind={wizard.blind} revealed={state.countLocked} />}
        </>
      )

    case 'count':
      return (
        <>
          <Amount label={state.countLocked ? 'Efectivo contado (bloqueado)' : 'Efectivo contado'} input={state.counted} testId="cash-counted" />
          {state.countLocked
            ? <div className="o-alert o-alert-warning" role="status" data-testid="cash-count-locked">{WIZARD_ERRORS.countLocked}</div>
            : <p className="pos-muted text-center">Contá todo el efectivo que hay en el cajón en este momento.</p>}
        </>
      )

    case 'expenses':
    case 'purchases': {
      const isExpense = state.step === 'expenses'
      return (
        <>
          {concealed
            ? <p className="pos-muted text-sm" data-testid="cash-recorded-hidden">Cierre a ciegas: lo ya registrado durante la caja se muestra después de contar. No se vuelve a cargar acá.</p>
            : isExpense
            ? <Recorded title="Gastos de la caja" items={(summary?.expenses.items ?? []).map(e => ({ key: e.id, description: e.description, amount: e.amount }))} />
            : <Recorded title="Compras de la caja" items={(summary?.purchases ?? []).map(p => ({ key: p.movementId, description: p.description, amount: p.amount }))} />}
          {isExpense
            ? <Lines title="Gastos pagados al cierre" lines={state.expenses} describe={l => `${l.description} · ${methodName(l.paymentMethodId)}`} />
            : <Lines title="Compras pagadas al cierre" lines={state.purchases} />}
          <Amount label={isExpense ? 'Nuevo gasto' : 'Nueva compra'} input={state.entry.amount} testId="cash-entry" />
          {isExpense && (
            <div className="flex flex-wrap gap-2 justify-center" role="group" aria-label="Pagado con">
              {wizard.methods.map((m, i) => (
                <span key={m.id ?? 'cash'} className={`pos-chip ${i === state.entry.method ? 'is-ok' : ''}`} aria-current={i === state.entry.method || undefined}>
                  {m.name}
                </span>
              ))}
            </div>
          )}
          <TextField label="Descripción (opcional)" value={state.entry.description} focusRequest={wizard.focusRequest} onChange={v => wizard.setText('description', v)} />
        </>
      )
    }

    case 'withdrawals':
      return (
        <>
          <SummaryStatus wizard={wizard} />
          <ul className="space-y-2">
            {wizard.rows.map((row, i) => {
              const selected = i === Math.min(state.row, wizard.rows.length - 1)
              return (
                <li
                  key={row.key}
                  data-testid="cash-withdrawal"
                  aria-current={selected || undefined}
                  className={`pos-card-2 p-4 flex items-center justify-between gap-4 ${selected ? '!border-2 !border-[var(--pos-primary-2)]' : ''}`}
                >
                  <div>
                    <div className="font-bold pos-ink">{rowLabel(wizard.rows, row)}</div>
                    {row.fundId === null && wizard.rows.length > 1 && <div className="pos-muted text-sm">Sin asignar a un fondo</div>}
                    {row.medium === 'MP' && <div className="pos-muted text-sm">Se reserva en Mercado Pago: no sale del cajón</div>}
                    {row.suggested !== null && !concealed && <div className="pos-muted text-sm">Sugerido: {formatMoney(row.suggested)}</div>}
                  </div>
                  <div className="text-3xl font-extrabold pos-num pos-ink">
                    {state.withdrawals[row.key]?.input ? `$ ${state.withdrawals[row.key].input}` : '$ —'}
                  </div>
                </li>
              )
            })}
          </ul>
          <Row strong danger={remaining < 0} label="Restante" value={signedMoney(remaining)} testId="cash-remaining" />
        </>
      )

    case 'remaining':
      return (
        <>
          <section className="pos-card-2 p-5">
            <Row label="Efectivo contado" value={formatMoney(preview.countedCash)} />
            <Row label="Gastos al cierre en efectivo" value={`−${formatMoney(preview.closingExpensesCash)}`} />
            <Row label="Compras al cierre" value={`−${formatMoney(preview.closingPurchasesCash)}`} />
            <Row label="Retiros" value={`−${formatMoney(preview.withdrawalsTotal)}`} />
            <Row strong danger={remaining < 0} label="Restante para la próxima caja" value={signedMoney(remaining)} testId="cash-remaining" />
          </section>
          {remaining < 0 && <div className="o-alert o-alert-error">El restante no puede quedar negativo. Volvé con Esc y ajustá los importes.</div>}
        </>
      )

    case 'confirm': {
      const notice = summary ? localNotice(summary) : null
      return (
        <>
          <SummaryStatus wizard={wizard} />
          {notice && <div className="o-alert o-alert-warning" role="status">{notice}</div>}
          {summary && (
            <section className="pos-card-2 p-5" data-testid="cash-entry-preview">
              <Row label="Fondo inicial" value={preview.openingAmount === null ? 'A definir' : formatMoney(preview.openingAmount)} />
              <Row label="Venta total" value={formatMoney(preview.salesTotal)} />
              <Row label="Venta efectivo" value={formatMoney(preview.salesCash)} />
              <Row label="Venta transferencia" value={formatMoney(preview.salesTransfer)} />
              <Row label="Venta crédito" value={formatMoney(preview.salesCredit)} />
              <Row label="Venta otros" value={formatMoney(preview.salesOther)} />
              <Row label="Cobros de crédito en efectivo" value={formatMoney(preview.creditCollectionsCash)} />
              <Row label="Gasto efectivo" value={formatMoney(preview.expensesByGroup.CASH)} />
              <Row label="Gasto transferencia" value={formatMoney(preview.expensesByGroup.TRANSFER)} />
              <Row label="Gasto crédito" value={formatMoney(preview.expensesByGroup.CREDIT)} />
              <Row label="Gasto otros" value={formatMoney(preview.expensesByGroup.OTHER)} />
              <Row label="Compras con caja" value={formatMoney(preview.purchasesCash)} />
              {preview.withdrawals.map((w, i) => <Row key={i} label={`Retiro ${w.name}`} value={formatMoney(w.amount)} />)}
              {preview.mpReserves.map((r, i) => <Row key={`mp${i}`} label={`Reserva en Mercado Pago ${r.name}`} value={formatMoney(r.amount)} />)}
            </section>
          )}
          <section className="pos-card-2 p-5">
            {preview.expected !== null && <Row label="Efectivo esperado" value={formatMoney(preview.expected)} testId="cash-confirm-expected" />}
            <Row label="Efectivo contado" value={formatMoney(preview.countedCash)} />
            {preview.expected !== null
              ? <Row strong danger={preview.difference < 0} label="Diferencia" value={differenceLabel(preview.difference)} testId="cash-difference" />
              : <p className="pos-muted text-sm">La diferencia la calcula el servidor al registrar el cierre.</p>}
            <Row strong label="Restante" value={signedMoney(preview.remaining)} />
          </section>
        </>
      )
    }

    case 'difference':
      return (
        <div className="space-y-4 text-center" data-testid="cash-difference-screen">
          <div className="text-3xl font-extrabold pos-danger">Hay una diferencia de {formatMoney(Math.abs(preview.difference))}</div>
          <p className="pos-ink text-lg">{differenceLabel(preview.difference)}. Confirmá que está bien: el cierre queda pendiente de revisión por un administrador.</p>
          <TextField
            label="Comentario (opcional)"
            value={state.note}
            focusRequest={wizard.focusRequest}
            onChange={v => wizard.setText('note', v)}
            onEnter={() => wizard.pressKey('Enter')}
          />
        </div>
      )
  }
}

/** Pantalla final: lo que quedó registrado (cifras del servidor) o lo calculado en la caja si todavía no subió. */
function Done({ result }: { result: ClosingResult }) {
  const closing = result.response.closing
  const remaining = closing?.remaining ?? result.preview.remaining
  const difference = closing ? closing.difference : result.preview.expected === null ? null : result.preview.difference
  return (
    <div className="space-y-4 text-center" data-testid="cash-closed">
      <div className="text-3xl font-extrabold pos-success">Caja cerrada</div>
      <div className="pos-card-2 p-5">
        <Row strong label="Restante: queda como fondo de la caja nueva" value={signedMoney(remaining)} />
        {difference !== null && <Row label={closing ? 'Diferencia' : 'Diferencia estimada'} value={differenceLabel(difference)} />}
      </div>
      {result.response.queued && (
        <p className="pos-muted">Quedó guardado en este equipo y se sube solo cuando haya conexión.</p>
      )}
    </div>
  )
}

/** Asistente de cierre (R4). Las teclas las maneja `useClosingWizard`. */
export function CashClosingWizard({ wizard }: { wizard: ClosingWizard }) {
  if (!wizard.isOpen) return null
  const { state, result, session, submitting, error } = wizard
  const stepIndex = state ? WIZARD_STEPS.indexOf(state.step === 'difference' ? 'confirm' : state.step) : 0
  const last = state?.step === 'confirm' || state?.step === 'difference'

  return (
    <Modal
      isOpen
      onClose={wizard.exit}
      closeOnEsc={false}
      hideClose={submitting}
      accent={state?.step === 'difference' ? 'warning' : 'primary'}
      size="lg"
      title={result ? 'Cierre de caja' : `Cierre de caja · ${state ? STEP_TITLES[state.step] : 'Cargando…'}`}
      subtitle={session ? `Cierre de ${cashSessionLabel(session)}` : undefined}
      footer={result
        ? <ModalButton variant="brand" onClick={() => wizard.pressKey('Enter')}>Enter — Listo</ModalButton>
        : (
          <>
            <ModalButton variant="ghost" onClick={() => wizard.pressKey('Tab')} disabled={submitting}>Tab — Salir</ModalButton>
            <ModalButton variant="secondary" onClick={() => wizard.pressKey('Escape')} disabled={submitting || !state}>Esc — Atrás</ModalButton>
            <ModalButton variant={last ? 'success' : 'brand'} onClick={() => wizard.pressKey('Enter')} disabled={submitting || !state}>
              {submitting ? 'Confirmando…' : last ? 'Enter — Confirmar cierre' : 'Enter — Siguiente'}
            </ModalButton>
          </>
        )}
    >
      {result ? <Done result={result} /> : (
        <div className="space-y-4">
          <ol className="pos-steps" aria-label="Pasos del cierre">
            {WIZARD_STEPS.map((step, i) => (
              <li key={step} className={`pos-step ${i === stepIndex ? 'is-active' : i < stepIndex ? 'is-done' : ''}`} aria-current={i === stepIndex ? 'step' : undefined} title={STEP_TITLES[step]}>
                <b>{i + 1}</b>{i === stepIndex ? STEP_TITLES[step] : ''}
              </li>
            ))}
          </ol>
          {error && <div className="o-alert o-alert-error" role="alert">{error}</div>}
          <div ref={wizard.scrollRef} className="space-y-4 max-h-[52vh] overflow-y-auto">
            {state ? <StepBody wizard={wizard} /> : <div className="pos-muted text-center py-8 text-xl">Cargando…</div>}
          </div>
          {state && !(state.step === 'count' && state.countLocked) && (
            <p className="pos-muted text-xs text-center">
              {state.step === 'withdrawals' && isConcealed(state, wizard.blind) ? HINT_WITHDRAWALS_BLIND : HINTS[state.step]}
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
