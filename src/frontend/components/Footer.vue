<template>
  <footer class="footer status-bar">
    <span v-if="!options.hide_extra_footer && options.custom_footer_text" class="footer-note">
      {{ options.custom_footer_text }}
    </span>
    <span class="footer-credit">
      Powered by <a href="https://github.com/huilang-me/CF-Server-Monitor/" target="_blank" rel="noopener noreferrer" :title="versionTitle">CF Server Monitor</a>
      <span v-if="hasWorkersUpdate" class="footer-version" :aria-label="updateTitle" tabindex="0">
        <span class="version-update-dot" aria-hidden="true"></span>
        <span class="version-update-tooltip" role="tooltip">{{ updateTitle }}</span>
      </span>
    </span>
  </footer>
</template>

<script setup>
import { computed, inject, onMounted, onUnmounted, shallowRef } from 'vue'
import { LAST_WORKERS_VERSION, VERSION } from '../utils/api'
import { useTranslation } from '../utils/i18n'
import { resolveGlassThemeOptions } from '../utils/themeOptions'

const trans = useTranslation()
const config = inject('appConfig', {})
const options = shallowRef(resolveGlassThemeOptions(config.theme_options))
const updateOptions = event => { options.value = resolveGlassThemeOptions(event.detail) }
onMounted(() => window.addEventListener('theme-options-changed', updateOptions))
onUnmounted(() => window.removeEventListener('theme-options-changed', updateOptions))

const versionTitle = computed(() => `CF Server Monitor V${VERSION.value}`)
const latest = computed(() => String(LAST_WORKERS_VERSION.value || '').trim())
const hasWorkersUpdate = computed(() => latest.value && VERSION.value && latest.value !== VERSION.value)
const updateTitle = computed(() => `${trans.value.workersUpdateAvailable} V${latest.value}`)
</script>

<style scoped>
.footer-note { overflow-wrap: anywhere; min-width: 0; }
.footer-credit { margin-inline: auto; }
.footer-note + .footer-credit { margin-inline: auto 0; }
.footer-version { margin-inline-start: 5px; padding: 3px; }
.version-update-tooltip { left: auto; right: 0; max-width: min(250px, 75vw); white-space: normal; width: max-content; }
</style>
