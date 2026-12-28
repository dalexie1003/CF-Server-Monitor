import { getApiBases, stripTrailingSlash } from './config'
import { STORAGE } from './constants'

const DEFAULT_ERROR_MESSAGES = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  500: 'Internal Server Error'
}

const TURNSTILE_VERIFIED_KEY = STORAGE.TURNSTILE_VERIFIED
// 启动路径等关键请求的超时时长，需通过 options.timeoutMs 显式启用；
// 未启用的请求（如 /updateDatabase、长历史查询）保持无超时，避免误伤合法慢接口
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

// 配置、列表与详情共用站内请求顺序。配置槽为空时也保留最新的授权结论。
const authStates = new Map()
const authState = baseUrl => {
  if (!authStates.has(baseUrl)) authStates.set(baseUrl, { version: 0, requestSeq: 0, lastAuthSeq: 0, authorized: false })
  return authStates.get(baseUrl)
}
const nextAuthSeq = baseUrl => ++authState(baseUrl).requestSeq
export const getAuthRequestSeq = baseUrl => authState(baseUrl).requestSeq
export const getLastNotifySeq = baseUrl => authState(baseUrl).lastNotifySeq ?? null
export const getLastAuthSeq = baseUrl => authState(baseUrl).lastAuthSeq
export const getLastAuthorization = baseUrl => authState(baseUrl).authorized
export const recordAuthSnapshot = (baseUrl, requestSeq, authorized) => {
  const state = authState(baseUrl)
  if (requestSeq < state.lastAuthSeq) return false
  state.lastAuthSeq = requestSeq
  state.authorized = authorized
  return true
}
export const getAuthVersion = (baseUrl = getApiBases()[0]) => authState(baseUrl).version
export const bumpAuthVersion = (baseUrl = getApiBases()[0]) => {
  const state = authState(baseUrl)
  state.lastAuthSeq = 0
  state.authorized = false
  return ++state.version
}
export const bumpAllAuthVersions = () => getApiBases().forEach(bumpAuthVersion)

// 仅同源单站沿用旧键。多站和跨域部署按地址隔离，站点重排不能改变令牌归属。
const jwtStorageKey = baseUrl => {
  const base = stripTrailingSlash(baseUrl)
  return getApiBases().length === 1 && base === stripTrailingSlash(window.location.origin)
    ? STORAGE.JWT_TOKEN : `${STORAGE.JWT_TOKEN}:${base}`
}

export const getJwtToken = baseUrl => {
  try { return localStorage.getItem(jwtStorageKey(baseUrl)) || '' } catch { return '' }
}

export const storeJwtToken = (baseUrl, token) => {
  try {
    const key = jwtStorageKey(baseUrl)
    if (token) localStorage.setItem(key, token)
    else localStorage.removeItem(key)
  } catch {}
}

// Cookie 会话也要发出独立的跨标签页通知，不能依赖 JWT 值发生变化。
export const updateAuthSession = (token, baseUrl = getApiBases()[0], action = token ? 'login' : 'logout', broadcastAuthSync = true) => {
  const v = bumpAuthVersion(baseUrl)
  storeJwtToken(baseUrl, token)
  // storage 触发的复核只更新本地会话，避免两个标签页反复广播同一次撤权。
  if (!broadcastAuthSync) return v
  try {
    localStorage.setItem(STORAGE.AUTH_SYNC, JSON.stringify({ baseUrl, v, t: Date.now(), action }))
  } catch {}
  return v
}

// 跨标签页通知可以立即撤权，重新授权仍须由服务端确认。
export const authStorageChange = event => {
  const bases = getApiBases()
  if (event.key === STORAGE.AUTH_SYNC) {
    try {
      const { baseUrl, action, loggedIn } = JSON.parse(event.newValue)
      if (bases.includes(baseUrl)) return { baseUrl, revoked: action === 'logout' || loggedIn === false }
    } catch { return undefined }
    return
  }
  const baseUrl = bases.find(base => event.key === jwtStorageKey(base))
  if (baseUrl) return { baseUrl, revoked: !event.newValue }
}

export const notifyAuthChanged = (baseUrl, authorized, requestAuthVersion = getAuthVersion(baseUrl), requestSeq) => {
  if (requestAuthVersion !== getAuthVersion(baseUrl) || typeof authorized !== 'boolean') return
  if (requestSeq != null && !recordAuthSnapshot(baseUrl, requestSeq, authorized)) return
  // 请求序号仅供同步监听器判断先后，嵌套通知结束后恢复外层序号。
  const state = authState(baseUrl)
  const previous = state.lastNotifySeq
  state.lastNotifySeq = requestSeq ?? null
  try {
    window.dispatchEvent(new CustomEvent('cfsm-auth-changed', {
      detail: { baseUrl, authorized, authVersion: requestAuthVersion }
    }))
  } finally {
    state.lastNotifySeq = previous
  }
}

