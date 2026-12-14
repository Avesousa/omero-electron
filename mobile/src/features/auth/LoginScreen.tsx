import { useState } from 'react'
import { Link } from 'react-router-dom'
import { login, useSession } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'

export function LoginScreen() {
  const lost = useSession(s => s.lostReason)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const r = await login(email, password)
    setBusy(false)
    if (!r.ok) setError(r.status === 401 ? 'Email o contraseña incorrectos.' : r.error)
  }

  return (
    <div className="flex min-h-full flex-col justify-center gap-6 px-6 py-10">
      <div>
        <h1 className="text-3xl font-bold">Omero Caja</h1>
        <p className="mt-1 text-slate-600">Ingresá con la cuenta de tu negocio.</p>
      </div>
      {lost === 'expired' && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">La sesión de esta caja venció. Ingresá de nuevo.</p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email" type="email" autoComplete="email" inputMode="email" value={email} onChange={e => setEmail(e.target.value)} required />
        <Field label="Contraseña" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button big type="submit" disabled={busy}>
          {busy ? 'Ingresando…' : 'Ingresar'}
        </Button>
      </form>
      <p className="text-center text-slate-600">
        ¿No tenés cuenta?{' '}
        <Link to="/registro" className="font-semibold text-brand">
          Registrá tu negocio
        </Link>
      </p>
    </div>
  )
}
