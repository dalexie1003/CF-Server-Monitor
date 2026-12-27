import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { STORAGE } from '../utils/constants.js'

export const THEME_MODES = [
  { key: 'auto', labelKey: 'modeSystem', icon: 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 17v4m-4 0h8' },
  { key: 'light', labelKey: 'modeLight', icon: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5' },
  { key: 'dark', labelKey: 'modeDark', icon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z' }
]

const themeChangeCallbacks = new Set()
const currentTheme = ref('auto')
const resolvedTheme = ref('dark')
let defaultTheme = 'auto'
let initialized = false

const normalizeTheme = (theme, fallback = 'auto') => {
  const value = String(theme || '').trim().toLowerCase()
  return ['auto', 'light', 'dark'].includes(value) ? value : fallback
}

const media = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')
const getPreferredTheme = () => normalizeTheme(localStorage.getItem(STORAGE.THEME_PREFERENCE), defaultTheme)

const applyTheme = (theme) => {
  const mode = normalizeTheme(theme)
  const resolved = mode === 'auto' ? (media && !media.matches ? 'light' : 'dark') : mode
  resolvedTheme.value = resolved
  document.body.classList.remove('dark')
  document.body.classList.toggle('light', resolved === 'light')
  themeChangeCallbacks.forEach(callback => callback(resolved))
}

// 预览也跟随系统明暗变化，但不写入浏览器偏好。
const previewTheme = (theme) => {
  currentTheme.value = normalizeTheme(theme)
  applyTheme(currentTheme.value)
}

const setTheme = (theme) => {
  const mode = normalizeTheme(theme)
  localStorage.setItem(STORAGE.THEME_PREFERENCE, mode)
  previewTheme(mode)
}

const toggleTheme = () => {
  const themes = ['dark', 'light', 'auto']
  setTheme(themes[(themes.indexOf(currentTheme.value) + 1) % themes.length])
  return currentTheme.value
}

const initTheme = () => {
  initialized = true
  previewTheme(getPreferredTheme())
}

export const applyDefaultTheme = (theme) => {
  defaultTheme = normalizeTheme(theme)
  initTheme()
}

const onSystemChange = () => {
  if (currentTheme.value === 'auto') applyTheme('auto')
}
if (media?.addEventListener) media.addEventListener('change', onSystemChange)
else if (media?.addListener) media.addListener(onSystemChange)

const onThemeChange = (callback) => {
  themeChangeCallbacks.add(callback)
  const unsubscribe = () => themeChangeCallbacks.delete(callback)
  if (getCurrentScope()) onScopeDispose(unsubscribe)
  return unsubscribe
}

export const useTheme = () => {
  if (!initialized && typeof document !== 'undefined') initTheme()
  return {
    currentTheme, resolvedTheme, setTheme, getPreferredTheme, applyTheme,
    previewTheme, toggleTheme, initTheme, onThemeChange
  }
}

export default useTheme
