import clsx from 'clsx'
import { ArrowLeft, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { parseCashAmount, typeCashAmount } from '../../domain/cash/cashAmount'
import {
  addLine, back, closingPreview, draftFromState, expenseMethods, isConcealed, next, removeLine, setCounted, setWithdrawal,
  STEP_TITLES, stateFromDraft, sumLines, WIZARD_STEPS, withdrawalRows, wizardRemaining, type ExpenseMethod, type WizardLine,
  type WizardState,
} from '../../domain/cash/closingWizard'
import type { CashConfig } from '../../domain/cash/config'
import { cashSessionLabel, differenceLabel, signedMoney } from '../../domain/cash/format'
import { localNotice } from '../../domain/cash/localSummary'
import type { CashSession } from '../../domain/cash/types'
import { formatMoney } from '../../domain/money'
import { failure, success } from '../../native/haptics'
import { newClientId } from '../../outbox'
import { confirmClosing, loadCashCatalog, loadClosingDraft, saveClosingDraft, type ConfirmedClosing } from '../../state/cashSession'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { toast } from '../../ui/Toast'
import { SuccessCheck } from '../../ui/SuccessCheck'
import { TotalDropup } from '../../ui/TotalDropup'
import { Sheet } from '../venta/components/Sheet'
import { SWIPE_IGNORE_SELECTOR, swipeDirection } from '../../ui/swipe'
import { tap } from '../../native/haptics'
import { AmountDisplay, Card, Keypad, Notice, Row } from './parts'
import { useCashSummary } from './useCashSummary'

const newId = () => newClientId().toLowerCase()

/** Pasos que tienen su barra de total abajo (en vez del botón Siguiente común). */
const hasDropup = (step: WizardState['step'] | undefined) => step === 'expenses' || step === 'purchases' || step === 'withdrawals'

interface Props {
  session: CashSession
  config: CashConfig
  /** Salir sin confirmar (el borrador queda guardado). */
  onExit: () => void
  /** El cierre quedó confirmado y el cajero tocó "Listo". */
  onDone: () => void
}

/** Cierre de caja a pantalla completa, paso por paso (R4). */
export function ClosingWizard({ session, config, onExit, onDone }: Props) {
  const [state, setState] = useState<WizardState | null>(null)
  const [methods, setMethods] = useState<ExpenseMethod[]>(expenseMethods([]))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<{ confirmed: ConfirmedClosing; expected: number | null; difference: number } | null>(null)
  const { summary, status: summaryStatus, error: summaryError, reload } = useCashSummary(session)
  const blind = !config.showExpected

  useEffect(() => {
    let alive = true
    void loadClosingDraft(session.id).then(d => alive && setState(stateFromDraft(d)))
    void loadCashCatalog(false).then(c => alive && setMethods(expenseMethods(c.methods)))
    return () => {
      alive = false
    }
  }, [session.id])

  const rows = useMemo(() => (state ? withdrawalRows(summary, state, config.homeLabel) : []), [summary, state, config.homeLabel])
  const preview = useMemo(
    () => (state ? closingPreview(summary, state, rows, config, methods) : null),
    [summary, state, rows, config, methods],
  )

  // El borrador se guarda con cada cambio (se puede salir y retomar, también sin conexión).
  const firstSave = useRef(true)
  useEffect(() => {
    if (!state || result) return
    if (firstSave.current) {
      firstSave.current = false
      return
    }
    const t = setTimeout(() => void saveClosingDraft(session.id, draftFromState(state, rows)), 300)
    return () => clearTimeout(t)
  }, [state, rows, session.id, result])

  // Deslizar a la izquierda = Siguiente, a la derecha = Atrás. En la confirmación no: cerrar la caja es con el botón.
  const touch = useRef<{ x: number; y: number; t: number } | null>(null)
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]
    const ignored = (e.target as Element).closest?.(SWIPE_IGNORE_SELECTOR)
    touch.current = e.touches.length === 1 && t && !ignored ? { x: t.clientX, y: t.clientY, t: Date.now() } : null
  }
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current
    touch.current = null
    const t = e.changedTouches[0]
    if (!start || !t || !state || submitting) return
    const dir = swipeDirection(t.clientX - start.x, t.clientY - start.y, Date.now() - start.t)
    if (dir === 'right') {
      tap()
      onBack()
    } else if (dir === 'left' && state.step !== 'confirm' && state.step !== 'difference') {
      tap()
      onNext()
    }
  }

  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [state?.step])

  if (result) return <Done result={result} onDone={onDone} />

  const apply = (t: { state: WizardState; error?: string }) => {
    setState(t.state)
    setError(t.error ?? null)
    if (t.error) failure()
  }

  const submit = async (s: WizardState) => {
    if (!preview) return
    const counted = parseCashAmount(s.counted)
    if (counted === undefined || counted === null) return
    setSubmitting(true)
    const r = await confirmClosing({
      countedCash: counted,
      posExpectedCash: preview.expected,
      movements: draftFromState(s, rows).movements,
      cashierNote: s.note || undefined,
    })
    setSubmitting(false)
    if (!r.ok) {
      setError(r.error)
      failure()
      return
    }
    success()
    setResult({ confirmed: r.data, expected: preview.expected, difference: preview.difference })
  }

  const onNext = (entry?: { list: 'expenses' | 'purchases'; amount: string; description: string; paymentMethodId: string | null }) => {
    if (!state) return
    let s = state
    // Un importe escrito y no agregado se agrega antes de seguir.
    if (entry && entry.amount) {
      const added = addLine(s, entry.list, entry, newId)
      if (added.error) return apply(added)
      s = added.state
    }
    const t = next(s, {
      blind,
      methods,
      rows: withdrawalRows(summary, s, config.homeLabel),
      summaryStatus: summary ? 'ready' : summaryStatus,
      review: closingPreview(summary, s, withdrawalRows(summary, s, config.homeLabel), config, methods).reviewTrigger,
    })
    apply(t)
    if (t.submit) void submit(t.state)
  }

  const onBack = () => {
    if (!state) return
    const t = back(state)
    if (t.exit) return onExit()
    apply(t)
  }

  const stepIndex = state ? WIZARD_STEPS.indexOf(state.step === 'difference' ? 'confirm' : state.step) : 0
  const last = state?.step === 'confirm' || state?.step === 'difference'

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="flex items-center gap-2 px-2 pt-2">
          <button type="button" aria-label="Atrás" onClick={onBack} disabled={submitting} className="p-2 text-ink-2 active:text-ink">
            <ArrowLeft size={24} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate font-bold">{state ? STEP_TITLES[state.step] : 'Cierre de caja'}</div>
            <div className="truncate text-xs text-ink-3">Cierre de {cashSessionLabel(session)}</div>
          </div>
          <button type="button" aria-label="Salir del cierre" onClick={onExit} disabled={submitting} className="p-2 text-ink-2 active:text-ink">
            <X size={24} />
          </button>
        </div>
        <div className="px-4 pt-2 pb-3">
          <div className="mb-1.5 text-right text-xs font-medium text-ink-3">
            Paso {stepIndex + 1} de {WIZARD_STEPS.length}
          </div>
          <ol className="flex gap-1.5" aria-label="Pasos del cierre">
            {WIZARD_STEPS.map((step, i) => (
              <li
                key={step}
                aria-current={i === stepIndex ? 'step' : undefined}
                className={clsx('h-1.5 flex-1 rounded-full', i < stepIndex ? 'bg-brand' : i === stepIndex ? 'bg-brand/60' : 'bg-muted-strong')}
              />
            ))}
          </ol>
        </div>
      </header>

      <div
        ref={scroller}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        className={clsx('min-h-0 flex-1 overflow-y-auto p-4', hasDropup(state?.step) && 'pb-40')}
      >
        {!state || !preview ? (
          <p className="py-10 text-center text-ink-3">Cargando…</p>
        ) : (
          <StepBody
            key={state.step}
            state={state}
            setState={s => {
              setState(s)
              setError(null)
            }}
            apply={apply}
            onNext={onNext}
            rows={rows}
            methods={methods}
            blind={blind}
            summary={summary}
            summaryError={summaryStatus === 'failed' ? summaryError : null}
            reloadSummary={() => void reload()}
            preview={preview}
            error={error}
          />
        )}
      </div>

      {state && preview && !hasDropup(state.step) && (
        <footer className="safe-bottom shrink-0 border-t border-line bg-surface p-3">
          <Button big className="w-full" variant={state.step === 'difference' ? 'danger' : 'primary'} disabled={submitting} onClick={() => onNext()}>
            {submitting ? 'Confirmando…' : last ? 'Confirmar cierre' : 'Siguiente'}
          </Button>
        </footer>
      )}
    </div>
  )
}

