import clsx from 'clsx'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '../../api/client'
import { setBiometricEnabled } from '../../native/biometric'
import { useOutboxStatus } from '../../outbox'
import { logout, useSession } from '../../state/session'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { toast } from '../../ui/Toast'
import { Sheet } from '../venta/components/Sheet'

type Scope = 'USER' | 'BUSINESS'

/**
 * Borrar la cuenta desde la app (lo piden Google Play y la App Store). El acceso se corta en el momento y los
 * datos se borran a los 30 días, salvo lo que la ley obliga a guardar (por ejemplo, las facturas).
 */
export function DeleteAccount() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" big onClick={() => setOpen(true)} className="flex items-center justify-center gap-2 text-danger">
        <Trash2 size={20} /> Borrar mi cuenta
      </Button>
      {open && <DeleteAccountSheet onClose={() => setOpen(false)} />}
    </>
  )
}

function DeleteAccountSheet({ onClose }: { onClose(): void }) {
  const canBusiness = useSession(s => !!s.user?.permissions?.includes('USUARIOS_GESTIONAR'))
  const pending = useOutboxStatus(s => s.pending)
  const [scope, setScope] = useState<Scope>('USER')
  const [password, setPassword] = useState('')
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    const r = await api<{ scope: Scope; purgeAfter: string }>('/api/account/deletion', {
      method: 'POST',
      body: { password, scope },
    })
    setBusy(false)
    if (!r.ok) {
      setError(r.error)
      return
    }
    await setBiometricEnabled(false)
    toast(scope === 'BUSINESS' ? 'Pediste borrar el negocio. Ya no se puede entrar.' : 'Pediste borrar tu cuenta. Ya no se puede entrar.', 'info')
    await logout()
  }

  return (
    <Sheet title="Borrar mi cuenta" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {canBusiness && (
          <div className="flex flex-col gap-2">
            <Choice
              on={scope === 'USER'}
              onClick={() => setScope('USER')}
              title="Solo mi usuario"
              note="Dejás de poder entrar vos. El negocio y los demás usuarios siguen igual."
            />
            <Choice
              on={scope === 'BUSINESS'}
              onClick={() => setScope('BUSINESS')}
              title="Todo el negocio"
              note="Nadie del negocio puede entrar más: ni el panel web, ni las cajas, ni los demás usuarios."
            />
          </div>
        )}
        <div className="rounded-2xl bg-danger-soft p-3 text-sm text-ink-2">
          <p>Se corta el acceso en el momento y tus datos se borran a los 30 días. Si te arrepentís antes, escribinos a soporte.</p>
          <p className="mt-2">Las facturas y lo que la ley obliga a guardar se conservan el tiempo que pide ARCA.</p>
          {pending > 0 && (
            <p className="mt-2 font-semibold text-danger">
              {pending === 1 ? 'Queda 1 movimiento' : `Quedan ${pending} movimientos`} sin subir en este celular: se pierden.
            </p>
          )}
        </div>
        <Field label="Tu contraseña" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} error={error ?? undefined} />
        {error && <p className="-mt-2 text-sm text-danger">{error}</p>}
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={sure} onChange={e => setSure(e.target.checked)} className="mt-0.5 size-5 accent-red-600" />
          <span>Entiendo que {scope === 'BUSINESS' ? 'se borra todo el negocio' : 'se borra mi usuario'} y no se puede deshacer pasados 30 días.</span>
        </label>
        <Button variant="danger" big disabled={!sure || !password || busy} onClick={() => void submit()}>
          {busy ? 'Borrando…' : scope === 'BUSINESS' ? 'Borrar el negocio' : 'Borrar mi usuario'}
        </Button>
        <Button variant="ghost" big onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </Sheet>
  )
}

function Choice({ on, onClick, title, note }: { on: boolean; onClick(): void; title: string; note: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={clsx('rounded-2xl p-3 text-left ring-1', on ? 'bg-brand-soft ring-2 ring-brand' : 'bg-surface ring-line')}
    >
      <p className="font-semibold">{title}</p>
      <p className="text-sm text-ink-3">{note}</p>
    </button>
  )
}
