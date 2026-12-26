import { RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cashSessionLabel, openTooLong, sinceLabel } from '../../domain/cash/format'
import { failure } from '../../native/haptics'
import { loadCashSession, startClosing, useCashSession } from '../../state/cashSession'
import { hasPermission, useSession } from '../../state/session'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'
import { CashSummaryView } from './CashSummaryView'
import { ClosingWizard } from './ClosingWizard'
import { DailySummaryCard } from './DailySummaryCard'
import { OpenCashFlow } from './OpenCashFlow'
import { Card, Notice } from './parts'
import { useCashSummary } from './useCashSummary'
import type { CashSession } from '../../domain/cash/types'

const FALLBACK_NOTE: Record<'disabled' | 'unavailable' | 'no-permission', string> = {
  disabled: 'Este negocio no usa apertura y cierre de caja. Acá ves las ventas del día.',
  unavailable: 'La apertura y cierre de caja no está disponible por ahora. Acá ves las ventas del día.',
  'no-permission': 'No tenés permiso para abrir ni cerrar la caja. Acá ves las ventas del día.',
}

const canSeeDaily = () => hasPermission('POS_RESUMEN_VER') || hasPermission('DASHBOARD_VER')

/** Frente "Caja": abrir, ver el resumen y cerrar la caja de este celular (o solo las ventas del día). */
export function CashScreen() {
  const availability = useCashSession(s => s.availability)
  const ready = useCashSession(s => s.ready)
  const { open, pendingClosing, suggestedOpeningAmount } = useCashSession(s => s.current)
  const config = useCashSession(s => s.config)
  const offline = useCashSession(s => s.offline)
  const queuedOps = useCashSession(s => s.queuedOps)
  const busy = useCashSession(s => s.busy)
  const userId = useSession(s => s.user?.id)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    void loadCashSession()
  }, [userId])

  const refresh = () => {
    void loadCashSession()
    setRefreshKey(k => k + 1)
  }

  // El cierre (EN_CIERRE) se puede dejar y retomar: el borrador queda guardado en el celular.
  // Al confirmar, la caja deja de estar "en cierre" y pendingClosing pasa a null: el asistente se queda con la sesión
  // que abrió para poder mostrar el aviso de caja cerrada hasta que se toque Listo.
  const wizardSession = useRef<CashSession | null>(null)
  if (!wizardOpen) wizardSession.current = null
  else if (pendingClosing) wizardSession.current = pendingClosing

  if (wizardOpen && wizardSession.current) {
    return (
      <ClosingWizard
        session={wizardSession.current}
        config={config}
        onExit={() => setWizardOpen(false)}
        onDone={() => {
          setWizardOpen(false)
          setRefreshKey(k => k + 1)
        }}
      />
    )
  }

  if (availability === 'loading' && !ready) {
    return <p className="p-6 text-center text-ink-3">Cargando la caja…</p>
  }

  const header = (
    <div className="flex items-center justify-between">
      <h1 className="text-2xl font-bold">Caja</h1>
      <button type="button" aria-label="Actualizar" onClick={refresh} className="p-2 text-ink-3 active:text-ink">
        <RefreshCw size={22} />
      </button>
    </div>
  )

  // Sin control de caja (apagado, sin endpoint o sin permiso): solo las ventas del día.
  if (availability === 'disabled' || availability === 'unavailable' || availability === 'no-permission') {
    return (
      <div className="flex flex-col gap-4 p-4">
        {header}
        <Notice>{FALLBACK_NOTE[availability]}</Notice>
        {canSeeDaily() && <DailySummaryCard refreshKey={refreshKey} />}
      </div>
    )
  }

  const canOpen = hasPermission('POS_CAJA_ABRIR')
  const canClose = hasPermission('POS_CAJA_CERRAR')

  const closeCash = async () => {
    const r = await startClosing()
    if (!r.ok) {
      failure()
      toast(r.error, 'error')
      return
    }
    setWizardOpen(true)
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      {header}
      {offline && <Notice tone="warning">Sin conexión: ves lo último guardado en el celular.</Notice>}
      {queuedOps > 0 && (
        <Notice tone="warning">
          {queuedOps === 1 ? 'Hay una operación' : `Hay ${queuedOps} operaciones`} de caja esperando conexión para subir.
        </Notice>
      )}

      {pendingClosing && (
        <Card className="ring-2 ring-warn/40">
          <div className="flex flex-col gap-3">
            <div>
              <div className="text-sm font-semibold uppercase text-warn">En cierre</div>
              <div className="text-lg font-bold">Cierre pendiente de la caja de {cashSessionLabel(pendingClosing)}</div>
              <p className="text-sm text-ink-2">Terminá de contar y confirmá el cierre.</p>
            </div>
            {canClose && (
              <Button big onClick={() => setWizardOpen(true)}>
                Retomar cierre
              </Button>
            )}
          </div>
        </Card>
      )}

      {open ? (
        <OpenSession busy={busy} canClose={canClose && !pendingClosing} onClose={() => void closeCash()} />
      ) : canOpen ? (
        <OpenCashFlow
          suggested={pendingClosing ? null : suggestedOpeningAmount}
          pendingClosing={pendingClosing}
          busy={busy}
          offline={offline}
        />
      ) : !pendingClosing ? (
        <Notice>No hay una caja abierta en este celular y no tenés permiso para abrirla.</Notice>
      ) : null}

      {canSeeDaily() && <DailySummaryCard refreshKey={refreshKey} />}
    </div>
  )
}

function OpenSession({ busy, canClose, onClose }: { busy: boolean; canClose: boolean; onClose: () => void }) {
  const open = useCashSession(s => s.current.open)
  const config = useCashSession(s => s.config)
  const { summary, status, error, reload } = useCashSummary(open)
  if (!open) return null

  return (
    <>
      <Card>
        <div className="text-sm font-semibold uppercase text-brand">Abierta</div>
        <div className="text-lg font-bold">Caja de {cashSessionLabel(open)}</div>
        <div className="text-sm text-ink-3">Abierta {sinceLabel(open.openedAt)}</div>
      </Card>
      {openTooLong(open, config.openWarningHours) && (
        <Notice tone="warning">La caja está abierta hace mucho. Cerrala cuando termines el turno.</Notice>
      )}

      {summary ? (
        <CashSummaryView summary={summary} blind={!config.showExpected} />
      ) : status === 'failed' ? (
        <Notice tone="error">
          {error}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void reload()}>
            Reintentar
          </button>
        </Notice>
      ) : (
        <p className="py-4 text-center text-ink-3">Cargando el resumen…</p>
      )}

      {canClose && (
        <Button big variant="danger" className="min-h-16 w-full text-xl" disabled={busy} onClick={onClose}>
          {busy ? 'Un momento…' : 'Cerrar caja'}
        </Button>
      )}
    </>
  )
}
