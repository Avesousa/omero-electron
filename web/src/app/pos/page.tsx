'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import type { CartItem, InputMode, DeleteModalState, Product } from './types'
import { STRINGS, MOCK_PRODUCTS } from './constants'

// Components
import {
  InputDisplay,
  CartList,
  CartSummary,
  PaymentModal,
  DeleteModal,
  ExpenseModal,
  ProductsModal,
  DailySummaryModal,
  MpTransactionsModal,
  OutboxListModal,
  FreePriceModal,
  WeightEntryModal,
  ClientsCreditModal,
  OpenCashModal,
  CashStatusBadge,
  CashSummaryModal,
  CashClosingWizard,
  Notification,
  KeyboardGuide
} from './components'

// Hooks
// Keyboard hook selection:
//   - Web (default): useKeyboard from './hooks' re-exports useKeyboard.web.ts.
//     Applies an allowedKeys filter so alphabetic input is silently dropped in a
//     standard browser context where any key can reach the renderer.
//   - Electron: useKeyboard.electron.ts (same interface, no allowedKeys filter).
//     Electron's main process (omero-electron/main/keyboard.ts) already restricts
//     input via `before-input-event` at the OS level before it reaches the renderer,
//     so double-filtering here is unnecessary and would break shortcode keys.
//     To activate the Electron hook, set NEXT_PUBLIC_ELECTRON=true at build time and
//     update the re-export in hooks/index.ts to point to useKeyboard.electron.ts, or
//     detect window.electronAPI?.isElectron at runtime and swap implementations.
import { useNotifications, useCart, usePayment, usePaymentMethods, useKeyboard, useExpenses, useMercadoPagoEvents, useMercadoPagoPolling, useStockSync } from './hooks'
import type { PaymentValues } from './hooks/usePayment'
import type { PaymentLine } from './utils/payments'
import { formatStock, roundKg } from '@/lib/quantity'
import { looksLikeScaleBarcode } from '@/lib/scale'
import { isWeightLine, lineQuantityLabel, needsWeightEntry, stockInCart, toQuantityProduct } from './lib/cartLines'
import { resolveScaleScan } from './lib/scaleScan'
import {
  loadWeightPrefs, openWeightEntry, resolveWeightEntry, saveWeightPrefs, weightEntryKey,
  type WeightEntryState,
} from './lib/weightEntry'
import { useCustomers, useCustomerPicker, useCreditCollection, useCashConfig, useCashSession, useCashPanel, useClosingWizard } from './hooks'
import { ALREADY_OPEN_MESSAGE, NO_OPEN_PERMISSION_MESSAGE } from './hooks/useCashSession'
import { parseCashAmount, typeCashAmount } from './lib/cashAmount'
import { hasFallbackMethod, round2, splitPaymentsForCollection, toCollectPayments, toCreditCartItems, withDebt } from './utils/credit'
import type { Customer } from '@/shared/types/credit'
import { checkoutMethods } from '@/shared/constants/paymentMethods'
import { useProducts, useSales, useOfflineQueue, useConnectionStatus, useOutboxStatus, useBusinessFlag, useScaleConfig, useUpdateAvailable } from './hooks'
import { ConnectionStatus } from './components/ConnectionStatus'
import { UpdateBanner } from './components/UpdateBanner'
import { SubscriptionBlockedScreen } from './components/SubscriptionBlockedScreen'
import { useEntitlement } from '@/lib/useEntitlement'
import { useTenantTimeZone } from '@/lib/tenantTime'
import { useMoneyLocale } from '@/lib/useMoneyLocale'
import { useAuth } from '@/shared/contexts/auth'
import { useHasPermission } from '@/shared/hooks/useHasPermission'
import { OmeroLogo } from '../components/OmeroLogo'
import { ThemeToggle } from '../components/ThemeToggle'
import { Modal } from '@/app/components/ui/Modal'
import { formatMoney } from '@/lib/money'

