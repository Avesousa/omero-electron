import { useEffect, useState } from 'react'
import { biometricAvailable, biometricEnabled, biometricLabel, setBiometricEnabled, verifyBiometric, type BiometricKind } from '../../native/biometric'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'

/** Después del primer ingreso: ofrece entrar con huella / Face ID la próxima vez (una sola vez; después, desde Panel > Configuración). */
export function BiometricOffer() {
  const [kind, setKind] = useState<BiometricKind | null>(null)

  useEffect(() => {
    void (async () => {
      if ((await biometricEnabled()) !== null) return
      const r = await biometricAvailable()
      if (r.available) setKind(r.kind)
    })()
  }, [])

  if (!kind) return null
  const label = biometricLabel(kind)
  const answer = async (on: boolean) => {
    if (on && !(await verifyBiometric())) return
    await setBiometricEnabled(on)
    setKind(null)
    if (on) toast(`Listo, la próxima vez entrás con ${label}`, 'success')
  }
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/40">
      <div className="safe-bottom w-full rounded-t-3xl bg-surface p-6">
        <h2 className="text-xl font-bold">¿Entrar con {label}?</h2>
        <p className="mt-2 text-ink-2">La próxima vez que abras la app, entrás sin escribir la contraseña.</p>
        <div className="mt-6 flex flex-col gap-3">
          <Button big onClick={() => void answer(true)}>
            Sí, usar {label}
          </Button>
          <Button variant="ghost" onClick={() => void answer(false)}>
            Ahora no
          </Button>
        </div>
      </div>
    </div>
  )
}
