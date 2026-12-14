import clsx from 'clsx'
import { isMixedProduct, unitPriceOfProduct } from '../../../domain/cartLines'
import { formatMoney } from '../../../domain/money'
import { formatKg } from '../../../domain/quantity'
import { LARGE_WEIGHT_KG, weightEntrySubtotal, weightEntryValue } from '../../../domain/weightEntry'
import { toast } from '../../../ui/Toast'
import { useCart } from '../../../state/cart'
import { Button } from '../../../ui/Button'
import { useHardwareKeys } from '../useHardwareKeys'
import type { WeightEntryFlow } from '../useWeightEntry'
import { NumberPad } from './NumberPad'
import { Sheet } from './Sheet'

/** Hoja de peso: kg (o gramos) y, en productos por unidad y peso, unidades. Al corregir una pesada, también quitarla. */
export function WeightSheet({ flow }: { flow: WeightEntryFlow }) {
  const remove = useCart(s => s.remove)
  const { state, key, close } = flow
  useHardwareKeys({ onKey: key, onScan: () => toast('Terminá de cargar el peso antes de escanear', 'error') }, !!state)
  if (!state) return null
  const { product, tab, gramsMode, input, largeWeightWarning, editLineId, currentWeightKg } = state
  const mixed = isMixedProduct(product)
  const value = weightEntryValue(state)
  const unitLabel = tab === 'UNIT' ? 'u' : gramsMode ? 'g' : 'kg'

  return (
    <Sheet
      title={editLineId ? `Corregir peso · ${product.name}` : product.name}
      subtitle={
        <>
          {formatMoney(product.price)} /kg
          {mixed && <> · {formatMoney(unitPriceOfProduct(product))} /u</>}
        </>
      }
      onClose={close}
    >
      {mixed && !editLineId && (
        <Segmented
          options={[['KG', 'Por peso'], ['UNIT', 'Por unidad']]}
          value={tab}
          onChange={v => v !== tab && key('/')}
        />
      )}
      {tab === 'KG' && (
        <Segmented options={[['kg', 'Kilos'], ['g', 'Gramos']]} value={gramsMode ? 'g' : 'kg'} onChange={v => v !== (gramsMode ? 'g' : 'kg') && key('*')} />
      )}

      <div className="my-3 rounded-2xl bg-slate-100 px-4 py-3 text-right">
        <p className="text-left text-xs font-medium text-slate-500">
          {tab === 'UNIT' ? 'Unidades' : gramsMode ? 'Peso en gramos' : 'Peso en kilos'}
          {!value && editLineId && currentWeightKg != null && <> · ahora {formatKg(currentWeightKg)}</>}
          {value && tab === 'KG' && gramsMode && <> · {formatKg(value.quantity)}</>}
        </p>
        <p className="text-4xl font-bold tabular-nums">
          {input === '' ? '0' : input.replace('.', ',')} <span className="text-2xl text-slate-400">{unitLabel}</span>
        </p>
        <p className="text-lg font-semibold text-brand tabular-nums">{value ? formatMoney(weightEntrySubtotal(state)) : ' '}</p>
      </div>

      {largeWeightWarning && value && (
        <p className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800" role="alert">
          ¿Son <strong>{formatKg(value.quantity)}</strong>? Es {LARGE_WEIGHT_KG} kg o más. Tocá Agregar otra vez para confirmar.
        </p>
      )}

      <NumberPad onKey={key} extra={tab === 'KG' && !gramsMode ? '.' : null} />

      <div className="mt-3 flex gap-2">
        {editLineId && (
          <Button
            variant="secondary"
            big
            className="text-red-600"
            onClick={() => {
              remove(editLineId)
              close()
            }}
          >
            Quitar
          </Button>
        )}
        <Button big className="flex-1" disabled={!value} onClick={() => key('Enter')}>
          {editLineId ? 'Guardar' : 'Agregar'}
        </Button>
      </div>
    </Sheet>
  )
}

function Segmented<T extends string>({ options, value, onChange }: {
  options: [T, string][]
  value: T
  onChange(v: T): void
}) {
  return (
    <div className="mb-2 grid grid-flow-col gap-1 rounded-2xl bg-slate-100 p-1" role="tablist">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={v === value}
          onClick={() => onChange(v)}
          className={clsx('min-h-10 rounded-xl text-sm font-semibold', v === value ? 'bg-white text-ink shadow-sm' : 'text-slate-500')}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
