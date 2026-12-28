<template>
  <footer v-if="showFooterNote" class="footer status-bar">
    <span class="footer-note">{{ options.custom_footer_text }}</span>
  </footer>
</template>

<script setup>
import { computed, inject, onMounted, onUnmounted, shallowRef } from 'vue'
import { resolveGlassThemeOptions } from '../utils/themeOptions'

const config = inject('appConfig', {})
const activeThemeOptions = inject('activeThemeOptions', null)
const options = shallowRef(resolveGlassThemeOptions(activeThemeOptions?.value ?? config.theme_options))
const showFooterNote = computed(() => !options.value.hide_extra_footer && Boolean(options.value.custom_footer_text))
const updateOptions = event => { options.value = resolveGlassThemeOptions(event.detail) }
onMounted(() => window.addEventListener('theme-options-changed', updateOptions))
onUnmounted(() => window.removeEventListener('theme-options-changed', updateOptions))
</script>

<style scoped>
.footer-note { overflow-wrap: anywhere; min-width: 0; }
</style>
