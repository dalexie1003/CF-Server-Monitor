<template>
  <button v-if="admin" ref="trigger" type="button" class="admin-link-header theme-config-btn" aria-haspopup="dialog"
    :aria-label="trans.themeSettingsTitle" :title="trans.themeSettingsTitle" :aria-expanded="open" @click="showDrawer">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"
      stroke-width="1.8" aria-hidden="true">
      <path d="M3 7h4m6 0h8M3 17h8m6 0h4" /><circle cx="10" cy="7" r="3" /><circle cx="14" cy="17" r="3" />
    </svg>
  </button>
  <Teleport to="body">
    <Transition name="theme-config">
      <div v-if="open" class="theme-config-overlay" @click.self="cancel">
        <div ref="panel" class="theme-config-drawer" role="dialog" aria-modal="true"
          :aria-label="trans.themeSettingsTitle" tabindex="-1" @keydown.tab="trapFocus">
          <header>
            <div class="drawer-heading">
              <h2>{{ trans.themeSettingsTitle }}</h2>
              <button type="button" class="admin-link-header" :disabled="saving" :aria-label="trans.close" @click="cancel">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="m6 6 12 12M6 18 18 6" />
                </svg>
              </button>
            </div>
          </header>

          <div class="drawer-body">
            <fieldset :disabled="saving">
              <section>
                <label class="drawer-row">
                  <h3>{{ trans.themeSectionLanguage }}</h3>
                  <select class="form-select" :value="currentLang" :disabled="switching" @change="changeLanguage">
                    <option v-for="lang in LANGUAGES" :key="lang.code" :value="lang.code">{{ lang.nativeLabel }}</option>
                  </select>
                </label>
              </section>
              <section>
                <h3>{{ trans.themeSectionAppearance }}</h3>
                <label class="drawer-row">
                  {{ trans.appearanceMode }}
                  <select v-model="draft.appearance_mode" class="form-select">
                    <option v-for="item in THEME_MODES" :key="item.key" :value="item.key">{{ trans[item.labelKey] }}</option>
                  </select>
                </label>
                <div class="drawer-row">
                  <span>{{ trans.accentColor }}</span>
                  <div class="swatches" role="group" :aria-label="trans.accentColor">
                    <button v-for="preset in ACCENT_PRESETS" :key="preset.key" type="button"
                      :style="{ '--swatch': preset[resolvedTheme].primary, '--swatch-fg': preset[resolvedTheme].onAccent }"
                      :title="trans[preset.labelKey]"
                      :aria-label="trans[preset.labelKey]" :aria-pressed="draft.accent_color === preset.key"
                      @click="draft.accent_color = preset.key">
                      <svg v-if="draft.accent_color === preset.key" width="14" height="14" viewBox="0 0 16 16"
                        fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                        <path d="m3 8 3 3 7-7" />
                      </svg>
                    </button>
                  </div>
                </div>
                <label v-for="range in ranges" :key="range.key" class="drawer-field">
                  <span class="drawer-row">
                    {{ trans[range.label] }}
                    <output>{{ range.unit ? draft[range.key] + range.unit : Math.round(draft[range.key] * 100) + '%' }}</output>
                  </span>
                  <input v-model.number="draft[range.key]" type="range" :min="range.min" :max="range.max" :step="range.step">
                </label>
              </section>

              <section>
                <h3>{{ trans.themeSectionWallpaper }}</h3>
                <label v-for="(label, key) in wallpaperFields" :key="key" class="drawer-field">
                  {{ trans[label] }}
                  <textarea v-model="draft[key]" class="form-textarea" rows="3" spellcheck="false" :placeholder="trans.bgUrlsPlaceholder"></textarea>
                </label>
                <label class="drawer-row">
                  {{ trans.bgRotationModeLabel }}
                  <select v-model="draft.bg_rotation_mode" class="form-select">
                    <option value="fixed">{{ trans.bgRotationFixed }}</option>
                    <option value="random">{{ trans.bgRotationRandom }}</option>
                    <option value="interval">{{ trans.bgRotationInterval }}</option>
                  </select>
                </label>
                <label v-if="draft.bg_rotation_mode === 'interval'" class="drawer-row">
                  {{ trans.bgRotationMinutesLabel }}
                  <input v-model.number="draft.bg_rotation_minutes" class="form-input" type="number" min="1" max="1440" step="1">
                </label>
                <label class="drawer-field">
                  {{ trans.bgPosterUrlLabel }}
                  <input v-model="draft.bg_poster_url" class="form-input" inputmode="url" spellcheck="false">
                </label>
                <label class="drawer-row">
                  {{ trans.bgPositionLabel }}
                  <select v-model="draft.bg_position" class="form-select">
                    <option value="center">{{ trans.bgPositionCenter }}</option>
                    <option value="top">{{ trans.bgPositionTop }}</option>
                  </select>
                </label>
                <label class="drawer-row">
                  {{ trans.mobileDisableVideoBgLabel }}
                  <input v-model="draft.mobile_disable_video_bg" type="checkbox" role="switch">
                </label>
                <label class="drawer-field">
                  {{ trans.logoUrlLabel }}
                  <input v-model="draft.logo_url" class="form-input" inputmode="url" spellcheck="false">
                </label>
                <label class="drawer-row">
                  {{ trans.logoShapeLabel }}
                  <select v-model="draft.logo_shape" class="form-select">
                    <option value="original">{{ trans.logoShapeOriginal }}</option>
                    <option value="circle">{{ trans.logoShapeCircle }}</option>
                  </select>
                </label>
              </section>

              <section>
                <h3>{{ trans.themeSectionLayout }}</h3>
                <label v-for="(label, key) in viewFields" :key="key" class="drawer-row">
                  {{ trans[label] }}
                  <select v-model="draft[key]" class="form-select">
                    <option value="card">{{ trans.viewCard }}</option>
                    <option value="compact">{{ trans.viewCompact }}</option>
                    <option value="table">{{ trans.viewTable }}</option>
                  </select>
                </label>
                <label class="drawer-row">
                  {{ trans.showOverviewLabel }}
                  <input v-model="draft.show_overview" type="checkbox" role="switch">
                </label>
                <div class="overview-items">
                  <label v-for="(label, key) in overviewFields" :key="key" class="drawer-row">
                    {{ trans[label] }}
                    <input v-model="draft[key]" type="checkbox" role="switch" :disabled="!draft.show_overview">
                  </label>
                </div>
                <label class="drawer-row">
                  {{ trans.defaultCurrencyLabel }}
                  <select v-model="draft.default_currency" class="form-select">
                    <option value="CNY">CNY</option>
                    <option value="USD">USD</option>
                  </select>
                </label>
                <label class="drawer-row">
                  {{ trans.threeNetPanelCount }}
                  <input v-model.number="draft.three_net_panel_count" class="form-input" type="number" min="0" max="8" step="1">
                </label>
              </section>

              <section>
                <h3>{{ trans.themeSectionFooter }}</h3>
                <label class="drawer-row">
                  {{ trans.hideExtraFooterLabel }}
                  <input v-model="draft.hide_extra_footer" type="checkbox" role="switch">
                </label>
                <label class="drawer-field">
                  {{ trans.customFooterTextLabel }}
                  <input v-model="draft.custom_footer_text" class="form-input" :placeholder="trans.customFooterPlaceholder">
                </label>
              </section>
            </fieldset>
          </div>

          <footer>
            <p v-if="error" class="drawer-error" role="alert">{{ error }}</p>
            <div class="drawer-actions">
              <button type="button" class="btn" :disabled="saving" @click="reset">{{ trans.themeConfigReset }}</button>
              <button type="button" class="btn" :disabled="saving" @click="cancel">{{ trans.cancel }}</button>
              <button type="button" class="btn btn-primary" :disabled="saving || switching" @click="save">
                {{ saving ? trans.saving : trans.save }}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </Transition>
    <p v-if="saved" class="drawer-toast" role="status">{{ trans.themeSavedSuccess }}</p>
    <p v-if="loginRequired" class="drawer-toast" role="alert">{{ trans.themeConfigLoginRequired }}</p>
  </Teleport>
