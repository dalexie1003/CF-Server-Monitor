import { ref } from 'vue'
import {
  clearTurnstileToken,
  fetchTurnstileConfigByIndex,
  getTurnstileToken,
  hasSharedTurnstileVerified,
  isTurnstileValueEnabled,
  loadTurnstileScript,
  setTurnstileToken
} from '../../../utils/turnstile'

export function useTurnstile() {
  const turnstileEnabled = ref(false)
  const turnstileLoginEnabled = ref(false)
  const turnstileSiteKey = ref('')
  const turnstileToken = ref('')
  const turnstileVerified = ref(false)
  let widgetId = null
  let renderGeneration = 0
  let configRequestVersion = 0

  const removeTurnstile = (containerSelector) => {
    renderGeneration++
    if (typeof window !== 'undefined' && window.turnstile && widgetId != null) {
      try {
        window.turnstile.remove(widgetId)
      } catch (e) {
        // Ignore stale widget ids and clear the container below.
      }
    }
    widgetId = null

    if (typeof document === 'undefined') return
    const container = document.querySelector(containerSelector)
    if (container) container.innerHTML = ''
  }

  const renderTurnstile = (containerSelector, siteKey, callbacks = {}) => {
    if (typeof window !== 'undefined' && window.turnstile) {
      removeTurnstile(containerSelector)
      const gen = ++renderGeneration
      widgetId = window.turnstile.render(containerSelector, {
        sitekey: siteKey,
        callback: (token) => {
          if (gen !== renderGeneration) return
          turnstileToken.value = token
          setTurnstileToken(token)
          callbacks.onSuccess?.(token)
        },
        'error-callback': () => {
          if (gen !== renderGeneration) return
          turnstileToken.value = ''
          clearTurnstileToken()
          callbacks.onError?.()
        },
        'expired-callback': () => {
          if (gen !== renderGeneration) return
          turnstileToken.value = ''
          clearTurnstileToken()
          callbacks.onExpired?.()
        }
      })
    }
  }

  const resetTurnstile = (containerSelector) => {
    if (typeof window !== 'undefined' && window.turnstile) {
      window.turnstile.reset(widgetId ?? containerSelector)
    }
  }

  const applyTurnstileConfig = async (config) => {
    if (!config) return false

    turnstileEnabled.value = isTurnstileValueEnabled(config.turnstile_enabled)
    turnstileLoginEnabled.value = isTurnstileValueEnabled(config.turnstile_login_enabled)

    const requiresTurnstile = turnstileEnabled.value || turnstileLoginEnabled.value
    turnstileSiteKey.value = requiresTurnstile ? (config.turnstile_site_key || '') : ''
    turnstileVerified.value = turnstileEnabled.value && (config.verified === true || hasSharedTurnstileVerified())

    if (turnstileSiteKey.value && (turnstileLoginEnabled.value || (turnstileEnabled.value && !turnstileVerified.value))) {
      await loadTurnstileScript()
      return true
    }
    return false
  }

  const loadTurnstileConfig = async (selectedApiIndex, loginError, configResult) => {
    const version = ++configRequestVersion
    try {
      turnstileEnabled.value = false
      turnstileLoginEnabled.value = false
      turnstileSiteKey.value = ''
      turnstileToken.value = getTurnstileToken()
      turnstileVerified.value = false
      if (loginError) loginError.value = ''
      removeTurnstile('#admin-turnstile-container')

      const result = configResult ?? await fetchTurnstileConfigByIndex(selectedApiIndex)
      if (version !== configRequestVersion) return false
      if (!result.error) {
        await applyTurnstileConfig(result.data)
      }
      if (version !== configRequestVersion) return false
      turnstileToken.value = getTurnstileToken()
      const config = result.data
      return !result.error && !!config && ['turnstile_enabled', 'turnstile_login_enabled']
        .every(key => [true, false, 'true', 'false'].includes(config[key]))
    } catch (e) {
      if (version !== configRequestVersion) return false
      turnstileToken.value = getTurnstileToken()
      console.error('Failed to load Turnstile config:', e)
      return false
    }
  }

  const clearTurnstile = () => {
    turnstileToken.value = ''
    clearTurnstileToken()
  }

  return {
    turnstileEnabled,
    turnstileLoginEnabled,
    turnstileSiteKey,
    turnstileToken,
    turnstileVerified,
    hasSharedTurnstileVerified,
    loadTurnstileConfig,
    renderTurnstile,
    removeTurnstile,
    resetTurnstile,
    clearTurnstile
  }
}
