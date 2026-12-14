import clsx from 'clsx'
import type { ButtonHTMLAttributes } from 'react'
import { tap } from '../native/haptics'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({
  variant = 'primary',
  big,
  className,
  onClick,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; big?: boolean }) {
  return (
    <button
      {...rest}
      onClick={e => {
        tap()
        onClick?.(e)
      }}
      className={clsx(
        'rounded-2xl font-semibold transition active:scale-[0.97] disabled:opacity-40',
        big ? 'min-h-14 px-5 text-lg' : 'min-h-11 px-4',
        variant === 'primary' && 'bg-brand text-white active:bg-brand-dark',
        variant === 'secondary' && 'bg-white text-ink ring-1 ring-slate-200 active:bg-slate-100',
        variant === 'ghost' && 'text-slate-600 active:bg-slate-100',
        variant === 'danger' && 'bg-red-600 text-white active:bg-red-700',
        className,
      )}
    />
  )
}
