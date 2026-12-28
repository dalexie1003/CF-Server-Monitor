import { getApiBases } from './config'
import { getAuthVersion, getLastAuthorization, recordAuthSnapshot } from './http'
import { applyGlassThemeOptions, normalizeThemeOptions } from './themeOptions'
import { applyDefaultTheme } from '../composables/useTheme'
import { isTurnstileValueEnabled } from './turnstile'

const inBounds = (sites, index) => Number.isInteger(index) && index >= 0 && index < sites.length

export const getSiteConfig = (config, index) => {
  const sites = config?.site_configs
  if (!Array.isArray(sites)) return config
  return inBounds(sites, index) ? sites[index] ?? null : null
}

// 页面切换时同时更新全局 CSS、导航栏和常驻壁纸层。空槽使用默认主题。
export const activateSiteTheme = site => {
  const options = normalizeThemeOptions(site?.theme_options)
  applyDefaultTheme(options.appearance_mode ?? site?.preferred_theme)
  applyGlassThemeOptions(options)
  window.dispatchEvent(new CustomEvent('theme-options-changed', { detail: options }))
}

// 列表/详情只含授权标志。只有 /api/config 能填充空槽，避免用默认主题覆盖未知的自定义字段。
export const setSiteAuthorization = (config, index, authorized) => {
  if (!config) return
  const sites = config.site_configs
  if (!Array.isArray(sites)) {
    config.authorization = authorized && !config.config_unavailable
    return
  }
  if (!inBounds(sites, index)) return
  if (sites[index]) sites[index].authorization = authorized && !sites[index].config_unavailable
  config.authorization = sites.some(site => site?.authorization === true)
}

export const isValidSiteConfig = data => data != null && typeof data === 'object' &&
  !Array.isArray(data) && data.success !== false && !data.config_unavailable &&
  typeof data.authorization === 'boolean'

export const applySiteConfig = (config, index, data, { baseUrl, requestSeq, requestAuthVersion } = {}) => {
  if (!config || (Array.isArray(config.site_configs) && !inBounds(config.site_configs, index))) return
  if (baseUrl && requestAuthVersion != null && requestAuthVersion !== getAuthVersion(baseUrl)) return
  const target = getSiteConfig(config, index)
  const valid = isValidSiteConfig(data)
  const stale = baseUrl && requestSeq != null && !recordAuthSnapshot(baseUrl, requestSeq, valid && data.authorization)
  // 晚到的完整配置只补全空槽或不可用槽，权限沿用更新的列表或详情结论。
  if (stale && (!valid || (target && !target.config_unavailable))) return
  if (!valid) {
    if (target) target.config_unavailable = true
    setSiteAuthorization(config, index, false)
    return
  }
  const site = {
    ...data,
    config_unavailable: false,
    authorization: stale ? getLastAuthorization(baseUrl) : data.authorization,
    theme_options: normalizeThemeOptions(data.theme_options),
    turnstile_enabled: isTurnstileValueEnabled(data.turnstile_enabled),
    turnstile_login_enabled: isTurnstileValueEnabled(data.turnstile_login_enabled)
  }
  delete site.site_configs
  // 保留已打开抽屉持有的目标引用，复核期间完成的保存仍写入同一站。
  if (target) Object.assign(target, site)
  else config.site_configs[index] = site
  setSiteAuthorization(config, index, site.authorization)
  // 只通知空槽首次补齐。已有配置的授权复核不能覆盖正在预览的主题。
  if (!target) {
    window.dispatchEvent(new CustomEvent('cfsm-site-config-loaded', { detail: { index, site } }))
  }
}

export const applyAuthChange = (config, detail) => {
  if (typeof detail?.authorized !== 'boolean') return
  const bases = getApiBases()
  const index = detail.baseUrl == null ? detail.apiIndex : bases.indexOf(detail.baseUrl)
  if (!inBounds(bases, index) || detail.authVersion !== getAuthVersion(bases[index])) return
  setSiteAuthorization(config, index, detail.authorized)
  return index
}