</template>

<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { applyDefaultTheme, THEME_MODES, useTheme } from '../composables/useTheme'
import { STORAGE } from '../utils/constants'
import { getApiBases } from '../utils/config'
import { normalizeDashboardView } from '../utils/displayMode'
import { authStorageChange, getAuthVersion, http, notifyAuthChanged } from '../utils/http'
import { applyAuthChange, applySiteConfig, getSiteConfig, setSiteAuthorization } from '../utils/siteConfig'
import { currentLang, LANGUAGES, setLanguage, useTranslation } from '../utils/i18n'
import { ACCENT_PRESETS, applyGlassThemeOptions, DEFAULT_GLASS_THEME_OPTIONS, mergeGlassThemeOptions, resolveGlassThemeOptions } from '../utils/themeOptions'
import { fetchTurnstileConfigByIndex, isTurnstileValueEnabled, reloadForTurnstile } from '../utils/turnstile'

const props = defineProps({ apiIndex: { type: Number, default: 0 } })
const trans = useTranslation()
const appConfig = inject('appConfig', {})
const getTargetConfig = () => {
  const target = getSiteConfig(appConfig, props.apiIndex)
  return target?.authorization === true && !target.config_unavailable ? target : null
}
const hasAdminSession = () => getTargetConfig() !== null
const { currentTheme, resolvedTheme, previewTheme, setTheme } = useTheme()
const ranges = [
  { key: 'main_width', label: 'mainWidthLabel', min: 70, max: 100, step: 1, unit: 'vw' },
  { key: 'blur_value', label: 'blurValueLabel', min: 0, max: 24, step: 1, unit: 'px' },
  { key: 'light_surface_alpha', label: 'lightSurfaceAlphaLabel', min: 0.15, max: 0.95, step: 0.01 },
  { key: 'dark_surface_alpha', label: 'darkSurfaceAlphaLabel', min: 0.15, max: 0.95, step: 0.01 },
  { key: 'bg_mask_opacity', label: 'bgMaskOpacityLabel', min: 0, max: 0.6, step: 0.01 }
]
const wallpaperFields = { bg_desktop_urls: 'bgDesktopUrlsLabel', bg_mobile_urls: 'bgMobileUrlsLabel' }
const viewFields = { desktop_default_view: 'desktopDefaultViewLabel', mobile_default_view: 'mobileDefaultViewLabel' }
const overviewFields = {
  show_overview_online: 'overviewOnline', show_overview_speed: 'overviewSpeed',
  show_overview_traffic: 'overviewTraffic', show_overview_value: 'overviewValue'
}
const trigger = ref(null)
const panel = ref(null)
const open = ref(false)
const admin = ref(hasAdminSession())
const draft = ref({})
const saving = ref(false)
const switching = ref(false)
const saveError = ref('')
const saved = ref(false)
const loginRequired = ref(false)
const error = computed(() => loginRequired.value ? trans.value.themeConfigLoginRequired : saveError.value)
let unmounted = false
let verifySequence = 0
let draftVersion = 0
let previousOptions
let previousTheme
let initialAppearanceMode
let previousLanguage
let languagePreference
let toastTimer

