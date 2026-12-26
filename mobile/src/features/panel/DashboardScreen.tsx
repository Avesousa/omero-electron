import clsx from 'clsx'
import { ArrowDownRight, ArrowUpRight, RefreshCw, WifiOff } from 'lucide-react'
import { useMemo, useState } from 'react'
import { makePeriod, percentChange, presetPeriod, type PanelData, type PeriodKey } from '../../domain/dashboard'
import { formatMoney } from '../../domain/money'
import { tap } from '../../native/haptics'
import { Button } from '../../ui/Button'
import { Sheet } from '../venta/components/Sheet'
import { SubHeader } from './SubHeader'
import { usePanelData } from './usePanelData'

const CHIPS: { key: PeriodKey; label: string }[] = [
  { key: 'hoy', label: 'Hoy' },
  { key: '7d', label: '7 días' },
  { key: '30d', label: '30 días' },
  { key: 'otro', label: 'Otro' },
]
const PREV_LABEL: Record<PeriodKey, string> = { hoy: 'ayer', '7d': 'los 7 días anteriores', '30d': 'los 30 días anteriores', otro: 'el período anterior' }

const timeFmt = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit' })
const dayTimeFmt = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const shortDay = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short' })
const dayOf = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function DashboardScreen() {
  const [key, setKey] = useState<PeriodKey>('hoy')
  const [custom, setCustom] = useState<{ start: string; end: string } | null>(null)
  const [picking, setPicking] = useState(false)
  // Hoy / 7 / 30 se recalculan al entrar, así a la medianoche no queda el día viejo.
  const period = useMemo(
    () => (key === 'otro' && custom ? makePeriod('otro', custom.start, custom.end) : presetPeriod(key === 'otro' ? 'hoy' : key)),
    [key, custom],
  )
  const { data, at, loading, error, offline, reload } = usePanelData(period)

  return (
    <div className="flex flex-col pb-6">
      <SubHeader title="Dashboard" />
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 py-3">
        {CHIPS.map(c => (
          <button
            key={c.key}
            type="button"
            onClick={() => {
              tap()
              if (c.key === 'otro') setPicking(true)
              else setKey(c.key)
            }}
            className={clsx(
              'shrink-0 rounded-full px-4 py-2 text-sm font-semibold ring-1',
              key === c.key ? 'bg-brand text-white ring-brand' : 'bg-surface text-ink-2 ring-line',
            )}
          >
            {c.key === 'otro' && key === 'otro' && custom
              ? `${shortDay.format(dayOf(custom.start))} – ${shortDay.format(dayOf(custom.end))}`
              : c.label}
          </button>
        ))}
      </div>

      <StatusLine at={at} loading={loading} offline={offline} error={error} onRetry={() => void reload()} />

      {data ? (
        <Content data={data} prevLabel={PREV_LABEL[key]} />
      ) : loading ? (
        <p className="px-4 py-10 text-center text-ink-3">Cargando…</p>
      ) : (
        <div className="mx-4 rounded-2xl bg-surface p-5 text-center ring-1 ring-line">
          <WifiOff className="mx-auto mb-2 text-ink-4" />
          <p className="font-semibold">El dashboard necesita conexión</p>
          <p className="mt-1 text-sm text-ink-3">Cuando vuelva, se carga solo. Lo último que veas queda guardado en este celular.</p>
        </div>
      )}

      {picking && (
        <RangeSheet
          initial={custom ?? { start: period.start, end: period.end }}
          onClose={() => setPicking(false)}
          onPick={r => {
            setCustom(r)
            setKey('otro')
            setPicking(false)
          }}
        />
      )}
    </div>
  )
}

function StatusLine({ at, loading, offline, error, onRetry }: { at: string | null; loading: boolean; offline: boolean; error: string | null; onRetry(): void }) {
  if (!at && !error) return null
  const when = at ? (new Date(at).toDateString() === new Date().toDateString() ? timeFmt.format(new Date(at)) : dayTimeFmt.format(new Date(at))) : null
  return (
    <div className={clsx('mx-4 mb-3 flex items-center gap-2 text-xs', offline || error ? 'text-warn' : 'text-ink-3')}>
      {offline && <WifiOff size={14} />}
      <span className="flex-1">
        {error ? error : offline ? `Sin conexión: datos de las ${when}` : loading ? 'Actualizando…' : `Actualizado a las ${when}`}
      </span>
      {!loading && (
        <button type="button" onClick={onRetry} aria-label="Actualizar" className="rounded-lg p-1.5 active:bg-muted">
          <RefreshCw size={14} />
        </button>
      )}
    </div>
  )
}

function Delta({ now, before, invert = false }: { now: number; before: number | null | undefined; invert?: boolean }) {
  const pct = percentChange(now, before)
  if (pct === null) return <span className="text-xs text-ink-4">sin comparar</span>
  const up = pct >= 0
  const good = invert ? !up : up
  const Icon = up ? ArrowUpRight : ArrowDownRight
  return (
    <span className={clsx('inline-flex items-center gap-0.5 text-xs font-semibold', pct === 0 ? 'text-ink-3' : good ? 'text-ok' : 'text-danger')}>
      <Icon size={14} />
      {Math.abs(pct)}%
    </span>
  )
}

