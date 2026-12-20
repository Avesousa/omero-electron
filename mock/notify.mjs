#!/usr/bin/env node
// Dispara en el POS demo lo mismo que un pago de Mercado Pago. Uso:
//   npm run demo:pago                                  # transferencia con monto al azar
//   npm run demo:pago -- 15300                         # monto fijo
//   npm run demo:pago -- 15300 debit_card              # bank_transfer | account_money | debit_card | credit_card | qr
//   npm run demo:pago -- --count 5 --every 4 --wait 3  # ráfaga de 5, una cada 4 s, empezando en 3 s
//   npm run demo:pago -- --offline | --online          # chip "Mercado Pago sin conexión" / "conectado"
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = `http://127.0.0.1:${process.env.MOCK_PORT ?? 8787}`
const flags = {}
const positional = []
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--offline' || args[i] === '--online') flags[args[i].slice(2)] = true
  else if (args[i].startsWith('--')) flags[args[i].slice(2)] = Number(args[++i])
  else positional.push(args[i])
}

async function post(path, body) {
  try {
    const res = await fetch(BASE + path, { method: 'POST', body: JSON.stringify(body) })
    return (await res.json()).data
  } catch {
    console.error(`No hay backend demo en ${BASE}. Levantalo primero con: npm run demo`)
    process.exit(1)
  }
}

const warnIfAlone = (n) => { if (n === 0) console.warn('⚠ Ningún POS conectado: iniciá sesión en la ventana del demo.') }

if (flags.offline || flags.online) {
  const r = await post('/_mock/status', { connected: !flags.offline })
  console.log(`Mercado Pago: ${r.connected ? 'conectado' : 'sin conexión'}`)
  warnIfAlone(r.listeners)
} else {
  const [rawAmount, type] = positional
  const amount = rawAmount === undefined ? undefined : Number(rawAmount)
  if (amount !== undefined && !(amount > 0)) {
    console.error(`Monto inválido: ${rawAmount} (usá punto para decimales, sin separador de miles)`)
    process.exit(1)
  }
  if (flags.wait) await sleep(flags.wait * 1000)
  const count = flags.count || 1
  for (let i = 0; i < count; i++) {
    if (i) await sleep((flags.every || 4) * 1000)
    const { payment, listeners } = await post('/_mock/payment', { amount, type })
    console.log(`Pago enviado: $${payment.amount} · ${payment.method}`)
    warnIfAlone(listeners)
  }
}
