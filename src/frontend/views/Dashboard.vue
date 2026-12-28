<template>
  <div class="glass-dashboard">
    <GlassNavbar
      :title="sysConfig.site_title || DEFAULT_SITE_TITLE"
      :theme-options="dashboardThemeOptions"
      mode="dashboard"
      :current-view="currentView"
      :currency="financeCurrency"
      :show-price="Boolean(sysConfig.show_price)"
      @update:current-view="switchView"
      @update:currency="handleCurrencyChange"
    />

    <main class="dashboard-content">
      <div v-if="isLoading" class="page-message surface" role="status">{{ trans.loading || (isZh ? '正在加载…' : 'Loading…') }}</div>
      <template v-else>
        <div v-if="dashboardThemeOptions.show_overview" class="overview" :lang="currentLang">
          <div v-if="dashboardThemeOptions.show_overview_online" class="surface overview-item overview-online">
            <span class="overview-metric">
              <span class="overview-label">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h5l3-8 4 16 3-8h5"/></svg>
                <span :title="overviewLabels.online">{{ overviewLabels.online }}</span>
              </span>
              <span class="overview-number overview-counts">
                <span class="overview-ratio">
                  <b class="positive">{{ stats.online }}</b>
                  <span class="overview-total" :title="trans.overviewTotalNodes || trans.totalServers">/ {{ stats.total }}</span>
                </span>
                <span class="overview-offline" :class="{ negative: stats.offline > 0 }">
                  {{ offlineLabel }} <b>{{ stats.offline }}</b>
                </span>
              </span>
            </span>
            <span class="overview-metric">
              <span class="overview-label" :title="overviewLabels.time"><span>{{ overviewLabels.time }}</span></span>
              <span class="overview-number"><time>{{ clock }}</time></span>
            </span>
          </div>
          <div v-if="dashboardThemeOptions.show_overview_speed" class="surface overview-item">
            <span class="overview-metric">
              <span class="overview-label">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18a10 10 0 1 1 18 0M12 14l5-6"/><circle cx="12" cy="14" r="1.5"/></svg>
                <span :title="overviewLabels.speedDown">{{ overviewLabels.speedDown }}</span>
              </span>
              <span class="overview-number"><b class="down">↓</b> {{ formatBytes(stats.speedIn) }}/s</span>
            </span>
            <span class="overview-metric">
              <span class="overview-label" :title="overviewLabels.speedUp"><span>{{ overviewLabels.speedUp }}</span></span>
              <span class="overview-number"><b class="positive">↑</b> {{ formatBytes(stats.speedOut) }}/s</span>
            </span>
          </div>
          <div v-if="dashboardThemeOptions.show_overview_traffic" class="surface overview-item">
            <span class="overview-metric">
              <span class="overview-label">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V10m5 10V4m6 16v-7m5 7V7"/></svg>
                <span :title="overviewLabels.trafficDown">{{ overviewLabels.trafficDown }}</span>
              </span>
              <span class="overview-number"><b class="down">↓</b> {{ formatBytes(stats.rx) }}</span>
            </span>
            <span class="overview-metric">
              <span class="overview-label" :title="overviewLabels.trafficUp"><span>{{ overviewLabels.trafficUp }}</span></span>
              <span class="overview-number"><b class="positive">↑</b> {{ formatBytes(stats.tx) }}</span>
            </span>
          </div>
          <button
            v-if="sysConfig.show_price && dashboardThemeOptions.show_overview_value"
            type="button" class="surface overview-item finance-trigger" aria-haspopup="dialog" @click="openFinance"
          >
            <span class="overview-metric">
              <span class="overview-label">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 8V5H5a2 2 0 0 0 0 4h16v11H5a2 2 0 0 1-2-2V7m18 6h-5v3h5"/></svg>
                <span :title="overviewLabels.value">{{ overviewLabels.value }}</span>
              </span>
              <span class="overview-number">{{ remainingValue.symbol }}{{ remainingValue.value }}</span>
            </span>
            <span class="overview-metric">
              <span class="overview-label" :title="overviewLabels.monthly">
                <span>{{ overviewLabels.monthly }}</span>
                <span class="down finance-arrow" aria-hidden="true">↗</span>
              </span>
              <span class="overview-number">{{ monthlyAverageCost.symbol }}{{ monthlyAverageCost.value }}</span>
            </span>
          </button>
        </div>

        <div class="filter-tools">
          <div class="filter-switch surface">
            <button
              v-for="dimension in dimensions" :key="dimension.key" type="button"
              :aria-pressed="filterDimension === dimension.key" @click="setDimension(dimension.key)"
            >{{ dimension.label }}</button>
          </div>
          <div class="filter-items">
            <button
              v-for="item in filterOptions" :key="item.key" type="button" class="surface"
              :aria-pressed="currentFilter === item.key" @click="currentFilter = currentFilter === item.key ? 'all' : item.key"
            >
              <img v-if="item.flag" :src="item.flag" alt="">
              <span class="filter-name" :title="item.label">{{ item.label }}</span>
              <span class="count">{{ item.count }}</span>
            </button>
          </div>
          <div class="filter-controls">
            <label class="filter-search surface">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></svg>
              <input ref="searchInput" v-model="searchQuery" type="search" :aria-label="trans.searchPlaceholder"
                :placeholder="trans.searchPlaceholder" aria-keyshortcuts="/" @keydown.esc.prevent.stop="clearSearch">
              <kbd v-if="!searchQuery">/</kbd>
            </label>
            <label class="filter-sort surface">
              <select v-model="sortBy" :aria-label="sortLabel" :title="sortLabel">
                <option v-for="(label, key) in sortKeys" :key="key" :value="key">{{ trans[label] }}</option>
              </select>
            </label>
          </div>
        </div>

        <div v-if="!filteredServers.length" class="page-message surface" role="status">
          <template v-if="servers.length">{{ trans.noData || (isZh ? '没有符合条件的节点' : 'No matches') }}</template>
          <template v-else>{{ trans.noServer }} <a :href="adminHref">{{ trans.backToAdmin }}</a>{{ trans.noServerSuffix }}</template>
        </div>
        <ServerTable
          v-else-if="currentView === 'table'" :servers="filteredServers" :sys-config="sysConfig"
          :currency="financeCurrency" :exchange-rates="exchangeRates" :now="now" :get-server-link="getServerLink"
        />
        <template v-else>
          <section v-for="group in sections" :key="group.key" class="node-section">
            <div class="node-grid" :class="{ compact: currentView === 'compact' }">
              <component
                :is="currentView === 'compact' ? ServerCompactCard : ServerCard"
                v-for="server in group.servers" :key="serverKey(server)"
                :server="server" :sys-config="sysConfig" :to="getServerLink(server)"
                :currency="financeCurrency" :exchange-rates="exchangeRates"
                v-bind="currentView === 'card' ? { latencyTo: getServerLatencyLink(server) } : {}"
              />
            </div>
          </section>
        </template>
      </template>
    </main>

    <dialog ref="financeDialog" class="surface dashboard-modal" aria-labelledby="finance-heading" @click.self="financeDialog?.close()" @close="financeOpen = false">
      <div v-if="financeOpen" class="dialog-content">
        <header>
          <h2 id="finance-heading">{{ isZh ? '资产汇总' : 'Finance summary' }}</h2>
          <button type="button" class="dismiss" :aria-label="trans.close" @click="financeDialog?.close()">×</button>
        </header>
        <div class="finance-figures">
          <div v-for="item in financeItems" :key="item.label">
            <span>{{ item.label }}</span>
            <strong>{{ item.amount.symbol }}{{ item.amount.value }}</strong>
          </div>
        </div>
        <div class="finance-tools">
          <span>{{ trans.exchangeRateSource }} · {{ rateSource }}</span>
          <label>
            {{ trans.exchangeRateBase }}
            <select :value="financeCurrency" @change="handleCurrencyChange($event.target.value)">
              <option v-for="code in SUPPORTED_FINANCE_CURRENCIES" :key="code" :value="code">{{ code }}</option>
            </select>
          </label>
        </div>
        <div class="finance-rates">
          <span v-for="row in exchangeRateRows" :key="row.code">{{ row.code }} <b>{{ row.rate }}</b></span>
        </div>
        <div class="finance-meta">
          <span>{{ trans.configuredPrices }} {{ financeSummary.configuredCount }}</span>
          <span>{{ trans.expired }} {{ financeSummary.expiredCount }}</span>
          <span>{{ trans.financeMissingExpire }} {{ financeSummary.missingExpireCount }}</span>
        </div>
      </div>
    </dialog>
    <dialog ref="corsDialog" class="surface dashboard-modal" aria-labelledby="cors-heading" @click.self="corsDialog?.close()">
      <div class="dialog-content">
        <header>
          <h2 id="cors-heading">{{ isZh ? '跨域访问受限' : 'Cross-origin access blocked' }}</h2>
          <button type="button" class="dismiss" :aria-label="trans.close" @click="corsDialog?.close()">×</button>
        </header>
        <p v-for="site in corsErrorSites" :key="site">{{ site }} {{ trans.corsBlocked }}</p>
      </div>
    </dialog>
    <LiveConnectionTimeoutModal
      :show="showLiveTimeoutModal" :trans="trans"
      @close="closeLiveConnection" @continue="continueLiveConnection"
    />
    <Footer />
  </div>
