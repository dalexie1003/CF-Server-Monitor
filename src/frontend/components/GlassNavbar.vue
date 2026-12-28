<template>
  <nav class="glass-navbar" :aria-label="title">
    <div class="navbar-layout">
      <a class="navbar-brand" href="/#/" :title="title">
        <img v-if="resolvedOptions.logo_url && !logoFailed" :key="resolvedOptions.logo_url"
          :src="resolvedOptions.logo_url" alt="" :class="{ circle: resolvedOptions.logo_shape === 'circle' }"
          @error="logoFailed = true">
        <span>{{ title }}</span>
      </a>

      <div v-if="mode === 'dashboard'" class="navbar-tools">
        <div class="theme-toggle" role="group" :aria-label="trans.view">
          <button v-for="view in views" :key="view.key" class="theme-btn" type="button"
            :class="{ active: currentView === view.key }" :aria-pressed="currentView === view.key"
            :title="trans[view.label]" :aria-label="trans[view.label]" @click="emit('update:currentView', view.key)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="view.icon" /></svg>
          </button>
        </div>
        <button v-if="showPrice" type="button" class="navbar-currency" :title="trans.currencySwitch"
          :aria-label="trans.currencySwitch + ' · ' + currency" @click="emit('update:currency', currency === 'USD' ? 'CNY' : 'USD')">
          {{ currency }}
        </button>
      </div>

      <div class="navbar-actions">
        <div class="theme-toggle" role="group" :aria-label="trans.appearanceMode">
          <button v-for="item in THEME_MODES" :key="item.key" type="button" class="theme-btn"
            :class="{ active: currentTheme === item.key }" :aria-pressed="currentTheme === item.key"
            :title="trans[item.labelKey]" :aria-label="trans[item.labelKey]" @click="setTheme(item.key)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon" /></svg>
          </button>
        </div>
        <div ref="langPicker" class="navbar-lang">
          <button ref="langTrigger" type="button" class="admin-link-header navbar-lang-btn" aria-haspopup="menu"
            :aria-expanded="langMenuOpen" :aria-label="trans.language" :title="trans.language"
            :disabled="langSwitching" @click="toggleLangMenu" @keydown.down.prevent="openLangMenu">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" /><ellipse cx="12" cy="12" rx="4" ry="9.5" />
              <path d="M2.5 12h19" />
            </svg>
          </button>
          <div v-if="langMenuOpen" class="navbar-lang-menu" role="menu" :aria-label="trans.language"
            @keydown.down.prevent="moveLangFocus(1)" @keydown.up.prevent="moveLangFocus(-1)">
            <button v-for="lang in LANGUAGES" :key="lang.code" type="button" role="menuitemradio"
              :aria-checked="currentLang === lang.code" :class="{ active: currentLang === lang.code }"
              :lang="lang.code" :disabled="langSwitching" @click="selectLanguage(lang.code)">
              {{ lang.nativeLabel }}
              <svg v-if="currentLang === lang.code" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10" /></svg>
            </button>
          </div>
        </div>
        <ThemeConfigDrawer v-if="apiIndex >= 0" :api-index="apiIndex" />
        <a :href="adminHref" class="admin-link-header" :aria-label="trans.adminPanelEntry" :title="trans.adminPanelEntry">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2 3 6v5q0 7 9 11 9-4 9-11V6Z" /><path d="m8 12 3 3 5-6" />
          </svg>
        </a>
      </div>
    </div>
  </nav>
</template>

<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { THEME_MODES, useTheme } from '../composables/useTheme'
import { hasConfiguredApiBase } from '../utils/config'
import { ADMIN_ENTRY_URL } from '../router/adminEntryUrl'
import { DEFAULT_SITE_TITLE } from '../utils/constants'
import { currentLang, LANGUAGES, setLanguage, useTranslation } from '../utils/i18n'
import { resolveGlassThemeOptions } from '../utils/themeOptions'
import ThemeConfigDrawer from './ThemeConfigDrawer.vue'

const props = defineProps({
  apiIndex: { type: Number, default: 0 },
  title: { type: String, default: DEFAULT_SITE_TITLE },
  themeOptions: Object,
  mode: { type: String, default: 'dashboard' },
  currentView: { type: String, default: 'card' },
  currency: { type: String, default: 'CNY' },
  showPrice: Boolean
})
const emit = defineEmits(['update:currentView', 'update:currency'])
const trans = useTranslation()
const langPicker = ref(null)
const langTrigger = ref(null)
const langMenuOpen = ref(false)
const langSwitching = ref(false)
let restoreFocusOnDone = false