function Content({ data, prevLabel }: { data: PanelData; prevLabel: string }) {
  const { totals, previous } = data
  return (
    <div className="flex flex-col gap-3 px-4">
      {/* Cifra principal */}
      <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
        <p className="text-sm font-medium text-ink-3">Vendiste</p>
        <p className="mt-0.5 text-3xl font-bold tabular-nums">{formatMoney(totals.sales)}</p>
        <p className="mt-1 flex items-center gap-1.5 text-sm text-ink-3">
          <Delta now={totals.sales} before={previous?.sales} /> contra {prevLabel}
        </p>
        <Sparkline values={data.days.map(d => d.sales)} />
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Mini label="Ventas" value={String(totals.transactions)} now={totals.transactions} before={previous?.transactions} />
        <Mini label="Ticket prom." value={formatMoney(totals.averageTicket)} now={totals.averageTicket} before={previous?.averageTicket} />
        <Mini label="Ganancia" value={formatMoney(totals.profit)} now={totals.profit} before={previous?.profit} />
      </div>

      {data.days.length > 1 && <DailyBars days={data.days} />}

      <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
        <p className="mb-3 font-semibold">Cómo te pagaron</p>
        {data.methods.length === 0 ? (
          <p className="text-sm text-ink-3">Todavía no hay cobros en este período.</p>
        ) : (
          <MethodBars methods={data.methods} />
        )}
      </div>

      {data.recentSales && (
        <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
          <p className="mb-2 font-semibold">Últimas ventas</p>
          {data.recentSales.length === 0 ? (
            <p className="text-sm text-ink-3">No hay ventas en este período.</p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {data.recentSales.slice(0, 10).map(s => (
                <li key={s.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {s.items} {s.items === 1 ? 'producto' : 'productos'}
                      {s.methods && <span className="text-ink-3"> · {s.methods}</span>}
                    </p>
                    <p className="text-xs text-ink-4">{s.createdAt ? dayTimeFmt.format(new Date(s.createdAt)) : ''}</p>
                  </div>
                  <span
                    className={clsx(
                      'rounded-full px-2 py-0.5 text-xs font-semibold',
                      s.credit ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok',
                    )}
                  >
                    {s.credit ? 'Fiado' : 'Cobrada'}
                  </span>
                  <span className="w-24 text-right font-semibold tabular-nums">{formatMoney(s.total)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function Mini({ label, value, now, before }: { label: string; value: string; now: number; before: number | null | undefined }) {
  return (
    <div className="min-w-0 rounded-2xl bg-surface p-3 ring-1 ring-line">
      <p className="truncate text-xs text-ink-3">{label}</p>
      <p className="truncate text-base font-bold tabular-nums">{value}</p>
      <Delta now={now} before={before} />
    </div>
  )
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null
  const max = Math.max(...values, 1)
  const w = 300
  const h = 48
  const step = w / (values.length - 1)
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * (h - 4) - 2).toFixed(1)}`)
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="mt-3 h-12 w-full text-brand" aria-hidden="true">
      <polygon points={`0,${h} ${pts.join(' ')} ${w},${h}`} className="fill-brand-soft" />
      <polyline points={pts.join(' ')} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}

function DailyBars({ days }: { days: { date: string; sales: number }[] }) {
  const max = Math.max(...days.map(d => d.sales), 1)
  const best = days.reduce((a, b) => (b.sales > a.sales ? b : a), days[0])
  return (
    <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
      <div className="mb-3 flex items-baseline justify-between">
        <p className="font-semibold">Ventas por día</p>
        {best.sales > 0 && (
          <p className="text-xs text-ink-3">
            Mejor día: {shortDay.format(dayOf(best.date))}, {formatMoney(best.sales)}
          </p>
        )}
      </div>
      <div className="flex h-28 items-end gap-[3px]">
        {days.map(d => (
          <div
            key={d.date}
            title={`${shortDay.format(dayOf(d.date))}: ${formatMoney(d.sales)}`}
            className={clsx('flex-1 rounded-t-[4px]', d === best && d.sales > 0 ? 'bg-brand' : 'bg-brand/40')}
            style={{ height: `${Math.max((d.sales / max) * 100, d.sales > 0 ? 4 : 1)}%` }}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-ink-4">
        <span>{shortDay.format(dayOf(days[0].date))}</span>
        <span>{shortDay.format(dayOf(days[days.length - 1].date))}</span>
      </div>
    </div>
  )
}

function MethodBars({ methods }: { methods: { name: string; color: string | null; amount: number }[] }) {
  const total = methods.reduce((s, m) => s + m.amount, 0) || 1
  return (
    <ul className="flex flex-col gap-3">
      {methods.map(m => {
        const pct = Math.round((m.amount / total) * 100)
        return (
          <li key={m.name}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate font-medium">{m.name}</span>
              <span className="shrink-0 tabular-nums text-ink-2">
                {formatMoney(m.amount)} <span className="text-ink-4">· {pct}%</span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%`, ...(m.color ? { backgroundColor: m.color } : {}) }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function RangeSheet({ initial, onClose, onPick }: { initial: { start: string; end: string }; onClose(): void; onPick(r: { start: string; end: string }): void }) {
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const valid = !!start && !!end && start <= end
  const input = 'min-h-12 w-full rounded-xl bg-canvas px-3 text-base text-ink ring-1 ring-line outline-none focus:ring-2 focus:ring-brand'
  return (
    <Sheet title="Elegí las fechas" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="text-sm font-medium text-ink-2">
          Desde
          <input type="date" value={start} max={end || undefined} onChange={e => setStart(e.target.value)} className={clsx(input, 'mt-1.5')} />
        </label>
        <label className="text-sm font-medium text-ink-2">
          Hasta
          <input type="date" value={end} min={start || undefined} onChange={e => setEnd(e.target.value)} className={clsx(input, 'mt-1.5')} />
        </label>
        {!valid && <p className="text-sm text-danger">La fecha de inicio tiene que ser anterior a la de fin.</p>}
        <Button big disabled={!valid} onClick={() => onPick({ start, end })}>
          Ver este período
        </Button>
      </div>
    </Sheet>
  )
}