type Preview = ReturnType<typeof closingPreview>

interface StepProps {
  state: WizardState
  setState: (s: WizardState) => void
  apply: (t: { state: WizardState; error?: string }) => void
  onNext: (entry?: { list: 'expenses' | 'purchases'; amount: string; description: string; paymentMethodId: string | null }) => void
  rows: ReturnType<typeof withdrawalRows>
  methods: ExpenseMethod[]
  blind: boolean
  summary: ReturnType<typeof useCashSummary>['summary']
  summaryError: string | null
  reloadSummary: () => void
  preview: Preview
  error: string | null
}

function StepBody(p: StepProps) {
  const { state, preview, error } = p
  const concealed = isConcealed(state, p.blind)
  const remaining = wizardRemaining(state, p.methods, p.rows)
  const errorBox = error ? <Notice tone="error">{error}</Notice> : null

  switch (state.step) {
    case 'count':
      return (
        <div className="flex flex-col gap-4">
          <AmountDisplay label={state.countLocked ? 'Efectivo contado (bloqueado)' : 'Efectivo contado'} input={state.counted} />
          {state.countLocked ? (
            <Notice tone="warning">El efectivo contado ya no se puede cambiar porque viste la diferencia. Si está mal, lo corrige un administrador.</Notice>
          ) : (
            <p className="text-center text-sm text-ink-3">Contá todo el efectivo que hay en el cajón en este momento.</p>
          )}
          {errorBox}
          {!state.countLocked && <Keypad onKey={k => p.apply(setCounted(state, typeCashAmount(state.counted, k)))} />}
        </div>
      )

    case 'expenses':
    case 'purchases':
      return <LinesStep {...p} list={state.step} concealed={concealed} />

    case 'withdrawals':
      return <WithdrawalsStep {...p} concealed={concealed} remaining={remaining} />

    case 'remaining':
      return (
        <div className="flex flex-col gap-4">
          <Card>
            <Row label="Efectivo contado" value={formatMoney(preview.countedCash)} />
            <Row label="Gastos al cierre en efectivo" value={`−${formatMoney(preview.closingExpensesCash)}`} />
            <Row label="Compras al cierre" value={`−${formatMoney(preview.closingPurchasesCash)}`} />
            <Row label="Retiros" value={`−${formatMoney(preview.withdrawalsTotal)}`} />
            <div className="mt-2 border-t border-line-soft pt-2">
              <Row strong label="Restante para la próxima caja" value={signedMoney(remaining)} tone={remaining < 0 ? 'danger' : undefined} />
            </div>
          </Card>
          {remaining < 0 && <Notice tone="error">El restante no puede quedar negativo. Volvé y ajustá los importes.</Notice>}
          {errorBox}
        </div>
      )

    case 'confirm': {
      const notice = p.summary ? localNotice(p.summary) : null
      return (
        <div className="flex flex-col gap-4">
          {p.summaryError && (
            <Notice tone="warning">
              {p.summaryError}{' '}
              <button type="button" className="font-semibold underline" onClick={p.reloadSummary}>Reintentar</button>
            </Notice>
          )}
          {notice && <Notice tone="warning">{notice}</Notice>}
          <Card title="Asiento de la caja">
            <Row label="Fondo inicial" value={preview.openingAmount === null ? 'A definir' : formatMoney(preview.openingAmount)} />
            <Row label="Venta total" value={formatMoney(preview.salesTotal)} />
            <Row label="Venta efectivo" value={formatMoney(preview.salesCash)} tone="muted" />
            <Row label="Venta transferencia" value={formatMoney(preview.salesTransfer)} tone="muted" />
            <Row label="Venta crédito" value={formatMoney(preview.salesCredit)} tone="muted" />
            <Row label="Venta otros" value={formatMoney(preview.salesOther)} tone="muted" />
            <Row label="Cobros de crédito en efectivo" value={formatMoney(preview.creditCollectionsCash)} />
            <Row label="Gasto efectivo" value={formatMoney(preview.expensesByGroup.CASH)} />
            <Row label="Gasto transferencia" value={formatMoney(preview.expensesByGroup.TRANSFER)} tone="muted" />
            <Row label="Gasto otros" value={formatMoney(preview.expensesByGroup.OTHER)} tone="muted" />
            <Row label="Compras con caja" value={formatMoney(preview.purchasesCash)} />
            {preview.withdrawals.map((w, i) => <Row key={i} label={`Retiro ${w.name}`} value={formatMoney(w.amount)} />)}
          </Card>
          <Card>
            {preview.expected !== null && <Row label="Efectivo esperado" value={formatMoney(preview.expected)} />}
            <Row label="Efectivo contado" value={formatMoney(preview.countedCash)} />
            {preview.expected !== null ? (
              <Row strong label="Diferencia" value={differenceLabel(preview.difference)} tone={preview.difference < 0 ? 'danger' : preview.difference > 0 ? 'success' : undefined} />
            ) : (
              <p className="text-sm text-ink-3">La diferencia la calcula el servidor al registrar el cierre.</p>
            )}
            <Row strong label="Restante" value={signedMoney(preview.remaining)} />
          </Card>
          {errorBox}
        </div>
      )
    }

    case 'difference':
      return (
        <div className="flex flex-col gap-4 text-center">
          <div className="text-3xl font-extrabold text-danger">Hay una diferencia de {formatMoney(Math.abs(preview.difference))}</div>
          <p className="text-lg">
            {differenceLabel(preview.difference)}. Confirmá que está bien: el cierre queda pendiente de revisión por un administrador.
          </p>
          <Field
            label="Comentario (opcional)"
            value={state.note}
            maxLength={500}
            onChange={e => p.setState({ ...state, note: e.target.value })}
          />
          {errorBox}
        </div>
      )
  }
}