const publish = options => {
  applyGlassThemeOptions(options)
  window.dispatchEvent(new CustomEvent('theme-options-changed', { detail: options }))
}

watch(draft, options => {
  if (!open.value) return
  saveError.value = ''
  publish(options)
}, { deep: true, flush: 'sync' })
watch(() => draft.value.appearance_mode, mode => {
  if (open.value) previewTheme(mode)
}, { flush: 'sync' })
watch(() => props.apiIndex, () => {
  verifySequence++
  if (open.value) rollback()
  saved.value = loginRequired.value = false
  admin.value = hasAdminSession()
}, { flush: 'sync' })

const handleEscape = event => {
  if (event.key === 'Escape' && !event.isComposing) cancel()
}
const handleStorage = async event => {
  const targetApiIndex = props.apiIndex
  const baseUrl = getApiBases()[targetApiIndex]
  if (!Number.isInteger(targetApiIndex) || !baseUrl) return
  const change = authStorageChange(event)
  if (event.key !== null && change?.baseUrl !== baseUrl) return
  const revoked = event.key === null || change.revoked
  if (revoked) {
    setSiteAuthorization(appConfig, targetApiIndex, false)
    admin.value = false
    if (open.value) rollback()
  }
  const sequence = ++verifySequence
  const version = getAuthVersion(baseUrl)
  const isCurrent = () => !unmounted && sequence === verifySequence &&
    props.apiIndex === targetApiIndex && version === getAuthVersion(baseUrl)
  const result = await fetchTurnstileConfigByIndex(targetApiIndex, isCurrent, { broadcastAuthSync: false })
  if (!isCurrent()) return
  applySiteConfig(appConfig, targetApiIndex, result.error ? null : result.data, result)
  admin.value = hasAdminSession()
  if (admin.value) loginRequired.value = false
  if (!admin.value && open.value) rollback()
  if (!revoked && !admin.value && result.data?.authorization === false) {
    notifyAuthChanged(baseUrl, false, version, result.requestSeq)
  }
}