export default function POSPage() {
  // State
  const [mode, setMode] = useState<InputMode>('code')
  const [currentInput, setCurrentInput] = useState('')
  const autoAddedRef = useRef(false)
  const [cashReceived, setCashReceived] = useState('')
  const [deleteModal, setDeleteModal] = useState<DeleteModalState>({
    isOpen: false,
    deleteModalInput: '',
    showClearConfirmation: false
  })
  const [currentProductCode, setCurrentProductCode] = useState('')
  const [currentProduct, setCurrentProduct] = useState<Product | null>(null)
  const [isMultiplyMode, setIsMultiplyMode] = useState(false)
  const [currentCartQuantity, setCurrentCartQuantity] = useState(0)
  const [previousCartQuantity, setPreviousCartQuantity] = useState(0)
  const [productsModal, setProductsModal] = useState({
    isOpen: false,
    searchQuery: ''
  })
  const [showDailySummary, setShowDailySummary] = useState(false)
  const [showMpTransactions, setShowMpTransactions] = useState(false)
  const [showOutboxList, setShowOutboxList] = useState(false)
  const mpListRef = useRef<HTMLDivElement>(null)
  const [showFreePrice, setShowFreePrice] = useState(false)
  // «Iniciar caja» (tecla I): monto que está escribiendo el cajero
  const [openCash, setOpenCash] = useState({ isOpen: false, input: '' })
  // «Clientes con crédito» (tecla C) y alta rápida de cliente en el cobro a crédito
  const [clientsModal, setClientsModal] = useState({ isOpen: false, selecting: false })
  const [quickBusy, setQuickBusy] = useState(false)
  // Panel de peso: abierto mientras el cajero carga los kg (o las unidades) de un producto con peso.
  const [weightEntry, setWeightEntry] = useState<WeightEntryState | null>(null)
  const [cacheRefreshing, setCacheRefreshing] = useState(false)
  const [cacheRefreshed, setCacheRefreshed] = useState(false)

  // Custom hooks
  const { notification, showNotification } = useNotifications()
  // useMercadoPagoEvents corre antes que useProducts: el evento `stock` llega a `requestSync` por ref.
  const requestStockSyncRef = useRef<() => void>(() => {})
  const {
    isConnected: mpConnected,
    sseConnected,
    mpConnected: isMpApiConnected,
    lastPayment,
    lastPaymentTime,
    clearLastPayment
  } = useMercadoPagoEvents({ showNotification, onStock: () => requestStockSyncRef.current() })
  const { triggerPollingIfNeeded } = useMercadoPagoPolling({
    sseConnected,
    mpConnected: isMpApiConnected,
    lastPaymentTime,
  })
  const {
    cart, addToCart, addWeightToCart, updateCartItemQuantity, updateCartItemWeight, removeFromCart, clearCart, total, getCheckout,
  } = useCart(showNotification)
  const checkoutItems = useRef<CartItem[]>([])
  const { 
    paymentState, 
    openPaymentModal, 
    closePaymentModal, 
    selectPaymentMethod, 
    updatePaymentInput, 
    updateCollectInput,
    confirmCollectAmount,
    setCreditCustomer,
    processPayment, 
    confirmChange,
    resetPayment 
  } = usePayment(showNotification)
  // Medios activos del cobro: en desktop sin conexión salen de la caché SQLite (catalog/cache-policy)
  const canCredit = useHasPermission('POS_CREDITO_USAR')
  const { methods: paymentMethods, refresh: refreshPaymentMethods } = usePaymentMethods(canCredit)
  // Clientes (crédito/fiado): en desktop sin conexión la lista sale de la caché SQLite (catalog/cache-policy)
  const { customers, loading: customersLoading, error: customersError, refresh: refreshCustomers, quickCreate } = useCustomers(canCredit)
  const debtors = useMemo(() => withDebt(customers), [customers])
  const clientsPicker = useCustomerPicker(debtors)
  const paymentPicker = useCustomerPicker(customers)
  // El crédito solo se ofrece con permiso y si hay una venta nueva que fiar (no se fía una cobranza).
  const visiblePaymentMethods = useMemo(
    () => checkoutMethods(paymentMethods, { canCredit, hasSale: paymentState.saleTotal > 0 }),
    [paymentMethods, canCredit, paymentState.saleTotal],
  )
  const {
    products,
    loading: productsLoading,
    getProductByCode,
    findProductByCode,
    findProductByScalePlu,
    refreshProducts,
    syncStock,
    searchProductByCodePrefix,
    fetchProducts
  } = useProducts()
  const { requestSync: requestStockSync } = useStockSync({ sseConnected, syncStock })
  requestStockSyncRef.current = requestStockSync
  const connection = useConnectionStatus()
  const updateAvailable = useUpdateAvailable()
  // Cola vieja de localStorage: se migra una vez (desktop → outbox SQLite; web → se sube y se borra).
  const { legacyPending } = useOfflineQueue(connection.runtime)
  // Outbox SQLite (solo desktop): ventas/gastos guardados en esta caja y su estado de subida.
  const outbox = useOutboxStatus(connection.runtime)
  const pendingCount = outbox.counts.pending + legacyPending
  const reviewCount = outbox.counts.review + outbox.counts.failed
  const syncBlock = outbox.backend === 'unauthorized' || outbox.backend === 'unsupported' ? outbox.backend : null
  // `mp_offline` (config del negocio): permite cobrar con MercadoPago sin conexión. Sin ella, el botón se bloquea offline.
  const mpOffline = useBusinessFlag('mp_offline', { enabled: connection.runtime === 'desktop', refreshKey: connection.online })
  const mpBlocked = connection.runtime === 'desktop' && !connection.online && !mpOffline
  // Balanza (config del negocio): si está activada, un código de 13 dígitos puede ser una etiqueta con peso o importe.
  const scaleConfig = useScaleConfig({ refreshKey: connection.online })
  // Región del negocio (zona horaria de la configuración): define cómo se ven los importes ($ 1.234,50).
  useTenantTimeZone()
  useMoneyLocale()
  // Control de caja (config del negocio): apagado, el POS funciona como siempre.
  const { config: cashConfig, reload: reloadCashConfig } = useCashConfig({ refreshKey: connection.online })
  const cash = useCashSession({
    enabled: cashConfig.enabled,
    showNotification,
    // Al volver la conexión o terminar de subir la cola cambia lo que se sabe de la caja
    refreshKey: `${connection.online}:${outbox.counts.pending === 0}`,
    onControlDisabled: reloadCashConfig,
  })
  // Asistente de cierre y resumen de la caja (TAB con el control activo)
  const closingWizard = useClosingWizard({ cash, config: cashConfig, methods: paymentMethods, showNotification })
  const cashPanel = useCashPanel({ cash, showNotification, openClosing: closingWizard.open })
  const { collection: creditCollection, loading: creditLoading, load: loadCreditCollection, clear: clearCreditCollection, submit: submitCreditCollection } = useCreditCollection(cash.link)
  const creditLines = useMemo(() => toCreditCartItems(creditCollection?.lines ?? []), [creditCollection])
  const creditDebt = creditCollection?.debt ?? 0
  const { createSale, isProcessing } = useSales(cash.link)
  // Suscripción del negocio: sin acceso (o 403 SUBSCRIPTION_INACTIVE) el POS se bloquea, sin tocar sesión ni caja.
  const { logout } = useAuth()
  const subscription = useEntitlement({ authenticated: true })
  const {
    expenseState,
    openExpenseModal,
    closeExpenseModal,
    updateAmount,
    createExpense
  } = useExpenses(showNotification, cash.link)

  /** Stock de un producto que todavía no está en el carrito, en su unidad base (kg si lleva peso). */
  const availableStock = (product: Product, exceptLineId?: string) =>
    roundKg(product.stock - stockInCart(cart, product.code, exceptLineId))

  /** Lo que descuentan `units` unidades: en un producto por unidad y peso, sus kilos. */
  const stockNeededForUnits = (product: Product, units: number) =>
    needsWeightEntry(product) ? roundKg(units * (product.unitWeightKg || 0)) : units

  const stockLabel = (product: Product, quantity: number) =>
    formatStock(toQuantityProduct(product), Math.max(0, quantity))

  /**
   * Agrega un producto ya encontrado. Si se vende por peso no entra directo: se abre el panel para cargar los kg
   * (o las unidades); sin eso no hay línea.
   */
  const addProductToCart = (product: Product) => {
    cash.ensureOpen() // sin caja abierta se inicia sola, sin frenar la venta
    if (needsWeightEntry(product)) {
      setWeightEntry(openWeightEntry(product, loadWeightPrefs(product)))
      return
    }
    addToCart(product, 1)
  }

  /** Etiqueta de balanza: devuelve true si el código era una etiqueta (se haya podido cobrar o no). */
  const tryScaleBarcode = (code: string): boolean => {
    if (!scaleConfig.enabled || !looksLikeScaleBarcode(code)) return false
    const scan = resolveScaleScan(code, scaleConfig, findProductByScalePlu, cart)
    if (scan.kind === 'not-scale') return false
    if (scan.kind === 'error') showNotification(scan.message, 'error')
    else {
      cash.ensureOpen()
      addWeightToCart(scan.product, scan.weightKg, scan.labelTotal)
    }
    return true
  }

  const confirmWeightEntry = (state: WeightEntryState) => {
    const product = findProductByCode(state.product.code) ?? state.product
    const result = resolveWeightEntry(state, availableStock(product, state.editLineId))
    if (result.kind === 'empty') {
      showNotification(state.tab === 'KG' ? 'Ingresá el peso para agregar el producto' : 'Ingresá la cantidad de unidades', 'error')
      return
    }
    if (result.kind === 'warn-large') {
      setWeightEntry({ ...state, largeWeightWarning: true })
      return
    }
    if (result.kind === 'no-stock') {
      showNotification(`Stock insuficiente. Disponible: ${stockLabel(product, result.available)}`, 'error')
      return
    }
    saveWeightPrefs(state)
    if (state.editLineId) updateCartItemWeight(state.editLineId, result.quantity)
    else if (result.unit === 'KG') addWeightToCart(state.product, result.quantity)
    else addToCart(state.product, result.quantity)
    setWeightEntry(null)
  }

  const handleWeightKey = (state: WeightEntryState, key: string) => {
    const next = weightEntryKey(state, key)
    if (next === 'cancel') setWeightEntry(null)
    else if (next === 'confirm') confirmWeightEntry(state)
    else setWeightEntry(next)
  }

  // Product handling
  const handleAddProduct = async (code?: string) => {
    if (autoAddedRef.current) {
      autoAddedRef.current = false
      return
    }
    const codeToSearch = code || currentInput
    if (codeToSearch) cash.ensureOpen() // se tipeó o escaneó un código: sin caja abierta, se inicia sola
    if (codeToSearch === '000') {
      setShowFreePrice(true)
      setCurrentInput('')
      return
    }
    if (!codeToSearch) return

    console.log('🔍 [CÓDIGO DE BARRA] Iniciando búsqueda de producto...')
    console.log('📝 [CÓDIGO DE BARRA] Código ingresado:', codeToSearch)
    console.log('📊 [CÓDIGO DE BARRA] Estado actual:', {
      mode,
      currentInput,
      cartLength: cart.length,
      timestamp: new Date().toISOString()
    })

    try {
      // Buscar producto por código, barcode o ID en memoria local
      console.log('🔎 [BÚSQUEDA] Buscando en productos locales...')
      console.log('📦 [BÚSQUEDA] Total de productos en memoria:', products.length)
      console.log('🔍 [BÚSQUEDA] Buscando por código/barcode/ID:', codeToSearch)
      
      const product = findProductByCode(codeToSearch)
      
      if (!product) {
        // Antes de ir a la API: ¿es una etiqueta de la balanza (PLU + peso o importe)?
        if (tryScaleBarcode(codeToSearch)) {
          setCurrentInput('')
          return
        }
        console.log('❌ [BÚSQUEDA] Producto NO encontrado con:', codeToSearch)
        // Intentar buscar en la API como fallback
        console.log('🌐 [BÚSQUEDA] Intentando búsqueda en API...')
        const apiProduct = await getProductByCode(codeToSearch)
        if (apiProduct) {
          console.log('✅ [BÚSQUEDA] Producto encontrado en API:', apiProduct.name)
          if (apiProduct.stock <= 0) {
            showNotification('Producto sin stock', 'error')
            setCurrentInput('')
            return
          }
          addProductToCart(apiProduct)
          setCurrentInput('')
          return
        }
        // Último recurso: recargar lista completa y reintentar
        console.log('🔄 [BÚSQUEDA] Recargando lista completa...')
        const fresh = await refreshProducts()
        const freshProduct = fresh.find(p =>
          p.code === codeToSearch ||
          p.barcode?.toString() === codeToSearch ||
          p.id?.toString() === codeToSearch
        )
        if (freshProduct && freshProduct.stock > 0) {
          addProductToCart(freshProduct)
        } else if (freshProduct) {
          showNotification('Producto sin stock', 'error')
        } else {
          showNotification('Producto no encontrado', 'error')
        }
        setCurrentInput('')
        return
      }

      console.log('✅ [CÓDIGO DE BARRA] Producto encontrado:', {
        id: product.id,
        name: product.name,
        code: product.code,
        price: product.price,
        stock: product.stock,
        barcode: product.barcode
      })

      if (product.stock <= 0) {
        console.log('⚠️ [BÚSQUEDA] Sin stock en cache, verificando online...')
        const fresh = await refreshProducts()
        const freshProduct = fresh.find(p =>
          p.code === codeToSearch ||
          p.barcode?.toString() === codeToSearch ||
          p.id?.toString() === codeToSearch
        )
        if (freshProduct && freshProduct.stock > 0) {
          addProductToCart(freshProduct)
          setCurrentInput('')
          return
        }
        showNotification('Producto sin stock', 'error')
        setCurrentInput('')
        return
      }

      console.log('🛒 [BÚSQUEDA] Agregando producto al carrito...')
      console.log('📊 [BÚSQUEDA] Estado del carrito antes:', {
        itemsCount: cart.length,
        total: total
      })

      // Agregar directamente con cantidad 1 (o abrir el panel de peso si el producto lleva peso)
      addProductToCart(product)
      
      console.log('✅ [CÓDIGO DE BARRA] Producto agregado exitosamente')
      console.log('📊 [CÓDIGO DE BARRA] Estado del carrito después:', {
        itemsCount: cart.length + 1,
        newTotal: total + product.price
      })
      
      setCurrentInput('')
      console.log('🧹 [CÓDIGO DE BARRA] Input limpiado')
    } catch (error) {
      console.error('❌ [CÓDIGO DE BARRA] Error al agregar producto:', error)
      console.error('📋 [CÓDIGO DE BARRA] Stack trace:', error instanceof Error ? error.stack : 'N/A')
      showNotification('Error al agregar producto', 'error')
      setCurrentInput('')
    }
  }

  // Efecto para búsqueda automática cuando se ingresan 4+ dígitos (códigos de barra)
  useEffect(() => {
    if (currentInput === '000') {
      setShowFreePrice(true)
      setCurrentInput('')
      return
    }
    if (mode === 'code' && currentInput.length >= 4) {
      // Auto-búsqueda solo para códigos de barra (4+ dígitos)
      // Códigos cortos (< 4 dígitos) requieren + o Enter para validar
      const matches = products.filter(p =>
        p.barcode?.toString() === currentInput || p.id?.toString() === currentInput
      )
      if (matches.length === 1) {
        const product = matches[0]
        if (product.stock > 0) {
          console.log('🛒 [BÚSQUEDA AUTO] Agregando automáticamente al carrito...')
          autoAddedRef.current = true
          addProductToCart(product)
          setCurrentInput('')
        } else {
          // Verificar online antes de mostrar error
          const inputSnapshot = currentInput
          setCurrentInput('')
          refreshProducts().then(fresh => {
            const freshProduct = fresh.find(p =>
              p.barcode?.toString() === inputSnapshot ||
              p.id?.toString() === inputSnapshot
            )
            if (freshProduct && freshProduct.stock > 0) {
              addProductToCart(freshProduct)
            } else {
              showNotification('Producto sin stock', 'error')
            }
          })
        }
      } else if (matches.length === 0 && tryScaleBarcode(currentInput)) {
        // Etiqueta de balanza: ningún producto tiene ese código de barras, pero trae el PLU y el peso o el importe.
        autoAddedRef.current = true
        setCurrentInput('')
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentInput, mode, products, scaleConfig])

  const handleConfirmFreePrice = (price: number) => {
    const freeProduct = {
      id: '0',
      code: `000-${Date.now()}`,
      name: 'Precio libre',
      price,
      sellingPrice: price,
      costPrice: price,
      stock: 9999,
      barcode: null,
      categoryId: 'sistema',
      category: null,
      saleFormat: 'UNIT' as const,
      unitsPerBox: null,
      profitMargin: 0,
      rounding: 0,
      pricingMode: 'MANUAL',
      pendingProcessing: false,
    }
    cash.ensureOpen()
    addToCart(freeProduct as any, 1)
    setShowFreePrice(false)
    setCurrentInput('')
  }

  const handleConfirmQuantity = async () => {
    const quantity = parseInt(currentInput) || 1
    
    if (!currentProduct) {
      showNotification('Producto no encontrado', 'error')
      setMode('code')
      setCurrentInput('')
      setIsMultiplyMode(false)
      setCurrentCartQuantity(0)
      setPreviousCartQuantity(0)
      return
    }

    try {
      if (isMultiplyMode) {
        // Modo multiplicar (*)
        let newQuantity: number
        
        if (currentCartQuantity === 1) {
          // Caso 1: Producto recién agregado (tiene 1 unidad) - REEMPLAZAR cantidad
          newQuantity = quantity
        } else {
          // Caso 2: Producto que ya tenía cantidad previa - SUMAR a la cantidad previa (antes del último agregado)
          // La cantidad previa es currentCartQuantity - 1 (porque se agregó 1 unidad por defecto)
          newQuantity = previousCartQuantity + quantity
        }
        
        // La línea por unidad se reemplaza: lo disponible es el stock menos las pesadas del mismo producto.
        const unitLineId = cart.find(item => item.code === currentProduct.code && !isWeightLine(item))?.id
        const available = availableStock(currentProduct, unitLineId)
        if (available < stockNeededForUnits(currentProduct, newQuantity)) {
          showNotification(`Stock insuficiente. Disponible: ${stockLabel(currentProduct, available)}`, 'error')
          return
        }
        updateCartItemQuantity(currentProduct.code, newQuantity)
      } else {
        // Modo normal (agregar producto)
        const available = availableStock(currentProduct)
        if (available < stockNeededForUnits(currentProduct, quantity)) {
          showNotification(`Stock insuficiente. Disponible: ${stockLabel(currentProduct, available)}`, 'error')
          return
        }
        addToCart(currentProduct, quantity)
      }

      setMode('code')
      setCurrentInput('')
      setCurrentProductCode('')
      setCurrentProduct(null)
      setIsMultiplyMode(false)
      setCurrentCartQuantity(0)
      setPreviousCartQuantity(0)
      localStorage.removeItem('currentProductCode')
    } catch (error) {
      showNotification('Error al agregar producto', 'error')
    }
  }

  const handleFinalizeSale = () => {
    if (cart.length === 0 && !creditCollection) {
      showNotification(STRINGS.NOTIF_NO_PRODUCTS, 'error')
      return
    }

    void refreshPaymentMethods() // por si se cambiaron en Configuración (sigue vigente la última lista conocida)
    paymentPicker.reset()
    if (canCredit) void refreshCustomers()
    const checkout = getCheckout()
    checkoutItems.current = checkout.items
    openPaymentModal(checkout.total, creditCollection ? { creditDebt: creditCollection.debt, creditCustomer: creditCollection.customer } : {})
  }

  // Clientes con crédito: abrir, elegir (carga sus líneas pendientes al proceso de venta) y cerrar
  const handleOpenClientsModal = () => {
    if (!canCredit) {
      showNotification('No tenés permiso para usar el crédito en la caja.', 'error')
      return
    }
    clientsPicker.reset()
    void refreshCustomers()
    setClientsModal({ isOpen: true, selecting: false })
  }

  const handleCloseClientsModal = () => {
    clientsPicker.reset()
    setClientsModal({ isOpen: false, selecting: false })
  }

  const handlePickDebtor = async (customer: Customer) => {
    setClientsModal(prev => ({ ...prev, selecting: true }))
    const err = await loadCreditCollection(customer)
    if (err) {
      showNotification(err, 'error')
      setClientsModal(prev => ({ ...prev, selecting: false }))
      return
    }
    showNotification(`Deuda de ${customer.name} cargada`, 'success')
    handleCloseClientsModal()
  }

  // Alta rápida desde el cobro a crédito: solo nombre (opcional), el backend asigna el código.
  // Sin conexión NO hay alta (el código lo asigna el backend): `quickCreate` devuelve el error en español.
  const handleQuickCreateCustomer = async (name: string) => {
    if (quickBusy) return
    setQuickBusy(true)
    const r = await quickCreate(name)
    setQuickBusy(false)
    if (r.customer) {
      paymentPicker.reset()
      setCreditCustomer(r.customer)
      showNotification(`Cliente ${r.customer.name} creado (#${r.customer.code})`, 'success')
    } else {
      showNotification(r.error ?? 'No se pudo crear el cliente.', 'error')
    }
  }

  const handleCompleteSale = async (
    payments: PaymentLine[],
    change: number,
    collectAmount = 0,
    creditCustomer: Customer | null = null
  ): Promise<boolean> => {
    try {
      const items = checkoutItems.current
      // Cobro de deuda + venta nueva en un mismo pago: son DOS registros. Los pagos ingresados van primero al
      // cobro del crédito (en orden) y el resto a la venta.
      const hasCollection = !!creditCollection && collectAmount > 0
      const { collect, sale } = hasCollection
        ? splitPaymentsForCollection(payments, collectAmount)
        : { collect: [], sale: payments }

      if (hasCollection && creditCollection) {
        if (hasFallbackMethod(collect)) {
          showNotification('No se pudieron cargar los medios de pago: reintentá en unos segundos para cobrar la deuda.', 'error')
          return false
        }
        const r = await submitCreditCollection(toCollectPayments(collect))
        if (!r.success) {
          showNotification(r.error, 'error')
          return false
        }
        const left = r.data.debtAfter
        const base = left === null || left === undefined
          ? 'Cobro registrado.'
          : left > 0 ? `Cobro registrado. Deuda restante: ${formatMoney(left)}` : 'Cobro registrado. El cliente quedó sin deuda.'
        showNotification(r.data.queued && !connection.online ? `${base} Se sincronizará al volver la conexión.` : base, r.data.queued && !connection.online ? 'offline_saved' : 'success')
        clearCreditCollection()
        void outbox.refresh()
        void refreshCustomers()
        if (items.length === 0) return true
      }

      const result = await createSale(items, sale, change, creditCustomer?.id)

      if (result.success) {
        if (creditCustomer) void refreshCustomers()
        if (result.queued && !connection.online) {
          // Desktop sin conexión: la venta ya está guardada en el outbox local y se sube sola al volver la red.
          showNotification('Venta guardada sin conexión. Se sincronizará automáticamente.', 'offline_saved')
        } else {
          showNotification('Venta procesada exitosamente', 'success')
        }
        // Recargar productos después de la venta (el stock mostrado descuenta lo pendiente de sincronizar)
        void outbox.refresh()
        await fetchProducts()
        return true
      } else {
        showNotification(result.error || 'Error al procesar la venta', 'error')
        return false
      }
    } catch (error) {
      showNotification('Error al procesar la venta', 'error')
      return false
    }
  }

  // Delete modal handlers
  const handleDeleteProduct = (index: number) => {
    const actualIndex = cart.length - 1 - index
    removeFromCart(actualIndex)

    if (cart.length <= 1) {
      setDeleteModal(prev => ({ ...prev, isOpen: false }))
    }
  }

  const handleOpenDeleteModal = () => {
    if (cart.length > 0) {
      setDeleteModal(prev => ({
        ...prev,
        isOpen: true,
        deleteModalInput: '',
        showClearConfirmation: false
      }))
    } else {
      showNotification('No hay productos para eliminar', 'info')
    }
  }

  const handleCloseDeleteModal = () => {
    setDeleteModal(prev => ({ 
      ...prev, 
      isOpen: false,
      deleteModalInput: '',
      showClearConfirmation: false
    }))
  }

  // Products modal handlers
  const handleOpenProductsModal = () => {
    setProductsModal({
      isOpen: true,
      searchQuery: ''
    })
  }

  const handleCloseProductsModal = () => {
    setProductsModal({
      isOpen: false,
      searchQuery: ''
    })
  }

  // Elegir un producto desde el modal de productos: se agrega al carrito y se cierra el modal
  const handleSelectProductFromModal = (product: Product) => {
    if (product.stock <= 0) {
      showNotification('Producto sin stock', 'error')
      return
    }
    addProductToCart(product)
    handleCloseProductsModal()
  }

  // Iniciar caja (tecla I)
  const handleOpenCashModal = () => {
    if (!cash.active) {
      showNotification(NO_OPEN_PERMISSION_MESSAGE, 'error')
      return
    }
    if (cash.open || cash.opening) {
      showNotification(ALREADY_OPEN_MESSAGE, 'info')
      return
    }
    void cash.refresh() // por si cambió el fondo propuesto
    setOpenCash({ isOpen: true, input: '' })
  }

  const handleCloseCashModal = () => setOpenCash({ isOpen: false, input: '' })

  const handleConfirmOpenCash = () => {
    const amount = parseCashAmount(openCash.input)
    if (amount === null) {
      showNotification('Revisá el fondo inicial: el monto no es válido.', 'error')
      setOpenCash({ isOpen: true, input: '' })
      return
    }
    handleCloseCashModal()
    void cash.openManual(amount)
  }

  // Cerrar sesión con un cierre pendiente: se pregunta antes (el borrador no se pierde).
  const handleLogout = () => {
    if (cash.pendingClosing && !window.confirm('Tenés un cierre de caja pendiente. No se pierde: lo retomás cuando vuelvas a iniciar sesión. ¿Cerrar sesión igual?')) {
      return
    }
    logout()
  }

  // Payment handlers
  const handlePaymentComplete = async (
    saleCompleted: boolean, 
    paymentValues?: PaymentValues
  ) => {
    if (saleCompleted) {
      // Usar los valores pasados directamente si están disponibles, 
      // de lo contrario usar los valores del estado (para casos legacy o confirmChange)
      const payments = paymentValues?.payments ?? paymentState.payments
      const change = paymentValues?.change ?? paymentState.change
      
      // Guardar la venta en la base de datos
      const collectAmount = paymentValues?.collectAmount ?? paymentState.collectAmount
      const creditCustomer = paymentValues ? paymentValues.creditCustomer : paymentState.creditCustomer
      const result = await handleCompleteSale(payments, change, collectAmount, creditCustomer)

      // Solo limpiar y cerrar si la venta se guardó exitosamente
      if (result) {
        if (cart.length > 0) clearCart()
        setMode('code')
        setCurrentInput('')
        setCashReceived('')
        closePaymentModal()
        resetPayment()
      }
    }
  }

  // Inicia el polling de MP en el momento que el cajero confirma el pago con MP,
  // antes de que la venta se guarde — el backend se encarga de encontrar la transferencia.
  const handleConfirmPayment = () => {
    if (paymentState.paymentMethod?.kind === 'MERCADOPAGO') {
      triggerPollingIfNeeded(parseFloat(paymentState.paymentInput) || 1)
    }
    processPayment(handlePaymentComplete)
  }

  // Keyboard handling
  const handleKeyPress = (key: string) => {
    // Panel de peso abierto: todas las teclas son suyas (no se puede seguir sin cargar peso o cantidad, o cancelar).
    if (weightEntry) {
      handleWeightKey(weightEntry, key)
      return
    }
    if (openCash.isOpen && cash.enabled) {
      if (key === 'Escape') handleCloseCashModal()
      else if (key === 'Enter') handleConfirmOpenCash()
      else setOpenCash(prev => ({ ...prev, input: typeCashAmount(prev.input, key) }))
      return
    }
    if (closingWizard.isOpen) {
      closingWizard.pressKey(key)
      return
    }
    if (showOutboxList) {
      if (key === 'Escape' || key === 'Tab') setShowOutboxList(false)
      return
    }
    if (showMpTransactions) {
      if (key === 'Escape' || key === 'Tab') setShowMpTransactions(false)
      else if (key === 'ArrowUp' || key === '8') mpListRef.current?.scrollBy({ top: -120 })
      else if (key === 'ArrowDown' || key === '2') mpListRef.current?.scrollBy({ top: 120 })
      return
    }
    // TAB: con el control de caja, el resumen es el de la caja actual; sin él, el del día (como siempre).
    if (key === 'Tab') {
      if (cash.active) cashPanel.toggle()
      else setShowDailySummary(prev => !prev)
      return
    }
    if (cashPanel.isOpen) {
      cashPanel.pressKey(key)
      return
    }
    if (showDailySummary && !cash.active) {
      if (key === 'Escape') setShowDailySummary(false)
      return
    }
    if (showFreePrice) {
      if (key === 'Escape') {
        setShowFreePrice(false)
        setCurrentInput('')
        return
      }
      if (key === 'Enter') {
        const price = parseFloat(currentInput)
        if (price > 0) {
          handleConfirmFreePrice(price)
        }
        return
      }
      if (/^\d$/.test(key)) {
        setCurrentInput(prev => prev + key)
        return
      }
      if (key === 'Backspace') {
        setCurrentInput(prev => prev.slice(0, -1))
        return
      }
      return
    }
    console.log('🔑 Key pressed:', key)
    console.log('📊 Payment state:', {
      showPaymentModal: paymentState.showPaymentModal,
      showingChange: paymentState.showingChange,
      paymentMethod: paymentState.paymentMethod,
      isProcessingPayment: paymentState.isProcessingPayment
    })
    
    // Handle products modal
    if (productsModal.isOpen) {
      if (key === 'Escape') {
        handleCloseProductsModal()
        return
      } else if (/^\d$/.test(key)) {
        setProductsModal(prev => ({
          ...prev,
          searchQuery: prev.searchQuery + key
        }))
        return
      } else if (key === 'Backspace') {
        setProductsModal(prev => ({
          ...prev,
          searchQuery: prev.searchQuery.slice(0, -1)
        }))
        return
      }
      return
    }

    // Handle clients (credit) modal
    if (clientsModal.isOpen) {
      if (key === 'Escape') {
        handleCloseClientsModal()
      } else if (clientsModal.selecting) {
        // cargando las líneas del cliente elegido: se ignoran las teclas
      } else {
        const picked = clientsPicker.pressKey(key)
        if (picked) void handlePickDebtor(picked)
      }
      return
    }

    // Handle expense modal
    if (expenseState.showExpenseModal) {
      if (key === 'Enter') {
        createExpense(() => { void outbox.refresh() })
        return
      } else if (key === 'Escape') {
        closeExpenseModal()
        return
      } else if (/^\d$/.test(key) || key === '.') {
        updateAmount(expenseState.amount + key)
        return
      } else if (key === 'Backspace') {
        updateAmount(expenseState.amount.slice(0, -1))
        return
      }
      return
    }

    // Handle delete modal
    if (deleteModal.isOpen) {
      if (deleteModal.showClearConfirmation) {
        if (key === 'Enter') {
          clearCart()
          handleCloseDeleteModal()
        } else if (key === 'Escape') {
          setDeleteModal(prev => ({ ...prev, showClearConfirmation: false }))
        }
        return
      }

      if (key === '-') {
        if (deleteModal.deleteModalInput.trim()) {
          const displayIndex = parseInt(deleteModal.deleteModalInput.trim())
          if (displayIndex >= 1 && displayIndex <= cart.length) {
            handleDeleteProduct(displayIndex - 1)
            setDeleteModal(prev => ({ ...prev, deleteModalInput: '' }))
          } else {
            showNotification(STRINGS.NOTIF_INVALID_INDEX, 'error')
            setDeleteModal(prev => ({ ...prev, deleteModalInput: '' }))
          }
        } else {
          setDeleteModal(prev => ({ ...prev, showClearConfirmation: true }))
        }
        return
      } else if (key === 'Escape') {
        handleCloseDeleteModal()
        return
      } else if (/^\d$/.test(key)) {
        setDeleteModal(prev => ({ 
          ...prev, 
          deleteModalInput: prev.deleteModalInput + key 
        }))
        return
      } else if (key === 'Backspace') {
        setDeleteModal(prev => ({ 
          ...prev, 
          deleteModalInput: prev.deleteModalInput.slice(0, -1) 
        }))
        return
      }
      return
    }

    // Handle change confirmation screen (debe ir primero antes de otras condiciones del modal)
    if (paymentState.showPaymentModal && paymentState.showingChange) {
      console.log('🎯 In change confirmation screen!')
      if (key === 'Enter') {
        console.log('✅ Enter pressed in change screen, calling confirmChange')
        confirmChange(handlePaymentComplete)
        return
      }
      return
    }

    // Paso previo del cobro de deuda: cuánto se cobra (Enter sin escribir = toda la deuda)
    if (paymentState.showPaymentModal && paymentState.collectStep) {
      if (key === 'Enter') confirmCollectAmount()
      else if (key === 'Escape') closePaymentModal()
      else if (/^\d$/.test(key) || key === '.') updateCollectInput(paymentState.collectInput + key)
      else if (key === 'Backspace') updateCollectInput(paymentState.collectInput.slice(0, -1))
      return
    }

    // Medio Crédito sin cliente elegido: selector por código (dígitos filtran, Enter elige, + alta rápida)
    if (paymentState.showPaymentModal && paymentState.paymentMethod?.kind === 'CREDIT' && !paymentState.creditCustomer && !paymentState.isProcessingPayment) {
      if (key === 'Escape') {
        paymentPicker.reset()
        selectPaymentMethod(null)
      } else if (key === '+') {
        void handleQuickCreateCustomer('')
      } else {
        const picked = paymentPicker.pressKey(key)
        if (picked) {
          paymentPicker.reset()
          setCreditCustomer(picked)
        }
      }
      return
    }

    // Handle payment modal
    if (paymentState.showPaymentModal && !paymentState.paymentMethod) {
      // Teclas 1-6: eligen el medio de pago que las tiene asignadas (Configuración → Medios de pago)
      const byKey = /^[1-6]$/.test(key) ? visiblePaymentMethods.find(m => m.shortcutKey === Number(key)) : undefined
      if (byKey) {
        if (mpBlocked && byKey.kind === 'MERCADOPAGO') {
          showNotification('MercadoPago no está habilitado sin conexión. Elegí otro medio de pago.', 'error')
          return
        }
        selectPaymentMethod(byKey)
        return
      } else if (key === 'Escape') {
        closePaymentModal()
        return
      }
      return
    }

    if (paymentState.showPaymentModal && paymentState.paymentMethod && !paymentState.isProcessingPayment && !paymentState.showingChange) {
      if (key === 'Enter') {
        handleConfirmPayment()
        return
      } else if (key === 'Escape') {
        selectPaymentMethod(null)
        return
      } else if (/^\d$/.test(key) || key === '.') {
        updatePaymentInput(paymentState.paymentInput + key)
        return
      } else if (key === 'Backspace') {
        updatePaymentInput(paymentState.paymentInput.slice(0, -1))
        return
      }
      return
    }

    // Handle main input
    if (key === '+') {
      if (mode === 'code') {
        handleAddProduct()
      } else if (mode === 'quantity') {
        handleConfirmQuantity()
      }
    } else if (key === 'Enter') {
      if (currentInput.trim()) {
        if (mode === 'code') {
          // Códigos cortos (< 4 dígitos) requieren + para agregar; Enter no actúa
          if (currentInput.length >= 4) {
            handleAddProduct()
          }
        } else if (mode === 'quantity') {
          handleConfirmQuantity()
        }
      } else {
        // Si no hay datos, abrir modal de pago
        handleFinalizeSale()
      }
    } else if (key === 'Escape') {
      if (mode === 'quantity') {
        setMode('code')
        setCurrentInput('')
        setCurrentProductCode('')
        setCurrentProduct(null)
        setIsMultiplyMode(false)
        setCurrentCartQuantity(0)
        setPreviousCartQuantity(0)
        localStorage.removeItem('currentProductCode')
        showNotification(STRINGS.NOTIF_BACK_TO_CODE, 'info')
      } else if (creditCollection && !currentInput) {
        clearCreditCollection()
        showNotification('Se quitó la deuda del proceso de venta', 'info')
      }
    } else if (key === '-') {
      handleOpenDeleteModal()
    } else if (key === 't' || key === 'T') {
      setShowMpTransactions(true)
    } else if (key === 'c' || key === 'C') {
      handleOpenClientsModal()
    } else if (key === 'i' || key === 'I') {
      // Iniciar caja: solo con el control activo, sin modal abierto y con el campo vacío
      if (cash.enabled && mode === 'code' && !currentInput && !paymentState.showPaymentModal) handleOpenCashModal()
    } else if (key === '/') {
      handleOpenProductsModal()
    } else if (key === '*') {
      // Multiplicar/agregar cantidad del último producto agregado
      if (cart.length > 0) {
        const lastProductCode = cart[cart.length - 1].code
        const lastProduct = findProductByCode(lastProductCode)
        const lastCartItem = cart[cart.length - 1]

        if (lastProduct && isWeightLine(lastCartItem)) {
          // Una pesada no se multiplica: * reabre el panel para corregir el peso.
          setWeightEntry(openWeightEntry(lastProduct, loadWeightPrefs(lastProduct), {
            lineId: lastCartItem.id,
            weightKg: lastCartItem.quantity,
          }))
        } else if (lastProduct) {
          setCurrentProductCode(lastProductCode)
          setCurrentProduct(lastProduct)
          setCurrentCartQuantity(lastCartItem.quantity)
          
          // Calcular cantidad previa (restar 1 porque se agregó 1 unidad por defecto)
          // Si la cantidad actual es 1, la cantidad previa es 0 (producto recién agregado)
          const prevQty = lastCartItem.quantity === 1 ? 0 : lastCartItem.quantity - 1
          setPreviousCartQuantity(prevQty)
          
          setIsMultiplyMode(true)
          setMode('quantity')
          setCurrentInput('')
          
          if (lastCartItem.quantity === 1) {
            showNotification(`Modificar cantidad de: ${lastProduct.name}`, 'info')
          } else {
            showNotification(`Agregar cantidad a: ${lastProduct.name} (${prevQty} previas + 1 agregada)`, 'info')
          }
        }
      } else {
        showNotification('No hay productos en el carrito', 'error')
      }
    } else if (key === '.') {
      // Abrir modal de gastos en modo código, permitir decimales en modo cantidad
      if (mode === 'code') {
        openExpenseModal()
      } else if (mode === 'quantity') {
        setCurrentInput(prev => prev + key)
      }
    } else if (key === 'Backspace') {
      if (mode !== 'payment') {
        setCurrentInput(prev => prev.slice(0, -1))
      }
    } else if (/^\d$/.test(key)) {
      if (mode === 'quantity') {
        const newInput = currentInput + key
        console.log('🔢 [INPUT] Modo cantidad - dígito ingresado:', key)
        console.log('📝 [INPUT] Nuevo valor:', newInput)
        setCurrentInput(newInput)
      } else if (mode !== 'payment') {
        const newInput = currentInput + key
        console.log('🔢 [INPUT] Modo código - dígito ingresado:', key)
        console.log('📝 [INPUT] Código actual:', newInput)
        console.log('📊 [INPUT] Longitud del código:', newInput.length)
        setCurrentInput(newInput)
      }
    }
  }

  useKeyboard(handleKeyPress)

  if (productsLoading) {
    return (
      <div className="pos-v2 min-h-screen flex items-center justify-center">
        <div className="pos-card px-10 py-8 text-center">
          <div className="animate-spin rounded-full h-10 w-10 border-4 mx-auto mb-4" style={{ borderColor: 'var(--pos-primary-soft)', borderTopColor: 'var(--pos-primary)' }} />
          <div className="text-lg font-bold pos-ink">Cargando productos…</div>
        </div>
      </div>
    )
  }

  return (
    <div className="pos-v2 h-screen flex flex-col overflow-hidden">
      {/* Header */}
      <div className="pos-header flex-shrink-0 px-6 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <OmeroLogo width={112} height={24} />
            <span className="pos-title-pill">{STRINGS.MAIN_TITLE.charAt(0) + STRINGS.MAIN_TITLE.slice(1).toLowerCase()}</span>
            <span className={`pos-chip ${mpConnected ? 'is-ok' : 'is-bad'} hidden md:inline-flex`}>
              <span className="pos-dot" />
              {mpConnected ? 'Mercado Pago conectado' : 'Mercado Pago sin conexión'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {/* Desktop: aviso de conexión/pendientes (el botón solo verifica la conexión). Web: header de siempre. */}
            <ConnectionStatus
              status={connection}
              pendingCount={pendingCount}
              reviewCount={reviewCount}
              syncBlock={syncBlock}
              onOpenList={() => setShowOutboxList(true)}
            />
            {/* Desktop: aviso de versión nueva (autoUpdater en modo "solo avisar", sin firma de código). */}
            <UpdateBanner update={updateAvailable} />
            {connection.runtime === 'web' && (
              <>
              {pendingCount > 0 && (
                <span className="pos-chip is-warn">
                  {pendingCount} pendiente{pendingCount !== 1 ? 's' : ''} sin sync
                </span>
              )}
              <button
                onClick={async () => {
                  if (cacheRefreshing) return
                  setCacheRefreshing(true)
                  setCacheRefreshed(false)
                  await refreshProducts()
                  setCacheRefreshing(false)
                  setCacheRefreshed(true)
                  setTimeout(() => setCacheRefreshed(false), 2000)
                }}
                disabled={cacheRefreshing}
                title="Actualizar productos"
                className={`pos-chip ${cacheRefreshed ? 'is-ok' : ''} cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                <span className={cacheRefreshing ? 'animate-spin inline-block' : 'inline-block'}>
                  {cacheRefreshed ? '✓' : '↻'}
                </span>
                <span>{cacheRefreshing ? 'Actualizando...' : cacheRefreshed ? 'Actualizado' : 'Actualizar'}</span>
              </button>
              </>
            )}
            {cash.active && (
              <CashStatusBadge
                open={cash.open}
                pendingClosing={cash.pendingClosing}
                warningHours={cashConfig.openWarningHours}
                onPendingClick={cashPanel.resumePending}
                blind={!cashConfig.showExpected}
              />
            )}
            <ThemeToggle />
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 p-6 min-h-0 overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.15fr] gap-6 w-full max-w-7xl mx-auto h-full">
          {/* Input Section */}
          <div className="lg:col-span-1 flex flex-col gap-4 min-h-0">
            <InputDisplay 
              mode={mode}
              currentInput={currentInput}
              cashReceived={cashReceived}
              currentProduct={currentProduct}
            />

            {/* Último producto agregado */}
            {cart.length > 0 && (() => {
              const last = cart[cart.length - 1]
              return (
                <div key={`${last.id}-${last.quantity}`} className="pos-last">
                  <div className="pos-last-icon">✓</div>
                  <div className="flex-1 min-w-0">
                    <div className="pos-eyebrow">Recién agregado</div>
                    <div className="text-lg font-bold pos-ink truncate">{last.name}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-xl font-extrabold pos-primary pos-num">{formatMoney(last.total || 0)}</div>
                    <div className="text-xs font-semibold pos-muted">{isWeightLine(last) ? lineQuantityLabel(last) : `${last.quantity} u.`}</div>
                  </div>
                </div>
              )
            })()}
          </div>

          {/* Cart Section */}
          <div className="lg:col-span-1 flex flex-col min-h-0">
            <div className="pos-card p-5 flex flex-col h-full" data-testid="pos-cart">
              {/* Cart Header - Fixed at top */}
              <div className="flex-shrink-0 mb-4 flex items-center justify-between">
                <h2 className="text-xl font-extrabold pos-ink flex items-center gap-3">
                  Carrito
                  {cart.length > 0 && <span className="pos-count pos-num">{cart.length}</span>}
                </h2>
                {cart.length > 3 && <span className="text-xs font-semibold pos-muted">Deslizá para ver más</span>}
              </div>

              {/* Cart Items - Scrollable area */}
              <div className="flex-1 overflow-y-auto min-h-0 mb-4">
                <CartList cart={cart} creditLines={creditLines} creditCustomerName={creditCollection?.customer.name} />
              </div>

              {/* Cart Summary - Fixed at bottom */}
              <div className="flex-shrink-0">
                <CartSummary 
                  total={total}
                  itemCount={cart.length}
                  creditDebt={creditDebt}
                  onFinalizeSale={handleFinalizeSale}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Keyboard Guide - Fixed at bottom */}
      <div className="pos-header flex-shrink-0" style={{ borderTop: '1px solid var(--pos-line)', borderBottom: 0 }}>
        <div className="max-w-7xl mx-auto px-4 py-3">
          <KeyboardGuide variant="main" onKeyPress={handleKeyPress} showCash={cash.enabled} />
        </div>
      </div>

      {/* Modals */}
      <PaymentModal
        show={paymentState.showPaymentModal}
        paymentState={paymentState}
        total={paymentState.showPaymentModal ? round2(paymentState.saleTotal + paymentState.collectAmount) : total}
        mpConnected={mpConnected}
        mpDisabled={mpBlocked}
        methods={visiblePaymentMethods}
        onSelectMethod={selectPaymentMethod}
        onConfirmPayment={
          paymentState.showingChange
            ? () => confirmChange(handlePaymentComplete)
            : paymentState.collectStep
              ? () => { confirmCollectAmount() }
              : handleConfirmPayment
        }
        customerPicker={{
          customers: paymentPicker.matches,
          query: paymentPicker.query,
          loading: customersLoading,
          error: customersError,
          onSelect: c => { paymentPicker.reset(); setCreditCustomer(c) },
          onQuickCreate: name => { void handleQuickCreateCustomer(name) },
          quickBusy,
        }}
        onBack={() => selectPaymentMethod(null)}
        onCancel={closePaymentModal}
        onKeyPress={handleKeyPress}
      />

      <DeleteModal
        show={deleteModal.isOpen}
        cart={cart}
        deleteInput={deleteModal.deleteModalInput}
        showClearConfirmation={deleteModal.showClearConfirmation}
        onClose={handleCloseDeleteModal}
        onClearAll={() => {
          clearCart()
          handleCloseDeleteModal()
        }}
        onCancelClear={() => setDeleteModal(prev => ({ ...prev, showClearConfirmation: false }))}
        onKeyPress={handleKeyPress}
      />

      <ExpenseModal
        show={expenseState.showExpenseModal}
        amount={expenseState.amount}
        isProcessing={expenseState.isProcessing}
        onAmountChange={updateAmount}
        onConfirm={() => createExpense(() => { void outbox.refresh() })}
        onCancel={closeExpenseModal}
        onKeyPress={handleKeyPress}
      />

      <ProductsModal
        show={productsModal.isOpen}
        products={products}
        searchQuery={productsModal.searchQuery}
        onClose={handleCloseProductsModal}
        onSelect={handleSelectProductFromModal}
        onKeyPress={handleKeyPress}
      />

      <ClientsCreditModal
        show={clientsModal.isOpen}
        customers={clientsPicker.matches}
        searchQuery={clientsPicker.query}
        loading={customersLoading || creditLoading}
        error={customersError}
        selecting={clientsModal.selecting}
        onSelect={c => { void handlePickDebtor(c) }}
        onClose={handleCloseClientsModal}
        onKeyPress={handleKeyPress}
      />

      <DailySummaryModal
        show={showDailySummary && !cash.active}
        onClose={() => setShowDailySummary(false)}
      />

      <CashSummaryModal
        show={cashPanel.isOpen}
        open={cash.open}
        pendingClosing={cash.pendingClosing}
        summary={cashPanel.summary}
        warningHours={cashConfig.openWarningHours}
        canClose={cash.canClose}
        blind={!cashConfig.showExpected}
        armed={cashPanel.armed}
        busy={cash.closingBusy}
        scrollRef={cashPanel.scrollRef}
        onFinish={() => void cashPanel.finish()}
        onResume={cashPanel.resumePending}
        onClose={cashPanel.close}
      />

      <CashClosingWizard wizard={closingWizard} />

      <MpTransactionsModal show={showMpTransactions} listRef={mpListRef} />
      <OutboxListModal
        isOpen={showOutboxList}
        onClose={() => setShowOutboxList(false)}
        items={outbox.items}
        onDismiss={(clientId) => void outbox.dismiss(clientId)}
      />

      <WeightEntryModal state={weightEntry} onKeyPress={handleKeyPress} />

      <OpenCashModal
        show={openCash.isOpen && cash.enabled}
        input={openCash.input}
        suggested={cash.suggestedOpeningAmount}
        pendingClosing={cash.pendingClosing}
        onConfirm={handleConfirmOpenCash}
        onCancel={handleCloseCashModal}
        onKeyPress={handleKeyPress}
      />

      <FreePriceModal
        show={showFreePrice}
        currentInput={currentInput}
        onConfirm={handleConfirmFreePrice}
        onClose={() => { setShowFreePrice(false); setCurrentInput('') }}
      />

      {/* Persistent MP payment banner */}
      {lastPayment && (
        <div className="pos-mp-banner">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="pos-chip is-mp mb-2"><span className="pos-dot" /> Pago recibido</div>
              <div className="text-3xl font-extrabold pos-ink pos-num">{formatMoney(lastPayment.amount)}</div>
              <div className="text-sm pos-muted mt-1">{lastPayment.method}</div>
            </div>
            <button
              onClick={clearLastPayment}
              className="pos-muted hover:opacity-70 text-xl font-bold leading-none mt-1"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Notification */}
      <Notification notification={notification} />

      <SubscriptionBlockedScreen isOpen={subscription.blocked} onRetry={() => void subscription.refresh()} onLogout={handleLogout} />

      {/* Loading overlay for processing sales */}
      <Modal isOpen={isProcessing} onClose={() => {}} hideClose closeOnEsc={false} size="xs" accent="primary">
        <div className="text-center py-4">
          <div className="animate-spin rounded-full h-10 w-10 border-4 mx-auto mb-4" style={{ borderColor: 'var(--pos-primary-soft)', borderTopColor: 'var(--pos-primary)' }} />
          <div className="text-lg font-bold pos-ink">Registrando venta…</div>
        </div>
      </Modal>
    </div>
  )
} 