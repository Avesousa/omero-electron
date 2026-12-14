import type { InputHTMLAttributes } from 'react'

export function Field({ label, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-600">{label}</span>
      <input
        {...rest}
        className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
      />
      {error && <span className="mt-1 block text-sm text-red-600">{error}</span>}
    </label>
  )
}
