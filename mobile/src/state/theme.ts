import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { create } from 'zustand'

/** Cómo se ve la app: igual que el celular, o siempre clara u oscura. Es del celular, no del negocio. */
export type ThemeChoice = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const KEY = 'ui.theme'
/** Color de fondo de cada tema, para la barra de estado de Android y la meta theme-color. */
const CANVAS: Record<Theme, string> = { light: '#f0f4f8', dark: '#041329' }

const isChoice = (v: unknown): v is ThemeChoice => v === 'system' || v === 'light' || v === 'dark'

function readChoice(): ThemeChoice {
  try {
    const v = globalThis.localStorage?.getItem(KEY)
    return isChoice(v) ? v : 'system'
  } catch {
    return 'system'
  }
}

const darkQuery = () => (typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(prefers-color-scheme: dark)') : null)

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  return choice === 'system' ? (systemDark ? 'dark' : 'light') : choice
}

function paint(theme: Theme) {
  const root = globalThis.document?.documentElement
  if (root) root.dataset.theme = theme
  globalThis.document?.querySelector('meta[name="theme-color"]')?.setAttribute('content', CANVAS[theme])
  if (Capacitor.isNativePlatform()) {
    // Style.Dark = íconos claros (para fondo oscuro); Style.Light = íconos oscuros.
    void StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => {})
    if (Capacitor.getPlatform() === 'android') void StatusBar.setBackgroundColor({ color: CANVAS[theme] }).catch(() => {})
  }
}

interface ThemeState {
  choice: ThemeChoice
  theme: Theme
  setChoice: (c: ThemeChoice) => void
}

export const useTheme = create<ThemeState>()(set => ({
  choice: 'system',
  theme: 'light',
  setChoice: choice => {
    try {
      globalThis.localStorage?.setItem(KEY, choice)
    } catch {
      /* sin almacenamiento: queda solo para esta sesión */
    }
    const theme = resolveTheme(choice, darkQuery()?.matches ?? false)
    set({ choice, theme })
    paint(theme)
  },
}))

let started = false
/** Se llama antes de dibujar la app para que no haya un parpadeo con el tema equivocado. */
export function startTheme() {
  const choice = readChoice()
  const q = darkQuery()
  const theme = resolveTheme(choice, q?.matches ?? false)
  useTheme.setState({ choice, theme })
  paint(theme)
  if (started || !q) return
  started = true
  q.addEventListener?.('change', e => {
    const { choice: c } = useTheme.getState()
    if (c !== 'system') return
    const t = resolveTheme('system', e.matches)
    useTheme.setState({ theme: t })
    paint(t)
  })
}
