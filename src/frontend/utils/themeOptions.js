import { normalizeDashboardView } from './displayMode.js'

export const DEFAULT_THREE_NET_PANEL_COUNT = 3
export const MIN_THREE_NET_PANEL_COUNT = 0
export const MAX_THREE_NET_PANEL_COUNT = 8

export const DEFAULT_GLASS_THEME_OPTIONS = Object.freeze({
  appearance_mode: 'auto',
  accent_color: 'monochrome',
  main_width: 85,
  blur_value: 5,
  light_surface_alpha: 0.50,
  dark_surface_alpha: 0.50,
  bg_mask_opacity: 0.15,
  bg_desktop_urls: '',
  bg_mobile_urls: '',
  bg_rotation_mode: 'fixed',
  bg_rotation_minutes: 15,
  bg_poster_url: '',
  bg_position: 'center',
  mobile_disable_video_bg: false,
  logo_url: '',
  logo_shape: 'original',
  desktop_default_view: 'card',
  mobile_default_view: 'compact',
  show_overview: true,
  show_overview_online: true,
  show_overview_speed: true,
  show_overview_traffic: true,
  show_overview_value: true,
  default_currency: 'CNY',
  three_net_panel_count: DEFAULT_THREE_NET_PANEL_COUNT,
  hide_extra_footer: false,
  custom_footer_text: ''
})

const palette = (primary, onAccent = '#ffffff') => {
  const rgb = primary.slice(1).match(/../g).map(channel => parseInt(channel, 16)).join(', ')
  return { primary, onAccent, rgb, soft: `rgba(${rgb}, 0.14)`, glow: `rgba(${rgb}, 0.32)` }
}
const darkPalette = (primary, onAccent = '#071527') => palette(primary, onAccent)

export const ACCENT_PRESETS = [
  { key: 'monochrome', labelKey: 'accentMonochrome', light: palette('#18181b'), dark: darkPalette('#f4f4f5', '#111827') },
  { key: 'blue', labelKey: 'accentBlue', light: palette('#2563eb'), dark: darkPalette('#38bdf8') },
  { key: 'emerald', labelKey: 'accentEmerald', light: palette('#047857'), dark: darkPalette('#34d399') },
  { key: 'indigo', labelKey: 'accentIndigo', light: palette('#4f46e5'), dark: darkPalette('#a5b4fc') },
  { key: 'cyan', labelKey: 'accentCyan', light: palette('#0e7490'), dark: darkPalette('#22d3ee') },
  { key: 'amber', labelKey: 'accentAmber', light: palette('#b45309'), dark: darkPalette('#fbbf24') },
  { key: 'rose', labelKey: 'accentRose', light: palette('#be123c'), dark: darkPalette('#fb7185') }
]

export const normalizeThemeOptions = (options) =>
  options && typeof options === 'object' && !Array.isArray(options) ? options : {}

// 抽屉只管理内置字段，保留目标站点的第三方配置，包括保存前刚更新的值。
export const mergeGlassThemeOptions = (current, draft) => {
  const merged = { ...normalizeThemeOptions(current) }
  const resolved = resolveGlassThemeOptions(draft)
  for (const key of Object.keys(DEFAULT_GLASS_THEME_OPTIONS)) merged[key] = resolved[key]
  return merged
}

const trimmed = value => typeof value === 'string' ? value.trim() : ''

const safeMediaUrl = (value) => {
  const url = trimmed(value)
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(url)) return url
  // 浏览器会把反斜杠当成路径分隔符，不能让相对路径变成跨站地址。
  if (/[\\\x00-\x1f\x7f]/.test(url)) return ''
  if (/^\/(?!\/)/.test(url)) return url
  if (!/^https?:\/\/[^/\s]/i.test(url)) return ''
  try {
    return new URL(url).hostname ? url : ''
  } catch {
    return ''
  }
}

export const parseWallpaperUrls = (raw) => {
  const urls = new Set()
  for (const source of Array.isArray(raw) ? raw : [raw]) {
    for (const line of trimmed(source).split(/[\r\n]+/)) {
      // data URI 的第一个逗号分隔 MIME 信息和图片内容。
      for (const entry of /^\s*data:/i.test(line) ? [line] : line.split(',')) {
        const url = safeMediaUrl(entry)
        if (url) urls.add(url)
      }
    }
  }
  return [...urls]
}

