import { Fingerprint, ScanFace } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { biometricAvailable, biometricLabel, verifyBiometric, type BiometricKind } from '../../native/biometric'
import { enterWithSavedDevice, login, useSession } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { AuthLayout } from './AuthLayout'
import { welcomeTitle } from './welcome'

export function LoginScreen() {
  const lost = useSession(s => s.lostReason)
  const lastName = useSession(s => s.lastName)
  // locked = la caja sigue guardada en el celular y la huella / Face ID está activada.
  const canUseBiometric = useSession(s => s.status === 'locked')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [kind, setKind] = useState<BiometricKind>('fingerprint')
  const asked = useRef(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const r = await login(email, password)
    setBusy(false)
    if (!r.ok) setError(r.status === 401 ? 'Email o contraseña incorrectos.' : r.error)
  }

  const unlock = async (deviceCredential = false) => {
    setBusy(true)
    setError(null)
    const ok = await verifyBiometric(deviceCredential)
    if (ok) await enterWithSavedDevice()
    else setError('No se pudo verificar. Probá de nuevo o ingresá con tu contraseña.')
    setBusy(false)
  }

  // Al abrir la app con la huella activada, se pide una vez sola; si se cancela, queda el formulario.
  useEffect(() => {
    if (!canUseBiometric || asked.current) return
    asked.current = true
    void biometricAvailable().then(r => setKind(r.kind))
    void unlock()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseBiometric])

  const BioIcon = kind === 'face' ? ScanFace : Fingerprint
  return (
    <AuthLayout
      title={welcomeTitle(lastName)}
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
      {canUseBiometric && (
        <>
          <div className="my-4 flex items-center gap-3 text-xs text-ink-4" aria-hidden>
            <span className="h-px flex-1 bg-line" />o<span className="h-px flex-1 bg-line" />
          </div>
          <div className="flex flex-col gap-2">
            <Button big variant="secondary" disabled={busy} onClick={() => void unlock()} className="flex items-center justify-center gap-2">
              <BioIcon size={22} className="text-brand" /> Entrar con {biometricLabel(kind)}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void unlock(true)}>
              Usar el bloqueo del celular
            </Button>
          </div>
        </>
      )}
    </AuthLayout>
  )
}
