import { Eye, EyeOff } from 'lucide-react'
import { useId, useState, type InputHTMLAttributes } from 'react'

export function Field({ label, error, type, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string }) {
  const id = useId()
  const isPassword = type === 'password'
  const [show, setShow] = useState(false)
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-2">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          {...rest}
          type={isPassword && show ? 'text' : type}
          aria-invalid={error ? true : undefined}
          className={
            'min-h-12 w-full rounded-xl bg-canvas px-3 text-base text-ink ring-1 ring-line outline-none transition placeholder:text-ink-4 focus:bg-surface focus:ring-2 focus:ring-brand' +
            (isPassword ? ' pr-12' : '') +
            (error ? ' ring-danger' : '')
          }
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow(s => !s)}
            aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-ink-3 active:text-ink"
          >
            {show ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        )}
      </div>
      {error && <span className="mt-1 block text-sm text-danger">{error}</span>}
    </div>
  )
}
