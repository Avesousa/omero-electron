import { useState } from 'react'
import { Link } from 'react-router-dom'
import { login, useSession } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { AuthLayout } from './AuthLayout'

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
    <AuthLayout
      title="Omero Caja"
      subtitle="Ingresá con la cuenta de tu negocio."
      footer={
        <>
          ¿No tenés cuenta?{' '}
          <Link to="/registro" className="font-semibold text-brand">
            Registrá tu negocio
          </Link>
        </>
      }
    >
      {lost === 'expired' && (
        <p className="mb-4 rounded-xl bg-warn-soft p-3 text-sm text-warn">La sesión de esta caja venció. Ingresá de nuevo.</p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email" type="email" autoComplete="email" inputMode="email" placeholder="tu@negocio.com" value={email} onChange={e => setEmail(e.target.value)} required />
        <Field label="Contraseña" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {error}
          </p>
        )}
        <Button big type="submit" disabled={busy} className="mt-1">
          {busy ? 'Ingresando…' : 'Ingresar'}
        </Button>
      </form>
    </AuthLayout>
  )
}