</template>

<script>
// 独立挂载且未注入配置时，路由往返也只请求一次。
let fallbackConfigPromise
</script>

<script setup>
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import GlassNavbar from '../components/GlassNavbar.vue'
import ServerCard from '../components/ServerCard.vue'
import ServerCompactCard from '../components/ServerCompactCard.vue'
import ServerTable from '../components/ServerTable.vue'
import LiveConnectionTimeoutModal from '../components/LiveConnectionTimeoutModal.vue'
import Footer from '../components/Footer.vue'
import {
  DEFAULT_SERVER_CARD_CONFIG, filterAndSortServers, applyServerIncremental,
  normalizeGlassDashboardView, resolveDashboardThemeOptions, serverFilterKey
} from '../composables/useServerCardData.js'
import {
  createLiveSocket, fetchConfig, fetchServersAll, fetchServersAllWithProgress,
  formatBytes, getFlagRegionCode, isServerOnline, normalizeLiveSocketTimeoutMinutes
} from '../utils/api.js'
import { getApiBases, getPublicAssetUrl, getTitle, hasConfiguredApiBase } from '../utils/config.js'
import { authStorageChange, getAuthVersion, notifyAuthChanged } from '../utils/http.js'
import { activateSiteTheme, applySiteConfig, getSiteConfig } from '../utils/siteConfig.js'
import { fetchTurnstileConfigByIndex } from '../utils/turnstile.js'
import { ADMIN_ENTRY_URL } from '../router/adminEntryUrl.js'
import { DEFAULT_SITE_TITLE, STORAGE } from '../utils/constants.js'
import { currentLang, useTranslation } from '../utils/i18n.js'
import {
  DEFAULT_EXCHANGE_RATES, DISPLAY_FINANCE_CURRENCIES, SUPPORTED_FINANCE_CURRENCIES,
  calculateFinanceSummary, convertCnyAmount, formatFinanceAmount, getDailyExchangeRates,
  normalizeFinanceCurrency, setStoredFinanceCurrency
} from '../utils/finance.js'
import { getPlaybackElapsedMs, resolvePlaybackCursor } from '../utils/playback.js'
import { formatDateTime, normalizeTimestamp } from '../utils/time.js'