export const isVideoUrl = (url) => {
  const path = trimmed(url).split(/[?#]/, 1)[0].replace(/^(?:https?:)?\/\/[^/]*/i, '')
  return /\.(mp4|webm)$/i.test(path)
}

const numericOption = (value, fallback, min, max, scale = 1) => {
  if (typeof value !== 'number' && !trimmed(value)) return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const bounded = Math.max(min, Math.min(max, number))
  return Math.round((bounded + Number.EPSILON) * scale) / scale
}

export const getThreeNetPanelCount = (options) => numericOption(
  normalizeThemeOptions(options).three_net_panel_count,
  DEFAULT_THREE_NET_PANEL_COUNT, MIN_THREE_NET_PANEL_COUNT, MAX_THREE_NET_PANEL_COUNT
)

const enums = {
  appearance_mode: ['auto', 'light', 'dark'],
  accent_color: ACCENT_PRESETS.map(preset => preset.key),
  bg_rotation_mode: ['fixed', 'random', 'interval'],
  bg_position: ['center', 'top'],
  logo_shape: ['original', 'circle'],
  default_currency: ['CNY', 'USD']
}

const booleanOption = (value, fallback) => {
  if (typeof value === 'boolean') return value
  const flag = trimmed(value).toLowerCase()
  if (flag === 'true' || flag === '1' || value === 1) return true
  if (flag === 'false' || flag === '0' || value === 0) return false
  return fallback
}

export const resolveGlassThemeOptions = (options) => {
  const defaults = DEFAULT_GLASS_THEME_OPTIONS
  const resolved = { ...defaults, ...normalizeThemeOptions(options) }
  for (const [key, choices] of Object.entries(enums)) {
    const raw = trimmed(resolved[key])
    const value = key === 'default_currency' ? raw.toUpperCase() : raw.toLowerCase()
    resolved[key] = choices.includes(value) ? value : defaults[key]
  }
  for (const [key, fallback] of Object.entries(defaults)) {
    if (typeof fallback === 'boolean') resolved[key] = booleanOption(resolved[key], fallback)
  }
  for (const key of ['desktop_default_view', 'mobile_default_view']) {
    resolved[key] = normalizeDashboardView(resolved[key], defaults[key])
  }
  for (const key of ['bg_desktop_urls', 'bg_mobile_urls']) {
    const raw = resolved[key]
    resolved[key] = Array.isArray(raw) ? parseWallpaperUrls(raw).join('\n') : trimmed(raw)
  }
  const number = (key, min, max, scale) => numericOption(resolved[key], defaults[key], min, max, scale)
  resolved.main_width = number('main_width', 70, 100)
  resolved.blur_value = number('blur_value', 0, 24)
  resolved.light_surface_alpha = number('light_surface_alpha', 0.15, 0.95, 100)
  resolved.dark_surface_alpha = number('dark_surface_alpha', 0.15, 0.95, 100)
  resolved.bg_mask_opacity = number('bg_mask_opacity', 0, 0.60, 100)
  resolved.bg_rotation_minutes = number('bg_rotation_minutes', 1, 1440)
  resolved.three_net_panel_count = getThreeNetPanelCount(resolved)
  resolved.bg_poster_url = safeMediaUrl(resolved.bg_poster_url)
  resolved.logo_url = safeMediaUrl(resolved.logo_url)
  resolved.custom_footer_text = trimmed(resolved.custom_footer_text)
  return resolved
}

let activeOptions = DEFAULT_GLASS_THEME_OPTIONS
const activePreset = () => ACCENT_PRESETS.find(preset => preset.key === activeOptions.accent_color) || ACCENT_PRESETS[0]
const accentVars = ({ primary, onAccent, soft, rgb, glow }) => ({
  '--accent-primary': primary,
  '--on-accent': onAccent,
  '--accent-primary-soft': soft,
  '--accent-primary-rgb': rgb,
  '--accent-primary-glow': glow
})

const setRootVars = (vars) => {
  const style = document.documentElement?.style
  if (!style) return
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, String(value))
}

export const syncGlassThemeAccent = () => {
  if (typeof document === 'undefined') return
  const mode = document.body?.classList?.contains('light') ? 'light' : 'dark'
  setRootVars(accentVars(activePreset()[mode]))
}

export const applyGlassThemeOptions = (options) => {
  const resolved = resolveGlassThemeOptions(options)
  activeOptions = resolved
  if (typeof document === 'undefined') return resolved
  setRootVars({
    '--main-width': `${resolved.main_width}vw`,
    '--glass-blur': `${resolved.blur_value}px`,
    '--glass-alpha-light': resolved.light_surface_alpha,
    '--glass-alpha-dark': resolved.dark_surface_alpha,
    '--bg-mask-opacity': resolved.bg_mask_opacity
  })
  syncGlassThemeAccent()

  if (document.head && document.createElement) {
    const id = 'cfsm-glass-theme-vars'
    let style = document.getElementById?.(id)
    if (!style) {
      style = document.createElement('style')
      style.id = id
      document.head.appendChild(style)
    }
    const preset = activePreset()
    const declarations = palette => Object.entries(accentVars(palette))
      .map(([key, value]) => `${key}: ${value};`).join(' ')
    const css = `body:not(.light) { ${declarations(preset.dark)} }\nbody.light { ${declarations(preset.light)} }`
    if (style.textContent !== css) style.textContent = css
  }
  return resolved
}

// 旧版页面和主题商店仍会导入以下接口。
export const applyCustomColors = applyGlassThemeOptions
export const isMikusThemeEnabled = () => false
export const applyMikusThemeOptions = () => {}
export const setMikusThemeClass = () => {
  if (typeof document === 'undefined') return
  document.body?.classList?.remove('mikus-theme')
  document.getElementById?.('mikus-global-sakura-background')?.remove()
}
export const getMikusAssetUrl = filename => `/mikus/${String(filename || '').replace(/^\/+/, '')}`

export const isThemeOptionEnabled = (options, key) => {
  const normalizedOptions = normalizeThemeOptions(options)
  if (!Object.prototype.hasOwnProperty.call(normalizedOptions, key)) return false

  const value = normalizedOptions[key]
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalizedValue = value.trim().toLowerCase()
    if (!normalizedValue) return false
    return !['0', 'false', 'off', 'no', 'disable', 'disabled'].includes(normalizedValue)
  }

  return true
}