const showDrawer = async () => {
  if (open.value || switching.value || saving.value) return
  admin.value = hasAdminSession()
  const target = getTargetConfig()
  if (!admin.value || !target) return
  previousOptions = target.theme_options
  previousTheme = currentTheme.value
  previousLanguage = currentLang.value
  languagePreference = localStorage.getItem(STORAGE.LANGUAGE_PREFERENCE)
  const initial = resolveGlassThemeOptions(target.theme_options)
  if (target.theme_options?.desktop_default_view == null) {
    initial.desktop_default_view = normalizeDashboardView(target.display_mode)
  }
  const mode = target.theme_options?.appearance_mode
  if (typeof mode !== 'string' || !['auto', 'dark', 'light'].includes(mode.trim().toLowerCase())) {
    initial.appearance_mode = target.preferred_theme || 'auto'
  }
  initialAppearanceMode = initial.appearance_mode
  draft.value = initial
  saveError.value = ''
  saved.value = false
  loginRequired.value = false
  open.value = true
  document.body.classList.add('theme-config-open')
  window.addEventListener('keydown', handleEscape)
  await nextTick()
  panel.value?.focus()
}

const trapFocus = event => {
  const focusable = panel.value.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled')
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (!first || (event.shiftKey && [first, panel.value].includes(event.target)) || (!event.shiftKey && event.target === last)) {
    event.preventDefault()
    const target = event.shiftKey ? last : first
    target?.focus()
  }
}

const dismiss = () => {
  draftVersion++
  saving.value = false
  open.value = false
  document.body.classList.remove('theme-config-open')
  window.removeEventListener('keydown', handleEscape)
  trigger.value?.focus()
}

const restoreLanguage = async () => {
  if (currentLang.value !== previousLanguage) await setLanguage(previousLanguage)
  if (languagePreference === null) localStorage.removeItem(STORAGE.LANGUAGE_PREFERENCE)
  else localStorage.setItem(STORAGE.LANGUAGE_PREFERENCE, languagePreference)
}
const changeLanguage = async event => {
  switching.value = true
  try {
    if (!await setLanguage(event.target.value)) event.target.value = currentLang.value
    if (!open.value) await restoreLanguage()
  } finally {
    switching.value = false
  }
}

const rollback = () => {
  if (!open.value) return
  dismiss()
  previewTheme(previousTheme)
  publish(previousOptions)
  if (!switching.value && localStorage.getItem(STORAGE.LANGUAGE_PREFERENCE) !== languagePreference) restoreLanguage()
}
const cancel = () => {
  if (!saving.value && open.value) rollback()
}
const reset = () => {
  const target = getTargetConfig()
  if (!open.value || !target) return
  draft.value = mergeGlassThemeOptions(target.theme_options, DEFAULT_GLASS_THEME_OPTIONS)
  if (currentTheme.value !== draft.value.appearance_mode) previewTheme(draft.value.appearance_mode)
}