const appConfig = inject('appConfig', null)
const adminHref = hasConfiguredApiBase() ? '/#/admin' : ADMIN_ENTRY_URL
const bases = getApiBases()
const multiSite = bases.length > 1
const trans = useTranslation()
const isZh = computed(() => currentLang.value.startsWith('zh'))
const now = ref(Date.now())
const clock = computed(() => formatDateTime(now.value).slice(-8))
const servers = ref([])
const isLoading = ref(true)
const sysConfig = ref({ ...DEFAULT_SERVER_CARD_CONFIG, ...appConfig })
const dashboardThemeOptions = computed(() => ({
  ...sysConfig.value.theme_options,
  ...resolveDashboardThemeOptions(sysConfig.value.theme_options, sysConfig.value.display_mode)
}))
const handleThemeOptionsChanged = event => {
  sysConfig.value = {
    ...sysConfig.value,
    theme_options: event?.detail && typeof event.detail === 'object' ? event.detail : {}
  }
}

function readPreference(key) {
  try { return localStorage.getItem(key) } catch { return null }
}

const desktop = ref(window.innerWidth >= 768)
const updateWidth = () => { desktop.value = window.innerWidth >= 768 }
const savedView = ref(normalizeGlassDashboardView(readPreference(STORAGE.VIEW_PREFERENCE), null))
const currentView = computed(() => savedView.value || (desktop.value
  ? dashboardThemeOptions.value.desktop_default_view : dashboardThemeOptions.value.mobile_default_view))
function switchView(view) {
  savedView.value = normalizeGlassDashboardView(view, currentView.value)
  try { localStorage.setItem(STORAGE.VIEW_PREFERENCE, savedView.value) } catch { /* 本页仍可切换 */ }
}

const savedCurrency = ref(readPreference('cfsm_finance_currency_v1'))
const financeCurrency = computed(() => savedCurrency.value
  ? normalizeFinanceCurrency(savedCurrency.value) : dashboardThemeOptions.value.default_currency)
function handleCurrencyChange(currency) {
  savedCurrency.value = normalizeFinanceCurrency(currency)
  setStoredFinanceCurrency(savedCurrency.value)
}

const exchangeRates = ref(DEFAULT_EXCHANGE_RATES)
const exchangeRateSource = ref('default')
let financeRatesRequested = false
async function loadFinanceRates() {
  try {
    const { rates, source } = await getDailyExchangeRates()
    if (!mounted) return
    exchangeRates.value = rates
    exchangeRateSource.value = source
  } catch {
    if (!mounted) return
    exchangeRates.value = DEFAULT_EXCHANGE_RATES
    exchangeRateSource.value = 'default'
  }
}
const rateSource = computed(() => {
  switch (exchangeRateSource.value) {
    case 'network': return trans.value.financeRateNetwork
    case 'cache': return trans.value.financeRateCache
    case 'stale-cache': return trans.value.financeRateStaleCache
    default: return trans.value.financeRateDefault
  }
})
const financeSummary = computed(() => calculateFinanceSummary(servers.value, exchangeRates.value, now.value))
const formatMoney = cny => formatFinanceAmount(convertCnyAmount(cny, financeCurrency.value, exchangeRates.value), financeCurrency.value)
const remainingValue = computed(() => formatMoney(financeSummary.value.remainingValueCNY))
const monthlyAverageCost = computed(() => formatMoney(financeSummary.value.monthlyAverageCostCNY))
const financeItems = computed(() => [
  { label: trans.value.totalValue, amount: formatMoney(financeSummary.value.totalValueCNY) },
  { label: trans.value.remainingValue, amount: remainingValue.value },
  { label: trans.value.monthlyAverageCost, amount: monthlyAverageCost.value }
])
const exchangeRateRows = computed(() => DISPLAY_FINANCE_CURRENCIES.map(code => ({
  code, rate: (exchangeRates.value[code] / exchangeRates.value[financeCurrency.value]).toFixed(6)
})))
const financeOpen = ref(false)
const financeDialog = ref(null)
const corsDialog = ref(null)
const corsErrorSites = ref([])
async function openFinance() {
  financeOpen.value = true
  await nextTick()
  financeDialog.value?.showModal()
}

const stats = computed(() => {
  const total = servers.value.length
  let online = 0, speedIn = 0, speedOut = 0, rx = 0, tx = 0
  for (const server of servers.value) {
    if (isServerOnline(server, now.value)) {
      online++
      speedIn += Number(server.net_in_speed) || 0
      speedOut += Number(server.net_out_speed) || 0
    }
    rx += Number(server.net_rx) || 0
    tx += Number(server.net_tx) || 0
  }
  return { online, offline: total - online, total, speedIn, speedOut, rx, tx }
})
const offlineLabel = computed(() => trans.value.offline || (isZh.value ? '离线' : 'Offline'))
const overviewLabels = computed(() => ({
  online: trans.value.overviewOnline || (isZh.value ? '在线节点' : 'Online'),
  time: trans.value.overviewCurrentTime || (isZh.value ? '当前时间' : 'Current time'),
  speedDown: trans.value.overviewSpeedDown || (isZh.value ? '下行速率' : 'Download speed'),
  speedUp: trans.value.overviewSpeedUp || (isZh.value ? '上行速率' : 'Upload speed'),
  trafficDown: trans.value.overviewTrafficDown || (isZh.value ? '下行流量' : 'Download traffic'),
  trafficUp: trans.value.overviewTrafficUp || (isZh.value ? '上行流量' : 'Upload traffic'),
  value: trans.value.overviewValue || trans.value.remainingValue || (isZh.value ? '剩余价值' : 'Remaining value'),
  monthly: trans.value.monthlyAverageCost || (isZh.value ? '月均支出' : 'Monthly Avg')
}))