const openLangMenu = async () => {
  if (langSwitching.value) return
  langMenuOpen.value = true
  await nextTick()
  langPicker.value?.querySelector('[aria-checked="true"]')?.focus()
}
const toggleLangMenu = () => {
  if (langMenuOpen.value) langMenuOpen.value = false
  else openLangMenu()
}
const moveLangFocus = step => {
  const items = [...langPicker.value.querySelectorAll('[role="menuitemradio"]')]
  const index = items.indexOf(document.activeElement)
  items[(index + step + items.length) % items.length]?.focus()
}
const closeLangMenu = () => {
  langMenuOpen.value = false
  if (langSwitching.value) restoreFocusOnDone = true
  else nextTick(() => langTrigger.value?.focus())
}
const selectLanguage = async code => {
  if (langSwitching.value) return
  langSwitching.value = true
  try {
    await setLanguage(code)
  } finally {
    langSwitching.value = false
    if (langMenuOpen.value || restoreFocusOnDone) {
      restoreFocusOnDone = false
      langMenuOpen.value = false
      await nextTick()
      langTrigger.value?.focus()
    }
  }
}
const handleOutside = event => {
  if (!langPicker.value?.contains(event.target)) langMenuOpen.value = false
}
const handleEscape = event => {
  if (langMenuOpen.value && event.key === 'Escape') closeLangMenu()
}
onMounted(() => {
  document.addEventListener('click', handleOutside)
  document.addEventListener('focusin', handleOutside)
  window.addEventListener('keydown', handleEscape)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', handleOutside)
  document.removeEventListener('focusin', handleOutside)
  window.removeEventListener('keydown', handleEscape)
})

const { currentTheme, setTheme } = useTheme()
const activeOptions = inject('activeThemeOptions', null)
const resolvedOptions = computed(() => resolveGlassThemeOptions(props.themeOptions ?? activeOptions?.value))
const logoFailed = ref(false)
watch(() => resolvedOptions.value.logo_url, () => { logoFailed.value = false })
const adminHref = computed(() => hasConfiguredApiBase() ? '/#/admin' : ADMIN_ENTRY_URL)
const views = [
  { key: 'card', label: 'viewCard', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' },
  { key: 'compact', label: 'viewCompact', icon: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12' },
  { key: 'table', label: 'viewTable', icon: 'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11' }
]
</script>

<style scoped>
.glass-navbar {
  position: sticky;
  top: 10px;
  z-index: 50;
  margin-bottom: 16px;
  padding: 10px 14px;
  container-type: inline-size;
}
.navbar-layout, .navbar-brand, .navbar-tools, .navbar-actions {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 8px;
}
.navbar-layout { gap: 16px; }
.navbar-brand {
  flex: 1;
  font-size: 17px;
  font-weight: 650;
  color: var(--text-primary);
  letter-spacing: -0.02em;
  text-decoration: none;
}
.navbar-brand span { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.navbar-brand img { height: 32px; max-width: min(40%, 90px); object-fit: contain; }
.navbar-brand .circle { width: 32px; object-fit: cover; border-radius: 50%; }
.navbar-tools { flex: 0 1 auto; }
.navbar-actions, .theme-toggle { flex-shrink: 0; }
svg { flex: none; width: 17px; height: 17px; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; fill: none; }
.navbar-currency {
  height: 36px;
  background: var(--glass-bg-subtle);
  color: var(--accent-primary);
  border: 1px solid var(--glass-border);
  border-radius: var(--glass-radius-sm);
  padding: 0 10px;
  font-weight: 650;
  font-size: 12px;
  cursor: pointer;
}
.navbar-currency:hover { border-color: var(--accent-primary); }
.navbar-lang { position: relative; }
.navbar-lang-btn[aria-expanded=true] { background: var(--accent-primary-soft); color: var(--accent-primary); }
.navbar-lang-btn:disabled { cursor: progress; }
.navbar-lang-menu {
  position: absolute;
  inset: calc(100% + 8px) 0 auto auto;
  z-index: 1;
  width: 156px;
  max-height: calc(100dvh - 100px);
  overflow-y: auto;
  padding: 5px;
  border: 1px solid var(--glass-border);
  border-radius: var(--glass-radius-sm);
  background: var(--glass-bg-strong);
  box-shadow: var(--glass-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
}
.navbar-lang-menu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 14px;
  cursor: pointer;
  transition: background-color 150ms ease;
}
.navbar-lang-menu button:hover { background: var(--glass-bg-subtle); }
.navbar-lang-menu button.active { color: var(--accent-primary); background: var(--accent-primary-soft); }
@media (prefers-reduced-motion: reduce) {
  .navbar-lang-btn, .navbar-lang-menu button { transition: none; }
}
@media (max-width: 767px) {
  .glass-navbar { top: 6px; padding: 8px; margin-bottom: 12px; }
  .navbar-lang-menu button { min-height: 40px; }
}
@container (max-width: 540px) {
  .navbar-layout { gap: 8px; }
  .navbar-brand { font-size: 14px; gap: 5px; }
  .navbar-brand img { height: 26px; }
  .navbar-brand .circle { width: 26px; }
  .navbar-tools, .navbar-actions { gap: 4px; }
  .navbar-lang-menu { right: -36px; }
  .navbar-currency { padding: 0 6px; }
  .theme-btn { min-width: 27px; padding: 0 5px; }
}
@container (max-width: 440px) {
  .navbar-layout { flex-wrap: wrap; }
  .navbar-tools { order: 3; flex-basis: 100%; }
}
@container (max-width: 280px) {
  .navbar-brand { flex-basis: 100%; }
  .navbar-actions { margin-left: auto; }
}
</style>