const getAdminPath = () => {
  return '/admin'
}

const redirectToAdminLogin = () => {
  if (typeof window === 'undefined') return

  const adminPath = getAdminPath()
  if (window.location.pathname === adminPath || window.location.pathname.startsWith(`${adminPath}/`)) {
    // 401 时 handleResponse 已清除 jwt_token，reload 后后台落到登录页，不会再次触发 401
    window.location.reload()
    return
  }

  window.location.assign(adminPath)
}

const createHeaders = (includeAuth = true, includeTurnstile = true, baseUrl = null, options = {}) => {
  const {
    includeTurnstileToken = includeTurnstile,
    includeTurnstileVerified = true
  } = options
  const headers = {
    'Content-Type': 'application/json'
  }
  
  if (includeAuth) {
    const token = getJwtToken(baseUrl)
    if (token) {
      headers['Authorization'] = 'Bearer ' + token
    }
  }
  
  if (includeTurnstile && includeTurnstileToken) {
    const turnstileToken = localStorage.getItem(STORAGE.TURNSTILE_TOKEN)
    if (turnstileToken) {
      headers['X-Turnstile-Token'] = turnstileToken
    }
  }

  if (includeTurnstileVerified) {
    const turnstileVerified = localStorage.getItem(TURNSTILE_VERIFIED_KEY)
    if (turnstileVerified) {
      headers['X-Turnstile-Verified'] = turnstileVerified
    }
  }
  
  return headers
}

const handleResponse = async (res, {
  autoRedirect = true, broadcastAuthSync = true, baseUrl, isAuthAttempt, requestAuthVersion, isCurrent
}) => {
  // 站点切换、组件卸载或重新登录后，旧响应不能再清除凭据或触发跳转。
  const current = () => requestAuthVersion === getAuthVersion(baseUrl) && (!isCurrent || isCurrent())
  
  if (res.status === 401) {
    if (!isAuthAttempt && current()) {
      const authVersion = updateAuthSession(null, baseUrl, 'logout', broadcastAuthSync)
      notifyAuthChanged(baseUrl, false, authVersion)
      if (autoRedirect) redirectToAdminLogin()
      return { error: DEFAULT_ERROR_MESSAGES[401], status: 401, authVersion }
    }
    return { error: DEFAULT_ERROR_MESSAGES[401], status: 401 }
  }
  
  if (res.status === 403) {
    if (!current()) return { error: DEFAULT_ERROR_MESSAGES[403], status: 403 }
    localStorage.removeItem(STORAGE.TURNSTILE_TOKEN)
    localStorage.removeItem(TURNSTILE_VERIFIED_KEY)
    if (autoRedirect) {
      window.location.reload()
    }
    return { error: DEFAULT_ERROR_MESSAGES[403], status: 403 }
  }
  
  if (!res.ok) {
    let errorMessage = DEFAULT_ERROR_MESSAGES[res.status] || 'Request failed'
    let errorCode = res.status
    let errorMessageKey = null
    try {
      const data = await res.json()
      if (data.message) {
        errorMessageKey = data.message
      }
      if (data.error) {
        errorMessage = data.error
      }
      if (data.code) {
        errorCode = data.code
        if (!data.error && typeof data.code === 'string') {
          errorMessage = data.code
        }
      }
    } catch (e) {
      // ignore
    }
    return { error: errorMessage, code: errorCode, status: res.status, message: errorMessageKey }
  }
  
  try {
    const data = await res.json()
    if (data && data.turnstile_verified && current()) {
      localStorage.setItem(TURNSTILE_VERIFIED_KEY, data.turnstile_verified)
      localStorage.removeItem(STORAGE.TURNSTILE_TOKEN)
    }
    return { data, status: res.status }
  } catch (e) {
    return { data: null, status: res.status }
  }
}

