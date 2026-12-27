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
import { computed, inject, ref, watch } from 'vue'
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
  currentView: { type: String, default: 'card' },
  currency: { type: String, default: 'CNY' },
  showPrice: Boolean
})
const emit = defineEmits(['update:currentView', 'update:currency'])
const trans = useTranslation()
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
@media (max-width: 767px) {
  .glass-navbar { top: 6px; padding: 8px; margin-bottom: 12px; }
}
@container (max-width: 540px) {
  .navbar-layout { gap: 8px; }
  .navbar-brand { font-size: 14px; gap: 5px; }
  .navbar-brand img { height: 26px; }
  .navbar-brand .circle { width: 26px; }
  .navbar-tools, .navbar-actions { gap: 4px; }
  .navbar-currency { padding: 0 6px; }
  .theme-btn { min-width: 27px; padding: 0 5px; }
}
@container (max-width: 440px) {
  .navbar-layout { flex-wrap: wrap; }
  .navbar-tools { order: 3; flex-basis: 100%; }
}
</style>