const searchInput = ref(null)
const searchQuery = ref('')
function clearSearch() {
  searchQuery.value = ''
  searchInput.value?.blur()
}
function focusSearch(event) {
  if (!searchInput.value || event.key !== '/' || event.defaultPrevented || event.isComposing ||
    event.ctrlKey || event.metaKey || event.altKey) return
  if (document.body.classList.contains('theme-config-open') || event.target?.isContentEditable ||
    event.target?.closest?.('input, textarea, select, [role="textbox"]')) return
  event.preventDefault()
  searchInput.value.focus()
}

const sortKeys = {
  default: 'sortDefault', name: 'sortName', cpu: 'sortCpu',
  ram: 'sortRam', speed: 'sortSpeed', expire: 'sortExpire'
}
const sortBy = ref('default')
const sortLabel = computed(() => trans.value[sortKeys[sortBy.value]])
const filterDimension = ref('region')
const currentFilter = ref('all')
const dimensions = computed(() => [
  { key: 'region', label: trans.value.filterByRegion || (isZh.value ? '按地区' : 'By region') },
  { key: 'group', label: trans.value.filterByGroup || (isZh.value ? '按分组' : 'By group') }
])
function setDimension(dimension) {
  if (filterDimension.value === dimension) return
  filterDimension.value = dimension
  currentFilter.value = 'all'
}
const groupLabel = key => key === 'ungrouped'
  ? trans.value.filterUngrouped || (isZh.value ? '未分组' : 'Ungrouped') : key
