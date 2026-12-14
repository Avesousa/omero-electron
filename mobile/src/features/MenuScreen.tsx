import { Fingerprint, LogOut, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { biometricAvailable, biometricEnabled, setBiometricEnabled, verifyBiometric } from '../native/biometric'
import { refreshCatalog, useCatalog } from '../state/catalog'
import { logout, useSession } from '../state/session'
import { Button } from '../ui/Button'
import { toast } from '../ui/Toast'

export function MenuScreen() {
  const user = useSession(s => s.user)
  const { products, refreshing } = useCatalog()
  const [bio, setBio] = useState<{ available: boolean; on: boolean }>({ available: false, on: false })
  useEffect(() => {
    void Promise.all([biometricAvailable(), biometricEnabled()]).then(([a, on]) => setBio({ available: a.available, on: on === true }))
  }, [])
  const toggleBio = async () => {
    if (!bio.on && !(await verifyBiometric())) return
    await setBiometricEnabled(!bio.on)
    setBio(b => ({ ...b, on: !b.on }))
  }
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <p className="font-semibold">{user?.name}</p>
        <p className="text-sm text-slate-500">{user?.email}</p>
      </div>
      <Button
        variant="secondary"
        big
        disabled={refreshing}
        onClick={async () => toast((await refreshCatalog()) ? 'Productos actualizados' : 'No se pudo actualizar', 'info')}
        className="flex items-center justify-center gap-2"
      >
        <RefreshCw size={20} /> Actualizar productos ({products.length})
      </Button>
      {bio.available && (
        <Button variant="secondary" big onClick={() => void toggleBio()} className="flex items-center justify-center gap-2">
          <Fingerprint size={20} /> {bio.on ? 'Dejar de entrar con huella' : 'Entrar con huella o Face ID'}
        </Button>
      )}
      <Button variant="ghost" big onClick={() => void logout()} className="flex items-center justify-center gap-2">
        <LogOut size={20} /> Cerrar sesión en esta caja
      </Button>
    </div>
  )
}
