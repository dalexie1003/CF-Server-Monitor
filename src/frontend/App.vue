<template>
  <div class="app-root">
    <WallpaperLayer />
    <router-view v-slot="{ Component, route }">
      <component :is="Component" :key="route.name === 'Server'
        ? JSON.stringify([route.params.id, { apiIndex: route.query.apiIndex }]) : route.name" />
    </router-view>
  </div>
</template>

<script setup>
import { inject, onBeforeMount, onUnmounted, provide, shallowRef } from 'vue'
import WallpaperLayer from './components/WallpaperLayer.vue'
import { useTheme } from './composables/useTheme'
import { getApiBases } from './utils/config'
import { authStorageChange, bumpAllAuthVersions, bumpAuthVersion } from './utils/http'
import { applyAuthChange, setSiteAuthorization } from './utils/siteConfig'
import { applyGlassThemeOptions, resolveGlassThemeOptions, syncGlassThemeAccent } from './utils/themeOptions'

const config = inject('appConfig', {})
const activeOptions = shallowRef(resolveGlassThemeOptions(config.theme_options))
provide('activeThemeOptions', activeOptions)

const updateOptions = event => {
  activeOptions.value = applyGlassThemeOptions(event.detail)
}

const { onThemeChange } = useTheme()
const unsubscribe = onThemeChange(syncGlassThemeAccent)
const updateAuth = event => applyAuthChange(config, event.detail)
const invalidateAuth = event => {
  const bases = getApiBases()
  if (event.key === null) {
    bumpAllAuthVersions()
    bases.forEach((_, index) => setSiteAuthorization(config, index, false))
    return
  }
  const change = authStorageChange(event)
  if (!change) return
  bumpAuthVersion(change.baseUrl)
  if (change.revoked) setSiteAuthorization(config, bases.indexOf(change.baseUrl), false)
}
// 先于子组件监听，确保跨标签页复核请求使用新的认证版本。
onBeforeMount(() => {
  window.addEventListener('storage', invalidateAuth)
  window.addEventListener('cfsm-auth-changed', updateAuth)
  window.addEventListener('theme-options-changed', updateOptions)
})
onUnmounted(() => {
  window.removeEventListener('storage', invalidateAuth)
  window.removeEventListener('cfsm-auth-changed', updateAuth)
  window.removeEventListener('theme-options-changed', updateOptions)
  unsubscribe()
})
</script>