const filterOptions = computed(() => {
  const counts = new Map()
  const byRegion = filterDimension.value === 'region'
  for (const server of servers.value) {
    const key = serverFilterKey(server, filterDimension.value)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const options = [{ key: 'all', label: trans.value.filterAll || (isZh.value ? '全部' : 'All'), count: servers.value.length }]
  const lastKey = byRegion ? 'unknown' : 'ungrouped'
  const entries = [...counts].sort(([a, countA], [b, countB]) => {
    if (a === lastKey || b === lastKey) return Number(a === lastKey) - Number(b === lastKey)
    return byRegion ? countB - countA || a.localeCompare(b) : 0
  })
  for (const [key, count] of entries) {
    const label = byRegion ? (key === 'unknown' ? (isZh.value ? '未知' : 'Unknown') : key.toUpperCase()) : groupLabel(key)
    const flag = byRegion && /^[a-z]{2}$/.test(key) ? getPublicAssetUrl(`flags/${getFlagRegionCode(key)}.svg`) : ''
    options.push({ key, label, count, flag })
  }
  return options
})
watch(filterOptions, options => {
  if (!options.some(item => item.key === currentFilter.value)) currentFilter.value = 'all'
})
const filteredServers = computed(() => filterAndSortServers(servers.value, {
  searchQuery: searchQuery.value, filterDimension: filterDimension.value,
  currentFilter: currentFilter.value, sortBy: sortBy.value, now: now.value
}))
const sections = computed(() => [{ key: 'all', servers: filteredServers.value }])

const apiIndexOf = server => multiSite ? bases.indexOf(server.source) : 0
const serverKey = server => `${apiIndexOf(server)}:${server.id}`
function getServerLink(server) {
  const path = `/server/${encodeURIComponent(server.id)}`
  return multiSite ? `${path}?apiIndex=${apiIndexOf(server)}` : path
}
function getServerLatencyLink(server) {
  return getServerLink(server) + (multiSite ? '&' : '?') + 'focus=latency'
}

// WS 回调只写普通内存。不同站点可以有相同的 serverId。
const playbackBuffers = new Map()
const TICK_MS = 1000
const MAX_BUFFER_SAMPLES = 600
function queueUpdates(updates, apiIndex, messageTs, cached = false) {
  if (!Array.isArray(updates)) return
  const received = Date.now()
  for (const update of updates) {
    if (!update?.serverId || !Array.isArray(update.samples)) continue
    const index = cached ? apiIndexOf(update) : apiIndex
    const key = `${index}:${update.serverId}`
    const reportTs = normalizeTimestamp(update.reportTs ?? update.report_timestamp, normalizeTimestamp(messageTs, received))
    const samples = []
    for (const sample of update.samples) {
      if (!sample) continue
      const data = sample.data || sample.payload || sample.metrics
      if (!data || typeof data !== 'object') continue
      const ts = normalizeTimestamp(sample.ts ?? sample.timestamp ?? data.sample_timestamp ??
        data.last_updated ?? data.timestamp ?? update.ts, reportTs)
      samples.push({ ts, reportTs, data })
    }
    if (!samples.length) continue
    samples.sort((a, b) => a.ts - b.ts)
    const buffer = playbackBuffers.get(key) || { samples: [], cursor: null }
    if (buffer.cursor === null || cached || buffer.samples.length === 0) {
      buffer.cursor = resolvePlaybackCursor(samples[0].ts, buffer.cursor, {
        replayCachedReport: cached, reportAgeMs: update.reportAgeMs
      })
    }
    buffer.samples.push(...samples)
    playbackBuffers.set(key, buffer)
  }
}

function runDashboardTick() {
  if (document.hidden) return
  const current = Date.now()
  const elapsed = getPlaybackElapsedMs(current, now.value, TICK_MS)
  now.value = current
  for (const server of servers.value) {
    const key = serverKey(server)
    const buffer = playbackBuffers.get(key)
    if (!buffer) {
      server.current_timestamp = current
      continue
    }

    // 同一秒内所有增量依次叠加，跨秒样本留到下一帧；后台延迟时按实际时间追帧。
    buffer.samples.sort((a, b) => a.ts - b.ts || a.reportTs - b.reportTs)
    // 定时器轻微抖动时仍按整秒推进，避免 1001ms 的首帧吞掉下一秒的样本。
    buffer.cursor += Math.max(1, Math.floor(elapsed / TICK_MS)) * TICK_MS
    let count = 0
    const patch = {}
    for (const sample of buffer.samples) {
      if (sample.ts >= buffer.cursor && buffer.samples.length - count <= MAX_BUFFER_SAMPLES) break
      applyServerIncremental(patch, sample.data)
      count++
    }
    if (count > 0) {
      const last = buffer.samples[count - 1]
      // 身份与主页历史窗口只取自该站的服务器列表。
      const timing = {
        id: server.id, source: server.source, ping: server.ping, loss: server.loss,
        report_timestamp: last.reportTs, last_updated: last.reportTs,
        timestamp: last.ts, sample_timestamp: last.ts, current_timestamp: current
      }
      applyServerIncremental(server, patch, timing)
      buffer.samples.splice(0, count)
    } else {
      server.current_timestamp = current
    }
    if (!buffer.samples.length) playbackBuffers.delete(key)
  }
}

let mounted = false
let configReady = false
let refresh = null
let tickTimer
const liveSockets = new Map()
let siteAuthVersions = new Map()
const revokedSites = new Set()
const timedOutSites = new Set()
let liveConnectionClosedByUser = false
const showLiveTimeoutModal = ref(false)
const canConnect = () => mounted && configReady && !document.hidden && !liveConnectionClosedByUser
const canConnectSite = index => canConnect() && !timedOutSites.has(index)

function isRevokedSite(baseUrl) {
  const version = siteAuthVersions.get(baseUrl)
  return version != null && (revokedSites.has(baseUrl) || version !== getAuthVersion(baseUrl))
}

function revokeSite(baseUrl) {
  revokedSites.add(baseUrl)
  if (!isRevokedSite(baseUrl)) return
  const index = bases.indexOf(baseUrl)
  closeSiteSocket(index)
  servers.value = servers.value.filter(server => server.source !== baseUrl)
  for (const key of playbackBuffers.keys()) {
    if (key.startsWith(`${index}:`)) playbackBuffers.delete(key)
  }
}

function handleStorage(event) {
  if (event.key === null) return bases.forEach(revokeSite)
  const change = authStorageChange(event)
  if (change?.revoked) revokeSite(change.baseUrl)
}

function handleAuthChanged({ detail }) {
  if (detail?.authorized === false && bases.includes(detail.baseUrl)) revokeSite(detail.baseUrl)
}

function applySnapshot(data, { keepPending = false, connect = true } = {}) {
  if (!mounted || !data) return
  const applied = refresh?.applied
  const pending = keepPending ? servers.value.filter(server =>
    !data.siteAuthVersions.has(server.source) && !applied.has(server.source) && !isRevokedSite(server.source)) : []
  siteAuthVersions = keepPending ? new Map([...siteAuthVersions, ...data.siteAuthVersions]) : data.siteAuthVersions
  const serverConfig = data.sysConfig || {}
  sysConfig.value = {
    ...sysConfig.value,
    ...serverConfig,
    site_title: sysConfig.value.site_title || serverConfig.site_title || DEFAULT_SITE_TITLE,
    theme_options: sysConfig.value.theme_options,
    frontend_ws_timeout_minutes: sysConfig.value.frontend_ws_timeout_minutes
  }
  const raw = Array.isArray(data.servers) ? data.servers
    : Object.entries(data.latestMetricsMap || {}).map(([id, metrics]) => ({ id, ...metrics }))
  const current = Date.now()
  now.value = current
  // 进度快照会重复包含先返回的站点，保留本轮已接收实时数据的节点。
  const previous = new Map()
  if (applied?.size) {
    for (const server of servers.value) {
      if (applied.has(server.source) && applied.get(server.source) === data.siteAuthVersions.get(server.source)) {
        previous.set(serverKey(server), server)
      }
    }
  }
  const fresh = new Set()
  const arrived = raw.filter(server => !isRevokedSite(server.source)).map(server => {
    const key = serverKey(server)
    if (previous.has(key)) return previous.get(key)
    fresh.add(key)
    return {
      ...server, current_timestamp: current,
      report_timestamp: normalizeTimestamp(server.report_timestamp ?? server.last_updated)
    }
  })
  servers.value = pending.concat(arrived)
  isLoading.value = false
  if (!connect) return
  if (refresh) refresh.applied = data.siteAuthVersions
  queueUpdates(data.latestReportUpdates.filter(update => fresh.has(`${apiIndexOf(update)}:${update.serverId}`)), 0, current, true)
  startLiveSocket(data.siteAuthVersions)
}

function resumeLiveSockets() {
  if (refresh?.partial) {
    applySnapshot(refresh.partial, { keepPending: true })
    refresh.partial = null
  } else {
    startLiveSocket()
  }
}

async function loadServers() {
  playbackBuffers.clear()
  revokedSites.clear()
  const initial = isLoading.value
  const options = { isCurrent: () => mounted }
  try {
    const data = multiSite
      ? await fetchServersAllWithProgress(partial => {
        refresh.partial = partial
        if (!canConnect()) return
        corsErrorSites.value = [...(partial.corsErrorSites || [])]
        // 首屏已展示的私有节点可能在等候其他站点时失效，此时也要应用空快照。
        if (initial && (partial.servers?.length || servers.value.length)) applySnapshot(partial, { connect: false })
        // 保留尚未返回的卡片，只用本轮已返回的站点恢复订阅。
        if (refresh.progressive) resumeLiveSockets()
      }, options)
      : await fetchServersAll(options)
    if (!canConnect() || !data) return
    applySnapshot(data)
    // 等待最终快照，避免以加载中的默认值或部分站点的设置请求汇率。
    if (sysConfig.value.show_price === true && !financeRatesRequested) {
      financeRatesRequested = true
      loadFinanceRates()
    }
    if (corsErrorSites.value.length && !corsDialog.value?.open) corsDialog.value?.showModal()
  } catch (error) {
    console.warn('Dashboard refresh failed', error)
    startLiveSocket()
  } finally {
    if (mounted && !document.hidden) isLoading.value = false
  }
}

function refreshData() {
  if (!refresh) {
    refresh = { progressive: !isLoading.value && timedOutSites.size > 0, applied: new Map(), partial: null }
    refresh.promise = loadServers().finally(() => { refresh = null })
  } else if (refresh.progressive) {
    resumeLiveSockets()
  }
  return refresh.promise
}

function closeSiteSocket(index) {
  liveSockets.get(index)?.socket.close()
  liveSockets.delete(index)
}

function stopLiveSockets() {
  for (const index of liveSockets.keys()) closeSiteSocket(index)
  playbackBuffers.clear()
}

function startLiveSocket(readySites = refresh?.applied ?? siteAuthVersions) {
  if (!canConnect()) return
  const groups = new Map()
  for (const server of servers.value) {
    const index = apiIndexOf(server)
    if (index < 0 || !server.id || !readySites.has(server.source) || isRevokedSite(server.source)) continue
    if (!groups.has(index)) groups.set(index, new Set())
    groups.get(index).add(server.id)
  }
  for (const [index, { ids, authVersion }] of liveSockets) {
    const next = groups.get(index)
    if (next?.size === ids.size && [...ids].every(id => next.has(id)) &&
      authVersion === siteAuthVersions.get(bases[index])) continue
    closeSiteSocket(index)
    for (const id of ids) {
      if (!next?.has(id)) playbackBuffers.delete(`${index}:${id}`)
    }
  }
  for (const [index, ids] of groups) {
    if (!canConnectSite(index) || liveSockets.has(index)) continue
    const socket = createLiveSocket('all', {
      replay: false,
      timeoutMinutes: normalizeLiveSocketTimeoutMinutes(
        Array.isArray(appConfig?.site_configs)
          ? appConfig.site_configs[index]?.frontend_ws_timeout_minutes ?? 0
          : sysConfig.value.frontend_ws_timeout_minutes
      ),
      onMessage(message) {
        if (message?.type !== 'batchUpdate' || liveSockets.get(index)?.socket !== socket || !Array.isArray(message.updates)) return
        queueUpdates(message.updates.filter(update => ids.has(update?.serverId)), index, message.ts)
      },
      onTimeout() {
        if (liveSockets.get(index)?.socket !== socket) return
        // createLiveSocket 已关闭超时连接，其余站点继续订阅。
        liveSockets.delete(index)
        timedOutSites.add(index)
        for (const id of ids) playbackBuffers.delete(`${index}:${id}`)
        showLiveTimeoutModal.value = true
      },
      onStatus({ connected }) {
        // 若底层退避计时器与关闭事件交错，立即丢弃过期连接。
        if (connected && (!canConnectSite(index) || liveSockets.get(index)?.socket !== socket)) socket.close()
      }
    }, index, [...ids])
    liveSockets.set(index, { socket, ids, authVersion: siteAuthVersions.get(bases[index]) })
  }
}

function closeLiveConnection() {
  liveConnectionClosedByUser = true
  showLiveTimeoutModal.value = false
  stopLiveSockets()
}
function continueLiveConnection() {
  timedOutSites.clear()
  showLiveTimeoutModal.value = false
  liveConnectionClosedByUser = false
  if (refresh) refresh.progressive = true
  resumeLiveSockets()
}

function handleVisibility() {
  if (document.hidden) {
    stopLiveSockets()
    return
  }
  if (liveSockets.size || !bases.some((_, index) => canConnectSite(index))) return
  return refreshData()
}

// 后台深链只加载所选站点，首次回到首页时才需要补齐首站。
async function loadFirstSiteConfig() {
  const baseUrl = bases[0]
  const version = getAuthVersion(baseUrl)
  const isCurrent = () => mounted && version === getAuthVersion(baseUrl)
  const result = await fetchTurnstileConfigByIndex(0, isCurrent)
  if (!isCurrent()) return
  applySiteConfig(appConfig, 0, result.error ? null : result.data, result)
  notifyAuthChanged(baseUrl, getSiteConfig(appConfig, 0)?.authorization, version)
}

function applyDashboardConfig(config) {
  const site = getSiteConfig(config, 0)
  sysConfig.value = {
    ...sysConfig.value, ...config, ...site,
    site_title: (multiSite && getTitle()) || site?.site_title || DEFAULT_SITE_TITLE,
    theme_options: site?.theme_options ?? {},
    frontend_ws_timeout_minutes: normalizeLiveSocketTimeoutMinutes(site?.frontend_ws_timeout_minutes)
  }
  configReady = true
  activateSiteTheme(site)
}

function handleSiteConfigLoaded({ detail }) {
  if (!mounted || detail?.index !== 0 || detail.site !== getSiteConfig(appConfig, 0)) return
  window.removeEventListener('cfsm-site-config-loaded', handleSiteConfigLoaded)
  applyDashboardConfig(appConfig)
  // 空槽期间已建立的首站连接使用零超时，仅在需要启用限时时替换它。
  if (liveSockets.has(0) && sysConfig.value.frontend_ws_timeout_minutes > 0) {
    closeSiteSocket(0)
    startLiveSocket()
  }
}

onMounted(async () => {
  mounted = true
  window.addEventListener('storage', handleStorage)
  window.addEventListener('cfsm-auth-changed', handleAuthChanged)
  window.addEventListener('keydown', focusSearch)
  window.addEventListener('resize', updateWidth)
  window.addEventListener('theme-options-changed', handleThemeOptionsChanged)
  document.addEventListener('visibilitychange', handleVisibility)
  if (Array.isArray(appConfig?.site_configs) && appConfig.site_configs[0] === null) {
    // 跨标签页登录会使本次请求失效，此时首站配置由抽屉的复核请求补齐。
    window.addEventListener('cfsm-site-config-loaded', handleSiteConfigLoaded)
    await loadFirstSiteConfig()
  }
  const config = appConfig ?? await (fallbackConfigPromise ??= fetchConfig().catch(() => null))
  if (!mounted) return
  if (!configReady) applyDashboardConfig(config)
  tickTimer = setInterval(runDashboardTick, TICK_MS)
  await handleVisibility()
})

onUnmounted(() => {
  mounted = false
  window.removeEventListener('storage', handleStorage)
  window.removeEventListener('cfsm-auth-changed', handleAuthChanged)
  document.removeEventListener('visibilitychange', handleVisibility)
  window.removeEventListener('cfsm-site-config-loaded', handleSiteConfigLoaded)
  window.removeEventListener('theme-options-changed', handleThemeOptionsChanged)
  window.removeEventListener('resize', updateWidth)
  window.removeEventListener('keydown', focusSearch)
  clearInterval(tickTimer)
  stopLiveSockets()
})
</script>

<style scoped>
.glass-dashboard {
  --primary: var(--accent-primary, #65adff);
  --soft: var(--accent-primary-soft, #4c93ff29);
  --line: var(--glass-border, #92a7c630);
  --secondary: var(--text-secondary, #a6b5c8);
  --green: var(--semantic-green, var(--accent-green, #34d399));
  --red: var(--semantic-red, var(--accent-red, #f87171));
  --surface: var(--glass-bg, #0c142399);
  --solid: var(--glass-bg-strong, #111c30f2);
  --subtle: var(--glass-bg-subtle, #93a6c220);
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  color: var(--text-primary, #eef4ff);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-variant-numeric: tabular-nums;
}
body.light .glass-dashboard {
  --primary: var(--accent-primary, #1664cd);
  --surface: var(--glass-bg, #ffffffb3);
  --solid: var(--glass-bg-strong, #fffffff5);
  --secondary: var(--text-secondary, #53647a);
  color: var(--text-primary, #18283e);
}
.dashboard-content {
  flex: 1;
  padding: 24px 0 36px;
}
.surface {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--glass-radius, 18px);
  backdrop-filter: blur(var(--glass-blur, 5px));
  box-shadow: var(--glass-shadow, 0 6px 24px #0001);
}
button, select { color: inherit; font: inherit; cursor: pointer; }
button:hover { border-color: var(--glass-border-hover, var(--primary)); }
button:focus-visible, select:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
.page-message { padding: 56px 18px; text-align: center; color: var(--secondary); }
.page-message a, .down { color: var(--primary); }
.positive { color: var(--green); }
.negative { color: var(--red); }
.overview { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: clamp(10px, 1vw, 16px); }
.overview:not(:empty) { margin-bottom: 22px; }
.overview-item {
  display: grid;
  container-type: inline-size;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  min-width: 0;
  min-height: 74px;
  padding: 11px clamp(10px, 1.5vw, 16px);
  text-align: left;
}
.overview-online {
  grid-template-columns: minmax(0, 1.22fr) minmax(0, 1fr);
  --overview-number-size: 8.6cqi;
}
/* 较长的离线译文需要更多横向空间，整组数字等比缩放。 */
.overview-online:lang(ja) { --overview-number-size: 8cqi; }
.overview-online:lang(es) { --overview-number-size: 7cqi; }
.overview-metric {
  display: grid;
  grid-template-rows: 1fr 1fr;
  row-gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.overview-metric:first-child { padding-inline-end: clamp(8px, 3cqi, 12px); }
.overview-metric + .overview-metric {
  border-inline-start: 1px solid var(--line);
  padding-inline-start: clamp(8px, 3.5cqi, 14px);
  text-align: left;
}
.overview-label {
  display: flex;
  align-items: center;
  gap: clamp(3px, 1.6cqi, 6px);
  min-width: 0;
  min-height: 17px;
  color: var(--secondary);
  font-size: clamp(11px, 4.7cqi, 13px);
  font-weight: 550;
  line-height: 1.15;
}
.overview-metric + .overview-metric .overview-label { justify-content: flex-start; }
.overview-label > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overview-label svg { flex: none; width: 1.3em; height: 1.3em; fill: none; stroke: var(--primary); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.overview-number {
  font-variant-numeric: tabular-nums;
  font-size: clamp(12px, var(--overview-number-size, 7.3cqi), 22px);
  letter-spacing: -.025em;
  line-height: 1.2;
  font-weight: 650;
}
.overview-counts {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  column-gap: clamp(8px, 2.8cqi, 12px);
  color: var(--secondary);
}
.overview-ratio { display: inline-flex; align-items: baseline; gap: .14em; white-space: nowrap; }
.overview-total, .overview-offline {
  font-size: .72em;
  line-height: 1.2;
  font-weight: 500;
  white-space: nowrap;
}
.overview-offline b { font-size: inherit; font-weight: 600; color: inherit; }
.finance-trigger { position: relative; transition: border-color .2s; }
.finance-arrow { flex: none; margin-inline-start: auto; }
.finance-trigger:hover .overview-number { color: var(--primary); }
.filter-tools, .filter-switch, .filter-items, .filter-tools button,
.filter-controls, .filter-search, .filter-sort { display: flex; align-items: center; gap: 8px; }
.filter-tools { align-items: flex-start; margin-bottom: 22px; flex-wrap: wrap; gap: 12px 18px; }
.filter-switch { border-radius: 99px; gap: 0; padding: 2px; }
.filter-tools button { border-radius: 99px; font-size: 13px; padding: 7px 13px; max-width: 100%; color: var(--secondary); line-height: 20px; }
.filter-switch button { border: 0; background: transparent; padding: 5px 12px; }
.filter-switch button[aria-pressed="true"] { background: var(--soft); color: var(--primary); }
.filter-items { flex: 1 1 300px; flex-wrap: wrap; min-width: 0; max-width: 100%; }
.filter-items button[aria-pressed="true"] { color: var(--primary); background: color-mix(in srgb, var(--primary) 13%, var(--surface)); border-color: var(--primary); }
.filter-tools button:hover { color: var(--primary); }
.filter-name { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.filter-items img { width: 19px; height: 14px; border-radius: 3px; object-fit: cover; }
.count { padding: 1px 6px; border-radius: 99px; background: var(--subtle); font-size: 11px; font-weight: 600; line-height: 16px; }
.filter-controls { margin-inline-start: auto; max-width: 100%; }
.filter-search, .filter-sort {
  height: 36px;
  min-width: 0;
  border-radius: 99px;
  color: var(--secondary);
  font-size: 13px;
}
.filter-search:hover, .filter-sort:hover { border-color: var(--glass-border-hover, var(--primary)); }
.filter-search:focus-within, .filter-sort:focus-within {
  border-color: var(--primary);
  outline: 2px solid var(--soft);
}
.filter-search { width: clamp(180px, 18vw, 240px); padding: 0 12px; }
.filter-search svg {
  flex: none;
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.filter-search kbd { padding: 0 5px; border-radius: 5px; border: 1px solid var(--line); }
.filter-search input, .filter-sort select {
  width: 100%;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
}
.filter-search input::placeholder { color: var(--secondary); opacity: 1; }
.filter-sort { flex: none; padding-inline: 12px 8px; }
.filter-sort select { text-overflow: ellipsis; }
.node-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 18px; }
.node-grid.compact { gap: 12px; }
.dashboard-modal { width: min(560px, calc(100% - 28px)); max-height: 88vh; padding: 0; margin: auto; color: inherit; background: var(--solid); }
.dashboard-modal::backdrop { background: rgba(5, 11, 26, .4); backdrop-filter: blur(4px); }
.dialog-content { display: grid; gap: 20px; padding: 22px; }
.dialog-content header, .finance-tools, .finance-meta { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dialog-content h2 { font-size: 19px; font-weight: 650; }
.dialog-content p { color: var(--red); overflow-wrap: anywhere; }
.dismiss, .finance-tools select { background: var(--subtle); border-radius: 10px; border: 1px solid var(--line); }
.dismiss { font-size: 21px; line-height: 1; width: 32px; height: 32px; }
.finance-figures, .finance-rates { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
.finance-figures div { padding: 14px 12px; border-radius: var(--glass-radius-sm, 12px); background: var(--subtle); }
.finance-figures span, .finance-meta, .finance-rates, .finance-tools { color: var(--secondary); font-size: 12px; }
.finance-figures strong { display: block; margin-top: 6px; font-size: 18px; overflow-wrap: anywhere; }
.finance-figures div:nth-child(2) { background: var(--soft); color: var(--primary); }
.finance-tools select { padding: 6px 10px; margin-left: 6px; color: var(--text-primary, inherit); }
.finance-tools option { background: var(--bg-card-solid, #142035); }
body.light .finance-tools option { background: var(--bg-card-solid, #fff); }
.finance-rates b { color: var(--text-primary, inherit); margin-left: 5px; font-weight: 500; }
.finance-meta { border-top: 1px solid var(--line); padding-top: 16px; }
.glass-dashboard :deep(.live-timeout-dialog) { background: var(--solid); border: 1px solid var(--line); border-radius: var(--glass-radius, 18px); }
.glass-dashboard :deep(.live-timeout-dialog .modal-header),
.glass-dashboard :deep(.live-timeout-icon) { display: none; }
@media (max-width: 1020px) {
  .overview { grid-auto-flow: row; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .overview-item:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
@media (max-width: 639px) {
  .dashboard-content { padding-top: 14px; }
  .node-grid { grid-template-columns: 1fr; gap: 12px; }
  .overview { gap: 9px; }
  .overview:not(:empty), .filter-tools { margin-bottom: 16px; }
  .overview-item { grid-template-columns: minmax(0, 1fr); min-height: 0; padding: 10px; row-gap: 6px; }
  .overview-metric:first-child { grid-template-rows: auto auto; row-gap: 4px; padding-inline-end: 0; }
  .overview-label { min-height: 15px; font-size: 12px; gap: 4px; }
  .overview-number { font-size: clamp(16px, 4.5vw, 19px); line-height: 1.2; }
  .overview-counts { justify-content: space-between; align-items: baseline; column-gap: 4px; }
  .overview-total, .overview-offline { font-size: max(13px, .72em); }
  .overview-metric + .overview-metric {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    border-inline-start: 0;
    padding-inline-start: 0;
    border-block-start: 1px solid var(--line);
    padding-block-start: 6px;
  }
  .overview-metric + .overview-metric .overview-label {
    font-size: 12px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .overview-metric + .overview-metric .overview-number {
    font-size: 13px;
    font-weight: 600;
    flex: none;
    white-space: nowrap;
    text-align: right;
    line-height: 1.2;
  }
  .finance-trigger .overview-metric:first-child .overview-label { padding-inline-end: 18px; }
  .finance-arrow { position: absolute; inset-block-start: 10px; inset-inline-end: 10px; line-height: 16px; }
  .filter-tools { gap: 10px; }
  .filter-items { flex-basis: auto; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: thin; padding: 3px 0; }
  .filter-items button { flex: none; font-size: 12px; padding: 5px 10px; }
  .filter-controls { width: 100%; }
  .filter-search { flex: 1 1 auto; }
  .filter-sort { max-width: 44%; }
  .dialog-content { gap: 14px; padding: 16px; }
  .finance-figures { grid-template-columns: 1fr; }
  .finance-figures div { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; }
  .finance-figures strong { margin: 0; font-size: 16px; }
  .finance-rates { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
