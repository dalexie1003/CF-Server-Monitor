export const DEFAULT_DISPLAY_MODE = 'bar'
export const ADMIN_DISPLAY_MODES = ['bar', 'ring', 'table']
export const DASHBOARD_VIEWS = ['card', 'compact', 'table']

export const normalizeDisplayMode = (value, fallback = DEFAULT_DISPLAY_MODE) => {
  const mode = String(value || '').trim().toLowerCase()
  if (mode === 'list') return 'table'
  if (ADMIN_DISPLAY_MODES.includes(mode)) return mode
  return ADMIN_DISPLAY_MODES.includes(fallback) ? fallback : DEFAULT_DISPLAY_MODE
}

const dashboardView = (value) => {
  if (typeof value !== 'string') return null
  const view = value.trim().toLowerCase()
  if (['bar', 'ring', 'map'].includes(view)) return 'card'
  if (view === 'list') return 'table'
  return DASHBOARD_VIEWS.includes(view) ? view : null
}

export const normalizeDashboardView = (value, fallback = 'card') =>
  dashboardView(value) || dashboardView(fallback) || 'card'

export const resolveDisplayMode = (source, fallback = DEFAULT_DISPLAY_MODE) => {
  if (source?.display_mode) {
    return normalizeDisplayMode(source.display_mode, fallback)
  }
  return normalizeDisplayMode(fallback)
}
