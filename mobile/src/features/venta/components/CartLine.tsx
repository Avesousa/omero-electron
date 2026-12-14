import { Scale, Tag, Trash2 } from 'lucide-react'
import { useRef, useState, type PointerEvent } from 'react'
import { isWeightLine, lineQuantityLabel } from '../../../domain/cartLines'
import { formatMoney } from '../../../domain/money'
import { lineSavings } from '../../../domain/promotions'
import type { CartItem } from '../../../domain/types'

/** Distancia para quitar la línea deslizándola a la izquierda. */
const SWIPE_DELETE_PX = 96
const TAP_SLOP_PX = 8

/** Línea del carrito: tocarla la edita; deslizarla a la izquierda la quita. */
export function CartLine({ item, highlight, onTap, onRemove }: {
  item: CartItem
  highlight?: boolean
  onTap(): void
  onRemove(): void
}) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; horizontal: boolean | null } | null>(null)
  const savings = lineSavings(item)
  const weight = isWeightLine(item)

  const onDown = (e: PointerEvent) => {
    start.current = { x: e.clientX, y: e.clientY, horizontal: null }
  }
  const onMove = (e: PointerEvent) => {
    const s = start.current
    if (!s) return
    const mx = e.clientX - s.x
    const my = e.clientY - s.y
    if (s.horizontal === null && Math.hypot(mx, my) > TAP_SLOP_PX) {
      s.horizontal = Math.abs(mx) > Math.abs(my)
      if (s.horizontal) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    }
    if (s.horizontal) setDx(Math.min(0, Math.max(-160, mx)))
  }
  const onUp = () => {
    const s = start.current
    start.current = null
    if (!s) return
    if (s.horizontal === null) onTap()
    else if (s.horizontal && dx <= -SWIPE_DELETE_PX) onRemove()
    setDx(0)
  }

  return (
    <li className="relative overflow-hidden">
      <div className="absolute inset-0 flex items-center justify-end gap-2 bg-red-600 pr-5 font-semibold text-white">
        <Trash2 size={20} /> Quitar
      </div>
      <div
        role="button"
        tabIndex={0}
        aria-label={`${item.name}, ${lineQuantityLabel(item)}, ${formatMoney(item.total)}. Tocá para cambiar la cantidad.`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          start.current = null
          setDx(0)
        }}
        onKeyDown={e => e.key === ' ' && onTap()}
        style={{ transform: `translateX(${dx}px)`, touchAction: 'pan-y' }}
        className={`relative flex items-center gap-3 px-4 py-3 ${dx === 0 ? 'transition-transform' : ''} ${highlight ? 'bg-green-50' : 'bg-white'} active:bg-slate-50`}
      >
        <div className="flex min-w-12 flex-col items-center rounded-xl bg-slate-100 px-2 py-1">
          {weight && <Scale size={12} className="text-slate-500" />}
          <span className="text-base font-bold tabular-nums">{lineQuantityLabel(item).replace(' kg', '')}</span>
          {weight && <span className="text-[10px] font-medium text-slate-500">kg</span>}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{item.name}</p>
          <p className="text-sm text-slate-500 tabular-nums">
            {formatMoney(item.price)} {weight ? '/kg' : 'c/u'}
          </p>
          {item.promotionName && (
            <p className="mt-0.5 flex items-center gap-1 truncate text-xs font-semibold text-brand">
              <Tag size={12} /> {item.promotionName}
              {savings > 0 && <> · ahorrás {formatMoney(savings)}</>}
            </p>
          )}
        </div>
        <div className="text-right">
          {savings > 0 && <p className="text-xs text-slate-400 line-through tabular-nums">{formatMoney(item.total + savings)}</p>}
          <p className="text-lg font-bold tabular-nums">{formatMoney(item.total)}</p>
        </div>
      </div>
    </li>
  )
}