const handleUnauthorized = (targetApiIndex, targetBaseUrl, requestAuthVersion) => {
  if (unmounted || props.apiIndex !== targetApiIndex || getApiBases()[targetApiIndex] !== targetBaseUrl ||
    requestAuthVersion !== getAuthVersion(targetBaseUrl)) return
  setSiteAuthorization(appConfig, targetApiIndex, false)
  admin.value = hasAdminSession()
  rollback()
  if (loginRequired.value) return
  saveError.value = ''
  saved.value = false
  loginRequired.value = true
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { loginRequired.value = false }, 3000)
}

const handleAuthChange = event => {
  if (applyAuthChange(appConfig, event.detail) !== props.apiIndex) return
  admin.value = hasAdminSession()
  if (admin.value) {
    loginRequired.value = false
    return
  }
  // 同站撤权优先于尚未返回的跨标签页复核，防止旧配置重新授权。
  const site = getSiteConfig(appConfig, props.apiIndex)
  if (event.detail.authorized === false && site && !site.config_unavailable) verifySequence++
  if (open.value) {
    handleUnauthorized(props.apiIndex, getApiBases()[props.apiIndex], event.detail.authVersion)
  }
}

const save = async () => {
  if (unmounted || saving.value || switching.value) return
  const targetApiIndex = props.apiIndex
  const targetBaseUrl = getApiBases()[targetApiIndex]
  const target = getTargetConfig()
  const requestAuthVersion = getAuthVersion(targetBaseUrl)
  if (!hasAdminSession() || !target || !targetBaseUrl) {
    handleUnauthorized(targetApiIndex, targetBaseUrl, requestAuthVersion)
    return
  }
  if (!open.value) return
  const version = draftVersion
  const sameDraft = () => !unmounted && draftVersion === version && props.apiIndex === targetApiIndex
  const isCurrent = () => sameDraft() && requestAuthVersion === getAuthVersion(targetBaseUrl)
  saving.value = true
  saveError.value = ''
  try {
    const mergedPayload = mergeGlassThemeOptions(target.theme_options, draft.value)
    const result = await http.postByIndex('/api/theme_options', { theme_options: mergedPayload }, targetApiIndex, {
      autoRedirect: false, isCurrent
    })
    // 撤权会回滚并废弃草稿。普通跨标签页复核不应丢弃已被服务端确认的保存。
    if (!sameDraft()) return
    const success = !result.error && result.data?.success === true
    if (!isCurrent() && !(success && hasAdminSession())) return
    if (result.status === 401 || !hasAdminSession()) {
      handleUnauthorized(targetApiIndex, targetBaseUrl, requestAuthVersion)
      return
    }
    if (!success) {
      if (result.status === 403 && isTurnstileValueEnabled(target.turnstile_enabled)) {
        if (!reloadForTurnstile()) saveError.value = [trans.value.verificationFailed, trans.value.refreshToRetry].join(' ')
        return
      }
      saveError.value = trans.value.saveFailed + (result.error || '')
      return
    }
    verifySequence++
    const savedOptions = mergeGlassThemeOptions(mergedPayload, { ...mergedPayload, ...result.data?.theme_options })
    target.theme_options = savedOptions
    if (targetApiIndex === 0) appConfig.theme_options = savedOptions
    // 先同步管理员明确改动的偏好，避免初始化时短暂切回旧模式。
    if (savedOptions.appearance_mode !== initialAppearanceMode) {
      setTheme(savedOptions.appearance_mode)
    }
    applyDefaultTheme(savedOptions.appearance_mode)
    publish(savedOptions)
    dismiss()
    saved.value = true
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { saved.value = false }, 3000)
  } catch {
    if (isCurrent()) saveError.value = trans.value.saveFailedUnknown
  } finally {
    if (!unmounted && draftVersion === version) saving.value = false
  }
}

onMounted(() => {
  window.addEventListener('storage', handleStorage)
  window.addEventListener('cfsm-auth-changed', handleAuthChange)
})

onBeforeUnmount(() => {
  unmounted = true
  window.removeEventListener('storage', handleStorage)
  window.removeEventListener('cfsm-auth-changed', handleAuthChange)
  if (open.value) rollback()
  clearTimeout(toastTimer)
})
</script>

