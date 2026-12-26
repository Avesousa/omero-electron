import { Delete } from 'lucide-react'
import { PadKey } from './PadKey'
import { useTyping } from '../../../ui/useTyping'

/** Teclado numérico de las hojas (cantidad, peso, importe). `extra` es la tecla de abajo a la izquierda. */
export function NumberPad({ onKey, extra = '00' }: { onKey(key: string): void; extra?: '.' | '00' | null }) {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
  if (useTyping()) return null
  return (
    <div className="grid grid-cols-3 gap-2">
      {digits.map(d => (
        <PadKey key={d} label={d} onPress={() => onKey(d)} />
      ))}
      {extra ? (
        <PadKey label={extra === '.' ? ',' : extra} ariaLabel={extra === '.' ? 'Coma decimal' : extra} onPress={() => onKey(extra)} />
      ) : (
        <span />
      )}
      <PadKey label="0" onPress={() => onKey('0')} />
      <PadKey label={<Delete size={24} />} ariaLabel="Borrar" tone="action" onPress={() => onKey('Backspace')} />
    </div>
  )
}
