import { useState } from 'react'
import { Link } from 'react-router-dom'
import { register } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { AuthLayout } from './AuthLayout'

export function RegisterScreen() {
  const [businessName, setBusinessName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password.length < 8) {
      setError('La contraseña tiene que tener al menos 8 caracteres.')
      return
    }
    setBusy(true)
    setError(null)
    const r = await register(businessName, email, password)
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  return (
    <AuthLayout
      title="Creá tu cuenta"
      subtitle="Tu negocio queda listo para vender desde este celular."
      footer={
        <>
          ¿Ya tenés cuenta?{' '}
          <Link to="/" className="font-semibold text-brand">
            Ingresá
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Nombre del negocio" autoComplete="organization" value={businessName} onChange={e => setBusinessName(e.target.value)} required />
        <Field label="Email" type="email" inputMode="email" autoComplete="email" placeholder="tu@negocio.com" value={email} onChange={e => setEmail(e.target.value)} required />
        <Field label="Contraseña (mínimo 8)" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required />
        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {error}
          </p>
        )}
        <Button big type="submit" disabled={busy} className="mt-1">
          {busy ? 'Creando…' : 'Crear cuenta'}
        </Button>
      </form>
    </AuthLayout>
  )
}
