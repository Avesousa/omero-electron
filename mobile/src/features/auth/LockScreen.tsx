import { Fingerprint, ScanFace } from 'lucide-react'
import { useEffect, useState } from 'react'
import { biometricAvailable, biometricLabel, verifyBiometric, type BiometricKind } from '../../native/biometric'
import { enterWithSavedDevice, switchToPasswordLogin, useSession } from '../../state/session'
import { Button } from '../../ui/Button'

/** Al abrir la app con la huella activada: se pide apenas aparece la pantalla. */
export function LockScreen() {
  const user = useSession(s => s.user)
  const [kind, setKind] = useState<BiometricKind>('fingerprint')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  const unlock = async (deviceCredential = false) => {
    setBusy(true)
    const ok = await verifyBiometric(deviceCredential)
    if (ok) await enterWithSavedDevice()
    else setFailed(true)
    setBusy(false)
  }

  useEffect(() => {
    void biometricAvailable().then(r => setKind(r.kind))
    void unlock()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const Icon = kind === 'face' ? ScanFace : Fingerprint
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 px-6 py-10 text-center">
      <Icon size={72} className="text-brand" />
      <div>
        <h1 className="text-2xl font-bold">Omero Caja</h1>
        {user && <p className="mt-1 text-slate-600">{user.name}</p>}
      </div>
      {failed && <p className="text-sm text-slate-600">No se pudo verificar. Probá de nuevo o elegí otra forma.</p>}
      <div className="flex w-full flex-col gap-3">
        <Button big disabled={busy} onClick={() => void unlock()}>
          Entrar con {biometricLabel(kind)}
        </Button>
        <Button big variant="secondary" disabled={busy} onClick={() => void unlock(true)}>
          Usar el bloqueo del celular
        </Button>
        <Button variant="ghost" onClick={switchToPasswordLogin}>
          Entrar con email y contraseña
        </Button>
      </div>
    </div>
  )
}
