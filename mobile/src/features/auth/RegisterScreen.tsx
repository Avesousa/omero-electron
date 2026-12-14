import { useState } from 'react'
import { Link } from 'react-router-dom'
import { register } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'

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
    <div className="flex min-h-full flex-col justify-center gap-6 px-6 py-10">
      <div>
        <h1 className="text-3xl font-bold">Creá tu cuenta</h1>
        <p className="mt-1 text-slate-600">Tu negocio queda listo para vender desde este celular.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Nombre del negocio" value={businessName} onChange={e => setBusinessName(e.target.value)} required />
        <Field label="Email" type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
        <Field label="Contraseña (mínimo 8)" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button big type="submit" disabled={busy}>
          {busy ? 'Creando…' : 'Crear cuenta'}
        </Button>
      </form>
      <p className="text-center text-slate-600">
        ¿Ya tenés cuenta?{' '}
        <Link to="/" className="font-semibold text-brand">
          Ingresá
        </Link>
      </p>
    </div>
  )
}
