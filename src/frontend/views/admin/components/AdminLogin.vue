<template>
  <div id="login-overlay" class="login-overlay">
    <div class="login-container">
      <div class="login-header">
        <div class="login-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.7">
            <rect x="4" y="10" width="16" height="12" rx="3" />
            <path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2" />
          </svg>
        </div>
        <h1>{{ trans.adminPanel }}</h1>
      </div>
      <form @submit.prevent="$emit('login')">
        <div v-if="isMultipleMode" class="login-form-group">
          <label class="login-label" for="login-apiEndpoint">{{ trans.apiEndpoint }}</label>
          <select id="login-apiEndpoint" :value="selectedApiIndex" class="login-input" :disabled="loginLoading" @change="$emit('api-index-change', Number($event.target.value))">
            <option
              v-for="(base, index) in apiBases"
              :key="index"
              :value="index"
            >
              [{{ index }}] {{ base }}
            </option>
          </select>
        </div>
        <div class="login-form-group">
          <label class="login-label" for="login-username">{{ trans.username }}</label>
          <input id="login-username" type="text" name="username" autocomplete="username" v-model="loginForm.username" required class="login-input" placeholder="admin">
        </div>
        <div class="login-form-group last">
          <label class="login-label" for="login-password">{{ trans.password }}</label>
          <div class="password-input-wrapper">
            <input id="login-password" :type="passwordVisible.login ? 'text' : 'password'" name="password" autocomplete="current-password" v-model="loginForm.password" required class="login-input">
            <button type="button" class="password-toggle" :aria-label="trans.password" :aria-pressed="passwordVisible.login" @click="$emit('toggle-password', 'login')">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" /><circle cx="12" cy="12" r="3" />
                <path v-if="passwordVisible.login" d="M3 3l18 18" />
              </svg>
            </button>
          </div>
        </div>
        <div v-if="turnstileSiteKey && (turnstileLoginEnabled || (turnstileEnabled && !turnstileVerified))" class="login-form-group">
          <div id="admin-turnstile-container"></div>
        </div>
        <div v-if="loginError" id="login-error" class="login-error" role="alert">{{ loginError }}</div>
        <button type="submit" class="login-btn" :disabled="loginLoading">{{ loginLoading ? '…' : trans.login }}</button>
        <button type="button" class="login-btn passkey-login-btn" :aria-busy="!!passkeyStatus" :disabled="loginLoading || !passkeyAvailable" @click="$emit('passkey-login')">{{ passkeyStatus === 'preparing' ? trans.passkeyPreparing : passkeyStatus ? trans.passkeyVerifying : trans.passkeyLogin }}</button>
        <p v-if="passkeyStatus === 'browser'" class="passkey-login-hint" role="status" aria-live="polite">{{ trans.passkeyBrowserPrompt }}</p>
      </form>
    </div>
    <Footer />
  </div>
</template>

<script setup>
import Footer from '../../../components/Footer.vue'

defineProps({
  trans: { type: Object, required: true },
  isMultipleMode: { type: Boolean, default: false },
  apiBases: { type: Array, default: () => [] },
  selectedApiIndex: { type: Number, default: 0 },
  loginForm: { type: Object, required: true },
  passwordVisible: { type: Object, required: true },
  loginError: { type: String, default: '' },
  loginLoading: { type: Boolean, default: false },
  passkeyAvailable: { type: Boolean, default: false },
  passkeyStatus: { type: String, default: '' },
  turnstileSiteKey: { type: String, default: '' },
  turnstileLoginEnabled: { type: Boolean, default: false },
  turnstileEnabled: { type: Boolean, default: false },
  turnstileVerified: { type: Boolean, default: false }
})

defineEmits(['login', 'passkey-login', 'toggle-password', 'api-index-change'])
</script>

<style scoped>
.login-header h1 { font-size: 20px; letter-spacing: -0.02em; font-weight: 650; }
.login-icon {
  display: inline-grid;
  place-items: center;
  width: 54px;
  height: 54px;
  color: var(--accent-primary);
  background: var(--accent-primary-soft);
  border: 1px solid var(--accent-primary-glow);
  border-radius: var(--glass-radius);
}
.login-label { text-transform: none; color: var(--text-secondary); letter-spacing: normal; }
.password-toggle { color: var(--text-secondary); }
.password-toggle:hover { color: var(--accent-primary); background: var(--accent-primary-soft); }
.passkey-login-btn { margin-top: 10px; }
.passkey-login-hint { margin: 10px 0 0; color: var(--text-secondary); font-size: 12px; }
</style>