<style scoped>
.theme-config-overlay {
  position: fixed;
  inset: 0;
  z-index: 11000;
  display: flex;
  justify-content: flex-end;
  background: rgba(3, 10, 24, 0.24);
}
.theme-config-drawer, .drawer-toast {
  background: var(--glass-bg-strong);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
  color: var(--text-primary);
}
.theme-config-drawer {
  width: min(432px, 100%);
  display: flex;
  flex-direction: column;
  border-width: 0 0 0 1px;
  outline: none;
  box-shadow: -12px 0 60px rgba(0, 0, 0, 0.18);
}
header, footer { padding: 16px 20px; }
header { padding-top: max(16px, env(safe-area-inset-top)); border-bottom: 1px solid var(--glass-border); }
footer { padding-bottom: max(16px, env(safe-area-inset-bottom)); border-top: 1px solid var(--glass-border); }
h2 { font-size: 18px; font-weight: 650; }
h3 { font-size: 14px; color: var(--accent-primary); }
.drawer-body { overflow-y: auto; overscroll-behavior: contain; flex: 1; padding: 0 20px; }
fieldset { border: 0; min-width: 0; }
section, .overview-items, .drawer-field { display: grid; gap: 14px; }
section { padding-block: 18px; }
section + section { border-top: 1px solid var(--glass-border); }
.drawer-heading, .drawer-row, .swatches, .drawer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.drawer-field { gap: 7px; }
.drawer-row { flex-wrap: wrap; }
.drawer-row select { width: auto; max-width: 100%; }
.drawer-row input[type=number] { width: 88px; }
.drawer-field textarea { resize: vertical; min-height: 66px; }
output { color: var(--accent-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
input[type=range] { width: 100%; accent-color: var(--accent-primary); cursor: pointer; }
input[role=switch] {
  appearance: none;
  width: 36px;
  height: 21px;
  border-radius: 16px;
  background: var(--semantic-muted);
  padding: 3px;
  cursor: pointer;
}
input[role=switch]::before {
  content: "";
  display: block;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: white;
  box-shadow: 0 1px 3px #0003;
  transition: transform 0.16s;
}
input[role=switch]:checked { background: var(--accent-primary); }
input[role=switch]:checked::before { transform: translateX(15px); background: var(--on-accent); }
input[role=switch]:disabled { opacity: 0.5; cursor: default; }
.overview-items { padding-left: 14px; border-left: 2px solid var(--glass-border); color: var(--text-secondary); }
.swatches { gap: 8px; flex-wrap: wrap; }
.swatches button {
  width: 24px;
  height: 24px;
  background: var(--swatch);
  color: var(--swatch-fg);
  box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.35);
  display: grid;
  place-items: center;
  border: none;
  border-radius: 50%;
  cursor: pointer;
}
.swatches [aria-pressed=true] { outline: 2px solid var(--swatch); outline-offset: 2px; }
.drawer-error { color: var(--semantic-red); margin-bottom: 10px; }
.drawer-actions { justify-content: end; flex-wrap: wrap; }
.drawer-actions button:first-child { margin-right: auto; }
.drawer-toast {
  position: fixed;
  z-index: 11001;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  border-radius: var(--glass-radius-sm);
  padding: 12px 18px;
  width: max-content;
  max-width: 90vw;
}
.theme-config-enter-active, .theme-config-leave-active { transition: opacity 220ms ease; }
.theme-config-enter-active .theme-config-drawer,
.theme-config-leave-active .theme-config-drawer { transition: transform 220ms ease; }
.theme-config-enter-from, .theme-config-leave-to { opacity: 0; }
.theme-config-enter-from .theme-config-drawer,
.theme-config-leave-to .theme-config-drawer { transform: translateX(100%); }
@media (prefers-reduced-motion: reduce) {
  .theme-config-overlay, .theme-config-overlay .theme-config-drawer { transition: none; }
}
@media (max-width: 440px) {
  .drawer-actions { gap: 6px; }
  .drawer-actions .btn { padding: 9px 8px; }
  .drawer-row select { max-width: 60%; }
}
</style>
