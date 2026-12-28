<template>
  <div class="wallpaper-layer" aria-hidden="true" :style="{ '--wallpaper-position': options.bg_position }">
    <img
      v-if="isVideo && poster" :key="'poster:' + poster" class="wallpaper-media"
      :ref="syncMediaReady" :src="poster" alt="" @load="reveal" @error="conceal"
    >
    <video
      v-if="isVideo" :key="source" :ref="setVideoRef" class="wallpaper-media"
      :src="source" :poster="poster || undefined" muted loop playsinline
      :autoplay="visible" @loadeddata="reveal" @canplay="onCanPlay" @error="conceal"
    ></video>
    <img
      v-else-if="source" :key="'image:' + source" class="wallpaper-media"
      :ref="syncMediaReady" :src="source" alt="" @load="reveal" @error="conceal"
    >
    <div class="wallpaper-mask"></div>
  </div>
</template>

<script setup>
import { computed, inject, onMounted, onUnmounted, ref, shallowRef, watch, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import { getAdminRouteIndex, getServerRouteIndex } from '../utils/config'
import { getSiteConfig, isValidSiteConfig } from '../utils/siteConfig'
import { isVideoUrl, parseWallpaperUrls, resolveGlassThemeOptions } from '../utils/themeOptions'

const appConfig = inject('appConfig', {})
const route = useRoute()
const currentSite = () => {
  if (!route?.name) return appConfig
  if (route.name === 'Server') return getSiteConfig(appConfig, getServerRouteIndex(route.query))
  if (route.name === 'Admin') {
    const site = getSiteConfig(appConfig, getAdminRouteIndex(route.query))
    return isValidSiteConfig(site) ? site : null
  }
  return getSiteConfig(appConfig, 0)
}
const options = shallowRef(resolveGlassThemeOptions(currentSite()?.theme_options))
const updateOptions = event => { options.value = resolveGlassThemeOptions(event.detail) }
const media = window.matchMedia?.('(min-width: 768px)')
const desktop = ref(media?.matches ?? window.innerWidth >= 768)
const updateSize = () => { desktop.value = media?.matches ?? window.innerWidth >= 768 }
const poster = computed(() => isVideoUrl(options.value.bg_poster_url) ? '' : options.value.bg_poster_url)
const sources = computed(() => {
  const skipVideos = !desktop.value && options.value.mobile_disable_video_bg
  const site = currentSite()
  const candidates = [options.value.bg_desktop_urls, site?.custom_bg]
  if (!desktop.value) candidates.unshift(options.value.bg_mobile_urls, site?.custom_bg_mobile)
  for (const raw of candidates) {
    const urls = parseWallpaperUrls(raw).filter(url => !skipVideos || !isVideoUrl(url))
    if (urls.length) return urls
  }
  return skipVideos && poster.value ? [poster.value] : []
})

// 仅在有效列表或策略改变时重新选图，拖动材质滑块不会打断播放或重置计时。
const listKey = computed(() => sources.value.join('\n'))
const rotation = computed(() => options.value.bg_rotation_mode)
const index = ref(0)
watch([listKey, rotation], () => {
  index.value = rotation.value === 'random' ? Math.floor(Math.random() * sources.value.length) : 0
}, { immediate: true })
const minutes = computed(() => options.value.bg_rotation_minutes)
watchEffect(onCleanup => {
  if (rotation.value !== 'interval' || sources.value.length < 2) return
  const timer = setInterval(() => {
    index.value = (index.value + 1) % sources.value.length
  }, minutes.value * 60_000)
  onCleanup(() => clearInterval(timer))
})

const source = computed(() => sources.value[index.value] || '')
const isVideo = computed(() => isVideoUrl(source.value))
const video = ref(null)
const visible = ref(!document.hidden)
// 预加载资源在挂载时可能已经就绪，无需等待下一次加载事件。
const syncMediaReady = el => {
  if (!el) return
  if ((el.tagName === 'IMG' && el.complete && el.naturalWidth > 0) ||
      (el.tagName === 'VIDEO' && el.readyState >= 2)) {
    el.classList.add('ready')
  }
}
const setVideoRef = el => {
  video.value = el
  syncMediaReady(el)
}
const reveal = event => { event.currentTarget.classList.add('ready') }
const conceal = event => { event.currentTarget.classList.remove('ready') }
const playVideo = player => {
  player.play?.()?.catch(() => { /* 浏览器禁止自动播放时仍显示封面。 */ })
}
const onCanPlay = event => {
  reveal(event)
  if (visible.value) playVideo(event.currentTarget)
}
const updateVisibility = () => {
  visible.value = !document.hidden
  const player = video.value
  if (!player) return
  if (document.hidden) player.pause()
  else playVideo(player)
}

onMounted(() => {
  if (media?.addEventListener) media.addEventListener('change', updateSize)
  else window.addEventListener('resize', updateSize)
  window.addEventListener('theme-options-changed', updateOptions)
  document.addEventListener('visibilitychange', updateVisibility)
})
onUnmounted(() => {
  if (media?.removeEventListener) media.removeEventListener('change', updateSize)
  else window.removeEventListener('resize', updateSize)
  window.removeEventListener('theme-options-changed', updateOptions)
  document.removeEventListener('visibilitychange', updateVisibility)
})
</script>

<style scoped>
.wallpaper-layer,
.wallpaper-media,
.wallpaper-mask {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.wallpaper-layer {
  z-index: -1;
  overflow: hidden;
  background:
    radial-gradient(ellipse at 8% 0%, var(--accent-primary-soft), transparent 60%),
    radial-gradient(ellipse at 95% 80%, rgba(129, 140, 248, 0.16), transparent 58%),
    linear-gradient(135deg, var(--bg-primary), var(--bg-hover-solid));
}
.wallpaper-media {
  object-fit: cover;
  object-position: var(--wallpaper-position);
  opacity: 0;
  transition: opacity 600ms ease-out;
}
.wallpaper-media.ready { opacity: 1; }
.wallpaper-mask { background: rgba(4, 10, 24, var(--bg-mask-opacity)); }
:global(body.light .wallpaper-mask) { background: rgba(248, 250, 255, var(--bg-mask-opacity)); }
@media (prefers-reduced-motion: reduce) {
  .wallpaper-media { transition: none; }
}
</style>