function LinesStep(p: StepProps & { list: 'expenses' | 'purchases'; concealed: boolean }) {
  const { state, list } = p
  const isExpense = list === 'expenses'
  const [adding, setAdding] = useState(false)
  const lines = state[list]
  const recorded = p.concealed
    ? []
    : isExpense
      ? (p.summary?.expenses.items ?? []).map(e => ({ key: e.id, description: e.description, amount: e.amount }))
      : (p.summary?.purchases ?? []).map(x => ({ key: x.movementId, description: x.description, amount: x.amount }))
  const methodName = (id: string | null) => (id === null ? 'Efectivo' : p.methods.find(m => m.id === id)?.name ?? 'Otro medio')
  const noun = isExpense ? 'gasto' : 'compra'
  const count = lines.length === 0 ? `Sin ${noun}s cargad${isExpense ? 'o' : 'a'}s` : `${lines.length} ${noun}${lines.length === 1 ? '' : 's'} cargad${isExpense ? 'o' : 'a'}${lines.length === 1 ? '' : 's'}`

  return (
    <>
      <div className="flex flex-col gap-4 pb-4">
        <SoFar state={state} methods={p.methods} upTo={list} />
        <p className="text-sm text-ink-3">
          {isExpense
            ? 'Gastos que pagás ahora con plata de la caja (o con otro medio). Si no hay, seguí.'
            : 'Compras que pagás ahora con plata de la caja. Si no hay, seguí.'}
        </p>
        {p.concealed ? (
          <Notice>Cierre a ciegas: lo ya registrado durante la caja se muestra después de contar. No se vuelve a cargar acá.</Notice>
        ) : recorded.length > 0 && (
          <Card title={`${isExpense ? 'Gastos' : 'Compras'} ya registrados (no se vuelven a cargar)`}>
            {recorded.map(r => <Row key={r.key} label={r.description} value={formatMoney(r.amount)} tone="muted" />)}
          </Card>
        )}
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-line bg-surface text-brand transition active:scale-[0.98] active:bg-muted"
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-brand text-white">
            <Plus size={28} strokeWidth={2.5} />
          </span>
          <span className="font-semibold">Agregar {noun}</span>
        </button>
        {p.error && <Notice tone="error">{p.error}</Notice>}
      </div>

      {adding && (
        <AddLineSheet
          list={list}
          methods={p.methods}
          onClose={() => setAdding(false)}
          onAdd={entry => {
            const t = addLine(state, list, entry, newId)
            if (t.error) return t.error
            p.setState(t.state)
            setAdding(false)
            toast(`Agregaste ${isExpense ? 'un gasto' : 'una compra'} de ${formatMoney(parseCashAmount(entry.amount) ?? 0)}`, 'success')
            return null
          }}
        />
      )}

      <div className="fixed inset-x-0 bottom-0 z-30">
        <TotalDropup
          total={formatMoney(sumLines(lines))}
          count={count}
          title={isExpense ? 'Gastos al cierre' : 'Compras al cierre'}
          cta="Siguiente"
          onCta={() => p.onNext()}
          empty={<p className="px-4 py-8 text-center text-ink-3">Todavía no cargaste {isExpense ? 'gastos' : 'compras'}.</p>}
        >
          {lines.length > 0 && (
            <ul className="divide-y divide-line-soft">
              {lines.map((l: WizardLine) => (
                <li key={l.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{l.description || (isExpense ? 'Gasto' : 'Compra')}</p>
                    {isExpense && <p className="text-sm text-ink-3">{methodName(l.paymentMethodId)}</p>}
                  </div>
                  <span className="text-lg font-bold tabular-nums">{formatMoney(l.amount)}</span>
                  <button
                    type="button"
                    aria-label={`Quitar ${l.description || noun}`}
                    className="-mr-2 p-2 text-ink-4 active:text-danger"
                    onClick={() => p.setState(removeLine(state, list, l.id))}
                  >
                    <X size={20} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </TotalDropup>
      </div>
    </>
  )
}

/** Ventana para cargar un gasto o una compra: importe con el teclado propio, medio de pago y descripción. */
function AddLineSheet({ list, methods, onClose, onAdd }: {
  list: 'expenses' | 'purchases'
  methods: ExpenseMethod[]
  onClose(): void
  /** Devuelve el error si no se pudo agregar. */
  onAdd(entry: { amount: string; description: string; paymentMethodId: string | null }): string | null
}) {
  const isExpense = list === 'expenses'
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [method, setMethod] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const add = () => {
    const e = onAdd({ amount, description, paymentMethodId: isExpense ? methods[method]?.id ?? null : null })
    if (e) {
      setError(e)
      failure()
    }
  }
  return (
    <Sheet title={isExpense ? 'Nuevo gasto' : 'Nueva compra'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <AmountDisplay label="Importe" input={amount} />
        {isExpense && methods.length > 1 && (
          <div className="no-scrollbar -mx-4 flex snap-x gap-2 overflow-x-auto px-4 py-1" role="group" aria-label="Pagado con">
            {methods.map((m, i) => (
              <button
                key={m.id ?? 'cash'}
                type="button"
                aria-pressed={i === method}
                onClick={() => setMethod(i)}
                className={clsx(
                  'min-h-11 shrink-0 snap-start rounded-full px-4 text-sm font-semibold whitespace-nowrap ring-1',
                  i === method ? 'bg-brand text-white ring-brand' : 'bg-surface text-ink ring-line',
                )}
              >
                {m.name}
              </button>
            ))}
          </div>
        )}
        <Field label="Descripción (opcional)" value={description} maxLength={255} enterKeyHint="done" onChange={e => setDescription(e.target.value)} onKeyDown={e => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />
        {error && <Notice tone="error">{error}</Notice>}
        <Keypad onKey={k => setAmount(v => typeCashAmount(v, k))} />
        <Button big className="w-full" onClick={add} disabled={!amount}>
          Agregar
        </Button>
      </div>
    </Sheet>
  )
}

function WithdrawalsStep(p: StepProps & { concealed: boolean; remaining: number }) {
  const { state, rows } = p
  const [selected, setSelected] = useState(0)
  const index = Math.min(selected, rows.length - 1)
  const row = rows[index]
  const input = state.withdrawals[row.key]?.input ?? ''

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-3">Tocá cada retiro y escribí lo que sacás de la caja. Lo que no retires queda para la próxima caja.</p>
      <ul className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const value = state.withdrawals[r.key]?.input ?? ''
          return (
            <li key={r.key}>
              <button
                type="button"
                aria-pressed={i === index}
                onClick={() => setSelected(i)}
                className={clsx(
                  'flex w-full items-center justify-between gap-3 rounded-2xl bg-surface p-4 text-left ring-1',
                  i === index ? 'ring-2 ring-brand' : 'ring-line',
                )}
              >
                <div>
                  <div className="font-semibold">{r.name}</div>
                  {r.suggested !== null && !p.concealed && <div className="text-sm text-ink-3">Sugerido: {formatMoney(r.suggested)}</div>}
                </div>
                <div className="text-2xl font-extrabold tabular-nums">{value ? formatMoney(parseCashAmount(value) ?? 0) : '$ —'}</div>
              </button>
            </li>
          )
        })}
      </ul>
      {p.error && <Notice tone="error">{p.error}</Notice>}
      {row.suggested !== null && row.suggested > 0 && !p.concealed && (
        <Button variant="secondary" onClick={() => p.setState(setWithdrawal(state, row, String(row.suggested), newId))}>
          Usar el sugerido para {row.name}
        </Button>
      )}
      <Keypad onKey={k => p.setState(setWithdrawal(state, row, typeCashAmount(input, k), newId))} />

      <div className="fixed inset-x-0 bottom-0 z-30">
        <TotalDropup
          total={signedMoney(p.remaining)}
          totalTone={p.remaining < 0 ? 'danger' : undefined}
          count="Restante para la próxima caja"
          title="Resumen del cierre"
          cta="Siguiente"
          onCta={() => p.onNext()}
        >
          <div className="px-4 py-3">
            <ClosingSummary state={state} preview={p.preview} methods={p.methods} remaining={p.remaining} />
          </div>
        </TotalDropup>
      </div>
    </div>
  )
}

/** Lo cargado en los pasos anteriores, chico y arriba, para no perder de vista de dónde se viene. */
function SoFar({ state, methods, upTo }: { state: WizardState; methods: ExpenseMethod[]; upTo: 'expenses' | 'purchases' }) {
  const counted = parseCashAmount(state.counted) ?? 0
  const methodName = (id: string | null) => (id === null ? 'Efectivo' : methods.find(m => m.id === id)?.name ?? 'Otro medio')
  return (
    <div className="rounded-2xl bg-surface px-4 py-3 ring-1 ring-line">
      <Row label="Efectivo contado" value={formatMoney(counted)} />
      {upTo === 'purchases' && (
        <div className="mt-2 border-t border-line-soft pt-2">
          <Row label={linesLabel(state.expenses.length, 'gasto')} value={formatMoney(sumLines(state.expenses))} />
          {state.expenses.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {state.expenses.map(l => (
                <li key={l.id} className="flex justify-between gap-3 text-sm text-ink-3">
                  <span className="truncate">
                    {l.description || 'Gasto'} · {methodName(l.paymentMethodId)}
                  </span>
                  <span className="tabular-nums">{formatMoney(l.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

/** Detalle de la barra de retiros: de dónde sale el restante. */
function ClosingSummary({ state, preview, remaining }: { state: WizardState; preview: Preview; methods: ExpenseMethod[]; remaining: number }) {
  return (
    <div className="flex flex-col gap-1">
      <Row label="Efectivo contado" value={formatMoney(preview.countedCash)} />
      <Row label={`${linesLabel(state.expenses.length, 'gasto')} (en efectivo)`} value={`−${formatMoney(preview.closingExpensesCash)}`} />
      <Row label={linesLabel(state.purchases.length, 'compra')} value={`−${formatMoney(preview.closingPurchasesCash)}`} />
      <Row label="Retiros" value={`−${formatMoney(preview.withdrawalsTotal)}`} />
      <div className="mt-1 border-t border-line-soft pt-2">
        <Row strong label="Restante" value={signedMoney(remaining)} tone={remaining < 0 ? 'danger' : undefined} />
      </div>
    </div>
  )
}

const linesLabel = (n: number, noun: 'gasto' | 'compra') => {
  const female = noun === 'compra'
  if (n === 0) return `Sin ${noun}s`
  return `${n} ${noun}${n === 1 ? '' : 's'} cargad${female ? 'a' : 'o'}${n === 1 ? '' : 's'}`
}

function Done({ result, onDone }: { result: { confirmed: ConfirmedClosing; expected: number | null; difference: number }; onDone: () => void }) {
  const { confirmed } = result
  const closing = confirmed.response.closing
  const difference = closing ? closing.difference : result.expected === null ? null : result.difference
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas p-4" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 1rem)' }}>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto text-center">
        <SuccessCheck className="size-28 shrink-0" />
        <div className="anim-fade-up">
          <div className="text-3xl font-extrabold">¡Caja cerrada!</div>
          <p className="mt-1 text-ink-2">{confirmed.queued ? 'El cierre quedó guardado en este celular.' : 'El cierre de caja quedó confirmado.'}</p>
        </div>
        <Card className="anim-fade-up w-full text-left">
          <Row strong label="Restante (fondo de la próxima caja)" value={signedMoney(confirmed.remaining)} />
          {closing?.countedCash !== undefined && closing?.countedCash !== null && <Row label="Efectivo contado" value={formatMoney(closing.countedCash)} />}
          {closing?.expectedCash !== undefined && closing?.expectedCash !== null && <Row label="Efectivo esperado" value={formatMoney(closing.expectedCash)} />}
          {difference !== null && difference !== undefined && (
            <Row label={closing ? 'Diferencia' : 'Diferencia estimada'} value={differenceLabel(difference)} tone={difference < 0 ? 'danger' : undefined} />
          )}
          {closing && <Row label="Venta total" value={formatMoney(closing.salesTotal)} />}
        </Card>
        {closing?.reviewStatus === 'PENDING' && <Notice tone="warning">El cierre quedó pendiente de revisión por un administrador.</Notice>}
        {confirmed.queued && <Notice tone="warning">Quedó guardado en el celular y se sube solo cuando haya conexión.</Notice>}
      </div>
      <div className="safe-bottom">
        <Button big className="w-full" onClick={onDone}>Listo</Button>
      </div>
    </div>
  )
}
