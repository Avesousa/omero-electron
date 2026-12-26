import { ChevronLeft } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { tap } from '../../native/haptics'

/** Encabezado de una pantalla del Panel, con Volver al menú. */
export function SubHeader({ title }: { title: string }) {
  const navigate = useNavigate()
  return (
    <header className="flex items-center px-2 pt-2">
      <button
        type="button"
        onClick={() => {
          tap()
          navigate('/panel')
        }}
        className="flex min-h-11 items-center gap-0.5 rounded-xl px-2 font-medium text-ink-2 active:bg-muted"
      >
        <ChevronLeft size={24} /> Panel
      </button>
      <h1 className="flex-1 pr-20 text-center text-lg font-bold">{title}</h1>
    </header>
  )
}