export const CUSTOM_COLOR_MODES = ['dark', 'light']

export const COLOR_PRESETS = [
  {
    key: 'default',
    labelKey: 'colorPresetDefault',
    dark: { accent_primary: '#00d4aa', accent_secondary: '#4da6ff', bg_primary: '#0a0e14', bg_card: '#151b26', text_primary: '#d3dae3', border: '#1e2a3a' },
    light: { accent_primary: '#1a7f5a', accent_secondary: '#2563eb', bg_primary: '#f5f5f0', bg_card: '#fafaf5', text_primary: '#2c2c2c', border: '#d4d4c8' }
  },
  {
    key: 'ocean',
    labelKey: 'colorPresetOcean',
    dark: { accent_primary: '#38bdf8', accent_secondary: '#818cf8', bg_primary: '#08131f', bg_card: '#0f2033', text_primary: '#d9e8f7', border: '#1c3449' },
    light: { accent_primary: '#0369a1', accent_secondary: '#4f46e5', bg_primary: '#f0f6fb', bg_card: '#f9fcff', text_primary: '#173247', border: '#cfe1ef' }
  },
  {
    key: 'aurora',
    labelKey: 'colorPresetAurora',
    dark: { accent_primary: '#34d399', accent_secondary: '#6ee7b7', bg_primary: '#08130f', bg_card: '#0e231a', text_primary: '#d5f2e4', border: '#1a3b2c' },
    light: { accent_primary: '#047857', accent_secondary: '#0f766e', bg_primary: '#f0f8f4', bg_card: '#f9fdfa', text_primary: '#153a2b', border: '#cbe6d8' }
  },
  {
    key: 'nebula',
    labelKey: 'colorPresetNebula',
    dark: { accent_primary: '#c4b5fd', accent_secondary: '#f0abfc', bg_primary: '#0d0916', bg_card: '#1a1329', text_primary: '#e8dff7', border: '#2e2245' },
    light: { accent_primary: '#6d28d9', accent_secondary: '#be185d', bg_primary: '#f7f4fc', bg_card: '#fcfaff', text_primary: '#31204a', border: '#ded2ef' }
  },
  {
    key: 'sunset',
    labelKey: 'colorPresetSunset',
    dark: { accent_primary: '#fbbf24', accent_secondary: '#fb7185', bg_primary: '#150d08', bg_card: '#251811', text_primary: '#f7e6d6', border: '#3f2a1d' },
    light: { accent_primary: '#b45309', accent_secondary: '#be123c', bg_primary: '#fdf8f2', bg_card: '#fffcf8', text_primary: '#3d2818', border: '#ecdcc9' }
  },
  {
    key: 'sakura',
    labelKey: 'colorPresetSakura',
    dark: { accent_primary: '#f9a8d4', accent_secondary: '#a5b4fc', bg_primary: '#150b12', bg_card: '#261721', text_primary: '#f8e2ec', border: '#3f2432' },
    light: { accent_primary: '#be185d', accent_secondary: '#6d28d9', bg_primary: '#fdf5f9', bg_card: '#fffafc', text_primary: '#3d1f2e', border: '#f0d9e4' }
  },
  {
    key: 'forest',
    labelKey: 'colorPresetForest',
    dark: { accent_primary: '#a3e635', accent_secondary: '#22d3ee', bg_primary: '#0b1209', bg_card: '#162013', text_primary: '#dcefd1', border: '#2a3a22' },
    light: { accent_primary: '#3f6212', accent_secondary: '#0e7490', bg_primary: '#f5f9f0', bg_card: '#fbfdf8', text_primary: '#23331a', border: '#d8e5ca' }
  },
  {
    key: 'graphite',
    labelKey: 'colorPresetGraphite',
    dark: { accent_primary: '#94a3b8', accent_secondary: '#60a5fa', bg_primary: '#0d1014', bg_card: '#171c23', text_primary: '#dde3ea', border: '#2a323d' },
    light: { accent_primary: '#475569', accent_secondary: '#1d4ed8', bg_primary: '#f4f5f7', bg_card: '#fafbfc', text_primary: '#242b33', border: '#d7dce3' }
  }
]

const PRESET_KEYS = new Set(COLOR_PRESETS.map((preset) => preset.key))

export const getColorPresetKey = (options) => {
  const key = normalizeThemeOptions(options).color_preset
  return PRESET_KEYS.has(key) ? key : 'default'
}

export const getColorPreset = (key) => COLOR_PRESETS.find((preset) => preset.key === key) || COLOR_PRESETS[0]
