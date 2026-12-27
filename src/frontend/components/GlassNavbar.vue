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
        <label class="navbar-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></svg>
          <input ref="search" type="search" :value="searchQuery" :aria-label="trans.searchPlaceholder"
            :placeholder="trans.searchPlaceholder" aria-keyshortcuts="/"
            @input="emit('update:searchQuery', $event.target.value)" @keydown.esc.prevent.stop="clearSearch">
          <kbd v-if="!searchQuery">/</kbd>
        </label>
        <label class="navbar-sort" :title="trans[sortKeys[sortBy]]">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h12M4 11h8M4 16h4M17 10v10m-3-3 3 3 3-3" /></svg>
          <select :value="sortBy" :aria-label="trans[sortKeys[sortBy]]" @change="emit('update:sortBy', $event.target.value)">
            <option v-for="(label, key) in sortKeys" :key="key" :value="key">{{ trans[label] }}</option>
          </select>
        </label>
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
        <ThemeConfigDrawer :api-index="apiIndex" />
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
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import { THEME_MODES, useTheme } from '../composables/useTheme'
import { hasConfiguredApiBase } from '../utils/config'
import { ADMIN_ENTRY_URL } from '../router/adminEntryUrl'
import { DEFAULT_SITE_TITLE } from '../utils/constants'
import { useTranslation } from '../utils/i18n'
import { resolveGlassThemeOptions } from '../utils/themeOptions'
import ThemeConfigDrawer from './ThemeConfigDrawer.vue'

const props = defineProps({
  apiIndex: { type: Number, default: 0 },
  title: { type: String, default: DEFAULT_SITE_TITLE },
  themeOptions: Object,
  mode: { type: String, default: 'dashboard' },
  searchQuery: { type: String, default: '' },
  sortBy: { type: String, default: 'default' },
  currentView: { type: String, default: 'card' },
  currency: { type: String, default: 'CNY' },
  showPrice: Boolean
})
const emit = defineEmits(['update:searchQuery', 'update:sortBy', 'update:currentView', 'update:currency'])
const trans = useTranslation()
const { currentTheme, setTheme } = useTheme()
const activeOptions = inject('activeThemeOptions', null)
const resolvedOptions = computed(() => resolveGlassThemeOptions(props.themeOptions ?? activeOptions?.value))
const logoFailed = ref(false)
watch(() => resolvedOptions.value.logo_url, () => { logoFailed.value = false })
const adminHref = computed(() => hasConfiguredApiBase() ? '/#/admin' : ADMIN_ENTRY_URL)
const sortKeys = {
  default: 'sortDefault', name: 'sortName', cpu: 'sortCpu',
  ram: 'sortRam', speed: 'sortSpeed', expire: 'sortExpire'
}
const views = [
  { key: 'card', label: 'viewCard', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' },
  { key: 'compact', label: 'viewCompact', icon: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12' },
  { key: 'table', label: 'viewTable', icon: 'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11' }
]

const search = ref(null)
const clearSearch = () => {
  emit('update:searchQuery', '')
  search.value?.blur()
}
const focusSearch = event => {
  if (!search.value || event.key !== '/' || event.defaultPrevented || event.isComposing ||
    event.ctrlKey || event.metaKey || event.altKey || document.body.classList.contains('theme-config-open')) return
  if (event.target?.isContentEditable || event.target?.closest?.('input, textarea, select, [role="textbox"]')) return
  event.preventDefault()
  search.value.focus()
}
onMounted(() => window.addEventListener('keydown', focusSearch))
onUnmounted(() => window.removeEventListener('keydown', focusSearch))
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
.navbar-layout, .navbar-brand, .navbar-tools, .navbar-actions, .navbar-search, .navbar-sort {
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
.navbar-search, .navbar-sort, .navbar-currency {
  height: 36px;
  background: var(--glass-bg-subtle);
  color: var(--text-secondary);
  border: 1px solid var(--glass-border);
  border-radius: var(--glass-radius-sm);
  padding: 0 10px;
  font: inherit;
}
.navbar-search { flex: 0 1 clamp(160px, 18vw, 240px); width: clamp(160px, 18vw, 240px); }
.navbar-search:focus-within, .navbar-sort:focus-within, .navbar-currency:hover { border-color: var(--accent-primary); }
input, select {
  color: var(--text-primary);
  width: 100%;
  min-width: 0;
  height: 100%;
  border: 0;
  font: inherit;
  background: transparent;
  outline: none;
}
kbd { padding: 0 5px; border-radius: 5px; border: 1px solid var(--glass-border); }
.navbar-sort { position: relative; width: 140px; padding-right: 4px; }
.navbar-sort svg { display: none; }
select, .navbar-currency { cursor: pointer; }
.navbar-currency { color: var(--accent-primary); font-weight: 650; font-size: 12px; }
@media (max-width: 767px) {
  .glass-navbar { top: 6px; padding: 8px; margin-bottom: 12px; }
}
@container (max-width: 790px) {
  .navbar-layout { flex-wrap: wrap; gap: 8px; }
  .navbar-tools { order: 3; flex-basis: 100%; }
  .navbar-search { flex: 1 1 120px; width: auto; }
}
@container (max-width: 490px) {
  .navbar-brand { font-size: 14px; gap: 5px; }
  .navbar-brand img { height: 26px; }
  .navbar-brand .circle { width: 26px; }
  .navbar-tools, .navbar-actions, .navbar-search { gap: 4px; }
  .navbar-sort { flex: none; width: 32px; padding: 0; justify-content: center; }
  .navbar-sort svg { display: block; }
  .navbar-sort select { position: absolute; inset: 0; opacity: 0; }
  .navbar-search, .navbar-currency { padding: 0 6px; }
  .theme-btn { min-width: 27px; padding: 0 5px; }
  kbd { display: none; }
}
</style>