const doFetch = async (url, init, timeoutMs = null) => {
  if (!timeoutMs) {
    return fetch(url, init)
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const request = async (method, url, body, options = {}) => {
  const base = options.baseUrl ?? getApiBases()[0]
  try {
    return await fetchWithBase(base, url, options, method, body)
  } catch (e) {
    return { error: e.message || 'Network error', status: 0, baseUrl: base }
  }
}

const fetchWithBase = async (baseUrl, url, options, method = 'GET', body = null) => {
  const requestAuthVersion = getAuthVersion(baseUrl)
  const requestSeq = method === 'GET' && /^\/api\/(?:config|servers?)(?:\?|$)/.test(url) ? nextAuthSeq(baseUrl) : undefined
  const { includeAuth = true, includeTurnstile = true, autoRedirect, broadcastAuthSync, timeoutMs } = options
  const isCurrent = () => (requestSeq == null || requestSeq >= getLastAuthSeq(baseUrl)) && (!options.isCurrent || options.isCurrent())
  const isAuthAttempt = options.isAuthAttempt || (method === 'POST' && url === '/admin/api' &&
    ['login', 'passkey_login_options', 'passkey_login_verify'].includes(body?.action))
  const headers = createHeaders(includeAuth, includeTurnstile, baseUrl, options)

  try {
    const res = await doFetch(`${baseUrl}${url}`, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
      credentials: 'include'
    }, timeoutMs)
    const result = await handleResponse(res, { autoRedirect, broadcastAuthSync, baseUrl, isAuthAttempt, requestAuthVersion, isCurrent })
    return { ...result, baseUrl, requestAuthVersion, requestSeq }
  } catch (e) {
    if (e.name === 'AbortError') {
      return { error: 'timeout', status: 0, baseUrl, requestAuthVersion, requestSeq, timeout: true }
    }
    if (url === '/api/config') return { error: e.message || 'Network error', status: 0, baseUrl, requestAuthVersion, requestSeq }
    throw e
  }
}

export const http = {
  get(url, options = {}) {
    return request('GET', url, null, options)
  },

  post(url, body = {}, options = {}) {
    return request('POST', url, body, options)
  },

  put(url, body = {}, options = {}) {
    return request('PUT', url, body, options)
  },

  delete(url, options = {}) {
    return request('DELETE', url, null, options)
  },

  async getAll(url, options = {}) {
    const bases = getApiBases()
    if (bases.length === 0) {
      const result = await this.get(url, options)
      return [{ ...result, baseUrl: getApiBases()[0] }]
    }

    const promises = bases.map(baseUrl =>
      fetchWithBase(baseUrl, url, options, 'GET', null)
    )

    const settled = await Promise.allSettled(promises)
    return settled.map((r, i) => r.status === 'fulfilled' ? r.value : { error: r.reason?.message || 'Request failed', status: 0, baseUrl: bases[i] })
  },

  async getAllWithProgress(url, onResult, options = {}) {
    const bases = getApiBases()
    if (bases.length === 0) {
      const result = await this.get(url, options)
      onResult({ ...result, baseUrl: getApiBases()[0] })
      return
    }

    const promises = bases.map(baseUrl =>
      fetchWithBase(baseUrl, url, options, 'GET', null)
        .then(result => {
          onResult({ ...result, baseUrl })
        })
        .catch(e => {
          const isCors = /failed to fetch|networkerror|cors/i.test(e.message)
          onResult({ error: e.message, status: 0, baseUrl, corsError: isCors })
        })
    )

    await Promise.allSettled(promises)
  },

  async postAll(url, body = {}, options = {}) {
    const bases = getApiBases()
    if (bases.length === 0) {
      const result = await this.post(url, body, options)
      return [{ ...result, baseUrl: getApiBases()[0] }]
    }

    const promises = bases.map(baseUrl =>
      fetchWithBase(baseUrl, url, options, 'POST', body)
    )

    const settled = await Promise.allSettled(promises)
    return settled.map(r => r.status === 'fulfilled' ? r.value : { error: r.reason?.message || 'Request failed', status: 0, baseUrl: '' })
  },

  getByIndex(url, index = 0, options = {}) {
    const base = getApiBases()[index]
    if (!Number.isInteger(index) || !base) return Promise.resolve({ error: 'Invalid apiIndex', status: 0 })
    return this.get(url, { ...options, baseUrl: base })
  },

  postByIndex(url, body = {}, index = 0, options = {}) {
    const base = getApiBases()[index]
    if (!Number.isInteger(index) || !base) return Promise.resolve({ error: 'Invalid apiIndex', status: 0 })
    return this.post(url, body, { ...options, baseUrl: base })
  }
}

export const isAdminLoggedIn = (baseUrl = getApiBases()[0]) => !!getJwtToken(baseUrl)

export default http
