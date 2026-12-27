<template>
  <div class="app-root">
    <WallpaperLayer />
    <router-view />
  </div>
</template>

<script setup>
import { inject, onMounted, onUnmounted, provide, shallowRef } from 'vue'
import WallpaperLayer from './components/WallpaperLayer.vue'
import { useTheme } from './composables/useTheme'
import { applyGlassThemeOptions, resolveGlassThemeOptions, syncGlassThemeAccent } from './utils/themeOptions'

const config = inject('appConfig', {})
const activeOptions = shallowRef(resolveGlassThemeOptions(config.theme_options))
provide('activeThemeOptions', activeOptions)

const updateOptions = event => {
  activeOptions.value = applyGlassThemeOptions(event.detail)
}

const { onThemeChange } = useTheme()
const unsubscribe = onThemeChange(syncGlassThemeAccent)
onMounted(() => window.addEventListener('theme-options-changed', updateOptions))
onUnmounted(() => {
  window.removeEventListener('theme-options-changed', updateOptions)
  unsubscribe()
})
</script>
