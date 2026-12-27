<template>
  <div class="terminal-header">
    <div class="terminal-title">{{ title }}</div>
    <div class="terminal-header-controls">
      <div class="lang-select-wrapper">
        <svg class="lang-select-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"></path>
          <path d="M2 12h20"></path>
        </svg>
        <select
          class="lang-select"
          :value="currentLang"
          :disabled="switching"
          :aria-label="t('language')"
          @change="handleLangSelect"
        >
          <option v-for="language in languages" :key="language.code" :value="language.code">
            {{ language.nativeLabel }}
          </option>
        </select>
        <svg class="lang-select-chevron" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </div>
      <div class="theme-toggle-wrapper">
        <div class="theme-toggle" role="group" :aria-label="t('appearanceMode')">
          <button
            v-for="mode in THEME_MODES" :key="mode.key" type="button" class="theme-btn"
            :class="{ active: currentTheme === mode.key }" :aria-pressed="currentTheme === mode.key"
            :aria-label="t(mode.labelKey)" :title="t(mode.labelKey)" @click="setTheme(mode.key)"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="mode.icon" />
            </svg>
          </button>
        </div>
      </div>
      <ThemeConfigButton v-if="!isAdminPage" />
      <a :href="isAdminPage ? '/#/' : adminHref" class="admin-link-header"
        :aria-label="linkLabel" :title="linkLabel">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path v-if="isAdminPage" d="M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" />
          <path v-else d="M12 2 3 6v5q0 7 9 11 9-4 9-11V6Zm-4 10 3 3 5-6" />
        </svg>
      </a>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { LANGUAGES, t, setLanguage, currentLang } from '../utils/i18n'
import { useTheme, THEME_MODES } from '../composables/useTheme'
import ThemeConfigButton from './ThemeConfigButton.vue'
import { DEFAULT_SITE_TITLE } from '../utils/constants'
import { hasConfiguredApiBase } from '../utils/config'

defineProps({
  title: {
    type: String,
    default: DEFAULT_SITE_TITLE
  }
})

const { currentTheme, setTheme } = useTheme()
const languages = LANGUAGES
const switching = ref(false)
const route = useRoute()
const isAdminPage = computed(() => route.path === '/admin')
const linkLabel = computed(() => t(isAdminPage.value ? 'dashboard' : 'adminPanelEntry'))
const adminHref = computed(() => hasConfiguredApiBase() ? '/#/admin' : '/admin#/admin')

const handleLangSelect = async (event) => {
  const lang = event.target.value
  if (lang === currentLang.value) return
  switching.value = true
  const changed = await setLanguage(lang)
  switching.value = false
  if (!changed) {
    event.target.value = currentLang.value
  }
}
</script>
