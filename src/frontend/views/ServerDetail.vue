<template>
  <div class="detail-page">
    <GlassNavbar :title="server?.name || trans.loading || 'Loading...'" :theme-options="themeOptions" :api-index="apiIndex" mode="detail" />

    <main class="detail-content">
      <nav class="detail-nav">
        <router-link to="/" class="detail-back">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="m15 18-6-6 6-6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          {{ backLabel }}
        </router-link>
        <div v-if="historyLoaded" class="detail-ranges" role="group" :aria-label="trans.timeRange || 'Time range'">
          <button
            v-for="option in timeOptions"
            :key="option.hours"
            type="button"
            :aria-pressed="currentHours === option.hours"
            @click="setTimeRange(option.hours)"
          >{{ option.label }}</button>
        </div>
      </nav>

      <div v-if="loading" class="detail-state" role="status">
        <span class="detail-spinner" aria-hidden="true"></span>
        {{ trans.loading || 'Loading...' }}
      </div>
      <div v-else-if="loadFailed" class="detail-state" role="alert">{{ trans.noData || 'No data available' }}</div>

      <template v-else>
        <div v-if="historyVerificationFailed" class="detail-state detail-bad" role="alert">
          {{ trans.verificationFailed }} {{ trans.refreshToRetry }}
        </div>
        <section class="detail-host-card">
          <div class="detail-host-header">
            <div class="detail-identity">
              <div class="detail-host-name">
                <img v-if="flagUrl && !flagFailed" :src="flagUrl" :alt="server.region" class="detail-flag" @error="flagFailed = true">
                <svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <ellipse cx="12" cy="12" rx="4" ry="9" />
                  <path d="M3 12h18" />
                </svg>
                <OsIcon :os="server.os" />
                <h1>{{ server.name || serverId }}</h1>
              </div>
              <div class="detail-badges">
                <span v-if="server.server_group" class="detail-group">{{ server.server_group }}</span>
                <span v-if="agentVersion">{{ agentVersion }}</span>
                <span v-if="String(server.ip_v4 ?? '').trim() === '1'">IPv4</span>
                <span v-if="String(server.ip_v6 ?? '').trim() === '1'">IPv6</span>
                <span v-for="tag in tags" :key="tag">{{ tag }}</span>
              </div>
            </div>
            <span class="detail-status" :class="isOnline ? 'detail-good' : 'detail-bad'">
              {{ isOnline ? trans.online : trans.offline }}
            </span>
          </div>

          <dl class="detail-info-grid">
            <div>
              <dt>{{ trans.os }} / {{ trans.architecture }}</dt>
              <dd>{{ server.os || '—' }} / {{ server.arch || '—' }}</dd>
            </div>
            <div v-if="server.kernel_version">
              <dt>{{ trans.kernelVersion || 'Kernel' }}</dt>
              <dd>{{ server.kernel_version }}</dd>
            </div>
            <div>
              <dt>{{ trans.cpuInfo }}</dt>
              <dd>{{ server.cpu_info || '—' }} × {{ server.cpu_cores || '—' }}</dd>
            </div>
            <div v-if="hasGpuData">
              <dt>{{ trans.gpuInfo || 'GPU' }}</dt>
              <dd>{{ gpuInfoText }}</dd>
            </div>
            <div>
              <dt>{{ trans.ram || 'RAM' }} / {{ trans.disk || 'Disk' }}</dt>
              <dd>{{ formatMiB(server.ram_total) }} / {{ formatMiB(server.disk_total) }}</dd>
            </div>
            <div>
              <dt>{{ trans.loadAvg }}</dt>
              <dd class="load-values" :title="loadValues.join(' ')">
                <span v-for="(value, index) in loadValues" :key="index">{{ value }}</span>
              </dd>
            </div>
            <div>
              <dt>{{ trans.realtimeSpeed }}</dt>
              <dd>↓ {{ formatBytes(server.net_in_speed) }}/s / ↑ {{ formatBytes(server.net_out_speed) }}/s</dd>
            </div>
            <div v-if="hasMonthlyTraffic">
              <dt>{{ trans.monthlyTraffic }}</dt>
              <dd>↓ {{ formatBytes(server.net_rx_monthly) }} / ↑ {{ formatBytes(server.net_tx_monthly) }}</dd>
            </div>
            <div v-if="hasMonthlyTraffic || isReported(server.traffic_limit)">
              <dt>{{ trans.monthlyTrafficLimit }}</dt>
              <dd>{{ formatBytes(trafficUsageBytes) }} / {{ server.traffic_limit > 0 ? formatBytes(server.traffic_limit * 1024 ** 3) : trans.unlimited || '∞' }}</dd>
            </div>
            <div>
              <dt>{{ trans.totalTraffic }}</dt>
              <dd>↓ {{ formatBytes(server.net_rx) }} / ↑ {{ formatBytes(server.net_tx) }}</dd>
            </div>
            <div>
              <dt>{{ trans.uptime }}</dt>
              <dd>{{ formatUptime(server.boot_time) }}</dd>
            </div>
            <div>
              <dt>{{ trans.bootTime }}</dt>
              <dd>{{ formatTimestamp(server.boot_time) }}</dd>
            </div>
            <div>
              <dt>{{ trans.expire }}</dt>
              <dd :class="expiry.tone" :title="server.expire_date || undefined">{{ expiry.text }}</dd>
            </div>
            <div>
              <dt>{{ trans.lastUpdate }}</dt>
              <dd>{{ lastUpdateText || '—' }}</dd>
            </div>
          </dl>
        </section>

        <div class="detail-charts-grid" :aria-busy="historyPending">
          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('cpu') }">
            <div class="detail-chart-header">
              <h2>{{ trans.cpuUsage }}</h2>
              <strong :class="usageTone(cpuPercent)">{{ cpuPercent }}%</strong>
              <ChartExpandButton :expanded="isChartExpanded('cpu')" @toggle="toggleChartExpanded('cpu')" />
            </div>
            <div class="detail-chart-body"><canvas ref="cpuChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('ram') }">
            <div class="detail-chart-header">
              <h2>{{ trans.memoryUsage }}</h2>
              <div class="detail-reading">
                <strong :class="usageTone(ramPercent)">{{ ramPercent }}%</strong>
                <small>{{ trans.swapLabel || trans.swap || 'Swap' }} {{ server.swap_used ?? 0 }} / {{ server.swap_total ?? 0 }} MiB</small>
              </div>
              <ChartExpandButton :expanded="isChartExpanded('ram')" @toggle="toggleChartExpanded('ram')" />
            </div>
            <div class="detail-chart-body"><canvas ref="ramChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('net') }">
            <div class="detail-chart-header">
              <h2>{{ trans.networkTraffic }}</h2>
              <div class="detail-readings">
                <span>↓ {{ formatBytes(server.net_in_speed) }}/s</span>
                <span>↑ {{ formatBytes(server.net_out_speed) }}/s</span>
              </div>
              <ChartExpandButton :expanded="isChartExpanded('net')" @toggle="toggleChartExpanded('net')" />
            </div>
            <div class="detail-chart-body"><canvas ref="netChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('load') }">
            <div class="detail-chart-header">
              <h2>{{ trans.loadAvgMonitor }}</h2>
              <div class="detail-readings">
                <span v-for="(load, index) in loadValues" :key="index">
                  {{ [trans.load1m, trans.load5m, trans.load15m][index] }} <b>{{ load }}</b>
                </span>
              </div>
              <ChartExpandButton :expanded="isChartExpanded('load')" @toggle="toggleChartExpanded('load')" />
            </div>
            <div class="detail-chart-body"><canvas ref="loadChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('disk') }">
            <div class="detail-chart-header">
              <h2>{{ trans.diskUsage }}</h2>
              <div class="detail-reading">
                <strong :class="usageTone(diskPercent)">{{ diskPercent }}%</strong>
                <small>{{ trans.used }} {{ formatMiB(server.disk_used) }} / {{ formatMiB(server.disk_total) }}</small>
              </div>
              <ChartExpandButton :expanded="isChartExpanded('disk')" @toggle="toggleChartExpanded('disk')" />
            </div>
            <div class="detail-chart-body"><canvas ref="diskChartRef"></canvas></div>
          </section>

          <section v-show="hasDiskIoData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('diskIo') }">
            <div class="detail-chart-header">
              <h2>{{ trans.diskIo || 'Disk IO' }}</h2>
              <ChartExpandButton :expanded="isChartExpanded('diskIo')" @toggle="toggleChartExpanded('diskIo')" />
            </div>
            <div class="detail-readings">
              <span>R <b>{{ formatBytes(diskIo.read_bps) }}/s</b></span>
              <span>W <b>{{ formatBytes(diskIo.write_bps) }}/s</b></span>
              <span>IOPS <b>{{ formatDiskIoNumber(diskIo.read_iops) }}/{{ formatDiskIoNumber(diskIo.write_iops) }}</b></span>
              <span>await <b>{{ formatDiskIoNumber(diskIo.await_ms) }}ms</b></span>
              <span>util <b>{{ formatDiskIoNumber(diskIo.util) }}%</b></span>
            </div>
            <div class="detail-chart-body"><canvas ref="diskIoChartRef"></canvas></div>
          </section>

          <section v-show="hasGpuData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('gpu') }">
            <div class="detail-chart-header">
              <h2>{{ trans.gpuUsage || 'GPU Usage' }}</h2>
              <strong>{{ gpuPercentText }}</strong>
              <ChartExpandButton :expanded="isChartExpanded('gpu')" @toggle="toggleChartExpanded('gpu')" />
            </div>
            <div class="detail-chart-body"><canvas ref="gpuChartRef"></canvas></div>
          </section>

          <section v-show="hasGpuMemData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('gpuMem') }">
            <div class="detail-chart-header">
              <h2>{{ trans.gpuMemory || 'GPU Memory' }}</h2>
              <strong>{{ gpuMemText }}</strong>
              <ChartExpandButton :expanded="isChartExpanded('gpuMem')" @toggle="toggleChartExpanded('gpuMem')" />
            </div>
            <div class="detail-chart-body"><canvas ref="gpuMemChartRef"></canvas></div>
          </section>

          <section v-show="hasGpuClockData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('gpuClock') }">
            <div class="detail-chart-header">
              <h2>{{ trans.gpuClock || 'GPU SM Clock' }}</h2>
              <strong>{{ gpuClockText }}</strong>
              <ChartExpandButton :expanded="isChartExpanded('gpuClock')" @toggle="toggleChartExpanded('gpuClock')" />
            </div>
            <div class="detail-chart-body"><canvas ref="gpuClockChartRef"></canvas></div>
          </section>

          <section v-show="hasGpuPowerData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('gpuPower') }">
            <div class="detail-chart-header">
              <h2>{{ trans.gpuPower || 'GPU Power' }}</h2>
              <strong>{{ gpuPowerText }}</strong>
              <ChartExpandButton :expanded="isChartExpanded('gpuPower')" @toggle="toggleChartExpanded('gpuPower')" />
            </div>
            <div class="detail-chart-body"><canvas ref="gpuPowerChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('proc') }">
            <div class="detail-chart-header">
              <h2>{{ trans.processes }}</h2>
              <strong>{{ server.processes ?? 0 }}</strong>
              <ChartExpandButton :expanded="isChartExpanded('proc')" @toggle="toggleChartExpanded('proc')" />
            </div>
            <div class="detail-chart-body"><canvas ref="procChartRef"></canvas></div>
          </section>

          <section class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('conn') }">
            <div class="detail-chart-header">
              <h2>{{ trans.connections }}</h2>
              <div class="detail-readings">
                <span>TCP <b>{{ server.tcp_conn ?? 0 }}</b></span>
                <span>UDP <b>{{ server.udp_conn ?? 0 }}</b></span>
              </div>
              <ChartExpandButton :expanded="isChartExpanded('conn')" @toggle="toggleChartExpanded('conn')" />
            </div>
            <div class="detail-chart-body"><canvas ref="connChartRef"></canvas></div>
          </section>

          <section ref="latencySectionRef" v-show="hasPingData" class="detail-chart-card detail-latency" :class="{ 'detail-expanded': isChartExpanded('ping') }">
            <div class="detail-chart-header">
              <h2>{{ trans.latencyMonitor }}</h2>
              <ChartExpandButton :expanded="isChartExpanded('ping')" @toggle="toggleChartExpanded('ping')" />
            </div>
            <ul class="detail-summary" :aria-label="trans.latencySummaryTitle || 'Latency Summary'">
              <li v-for="line in pingLines" :key="line.key">
                <b>{{ line.label }}</b> ·
                <span :class="latencyTone(line.rawAvg ?? line.avg, line.rawAvgLoss ?? line.avgLoss)">
                  {{ trans.latencyAvg || (isChinese ? '均' : 'Avg') }}
                  {{ line.avg === null ? trans.timeout || (isChinese ? '超时' : 'Timeout') : formatLatencyMs(line.avg) }}
                </span>
                <template v-if="line.hasPingSamples">
                  <span>/ {{ trans.latencyMin || (isChinese ? '最小' : 'Min') }} {{ formatLatencyMs(line.min) }}</span>
                  <span>/ {{ trans.latencyMax || (isChinese ? '最大' : 'Max') }} {{ formatLatencyMs(line.max) }}</span>
                </template>
                <span v-if="line.hasLossSamples || line.lossTimeoutCount > 0">/ {{ trans.latencyAvgLoss || (isChinese ? '丢包' : 'Loss') }}
                  <b :class="lossTone(line.rawAvgLoss ?? line.avgLoss)">{{ formatLoss(line.avgLoss) }}</b>
                </span>
              </li>
            </ul>
            <div class="detail-chart-body"><canvas ref="pingChartRef"></canvas></div>
          </section>

          <section v-show="hasLossData" class="detail-chart-card" :class="{ 'detail-expanded': isChartExpanded('loss') }">
            <div class="detail-chart-header">
              <h2>{{ trans.packetLoss || 'Packet Loss' }}</h2>
              <ChartExpandButton :expanded="isChartExpanded('loss')" @toggle="toggleChartExpanded('loss')" />
            </div>
            <ul class="detail-summary">
              <li v-for="line in lossLines" :key="line.key">
                {{ line.label }} <b :class="lossTone(line.rawAvgLoss ?? line.avgLoss)">{{ formatLoss(line.avgLoss) }}</b>
              </li>
            </ul>
            <div class="detail-chart-body"><canvas ref="lossChartRef"></canvas></div>
          </section>
        </div>
      </template>
    </main>

    <Footer />

    <dialog ref="loginDialog" class="detail-modal-dialog" aria-labelledby="detail-login-title" @close="showLoginModal = false">
      <h2 id="detail-login-title">{{ trans.loginRequiredTitle || trans.login || 'Login Required' }}</h2>
      <p>{{ trans.loginRequired }}</p>
      <div class="detail-modal-actions">
        <button type="button" @click="showLoginModal = false">{{ trans.cancel }}</button>
        <button type="button" class="detail-primary" @click="goToLogin">{{ trans.login || 'Login' }}</button>
      </div>
    </dialog>

    <LiveConnectionTimeoutModal
      class="detail-modal-overlay"
      :aria-labelledby="null"
      :aria-label="trans.liveConnectionTimeoutTitle || 'Connection timed out'"
      :show="showLiveTimeoutModal"
      :trans="trans"
      @close="closeLiveConnection"
      @continue="continueLiveConnection"
    />
  </div>
</template>

<script setup>
import { ref, shallowRef, computed, inject, onMounted, onUnmounted, watch, nextTick, h } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import GlassNavbar from '../components/GlassNavbar.vue'
import Footer from '../components/Footer.vue'
import OsIcon from '../components/OsIcon.vue'
import LiveConnectionTimeoutModal from '../components/LiveConnectionTimeoutModal.vue'
import { fetchServerDetail, fetchAllHistory, fetchConfig, formatBytes, createLiveSocket, getFlagRegionCode, isServerOnline, normalizeLiveSocketTimeoutMinutes } from '../utils/api.js'
import { authStorageChange, getAuthRequestSeq, getAuthVersion, getLastAuthSeq, getLastAuthorization, getLastNotifySeq, isAdminLoggedIn } from '../utils/http'
import { isTurnstileValueEnabled, reloadForTurnstile } from '../utils/turnstile'
import { getPingTone, getTrafficUsageBytes, parseLoadAvg } from '../composables/useServerCardData'
import { LONG_TERM_YEARS } from '../utils/finance.js'
import { getApiBases, getPublicAssetUrl, getServerRouteIndex, hasMultipleApiBases, hasConfiguredApiBase } from '../utils/config.js'
import { ADMIN_ENTRY_URL } from '../router/adminEntryUrl.js'
import { Chart, LineController, LineElement, PointElement, CategoryScale, LinearScale, Filler, Tooltip, Legend } from 'chart.js'
import { t, useTranslation, currentLang } from '../utils/i18n'
import { CHART, HISTORY, PING } from '../utils/constants'
import { formatDateTime, normalizeTimestamp as normalizeMetricTimestamp } from '../utils/time.js'
import useTheme from '../composables/useTheme'
import { PING_LINE_DEFS, computeLatencySummary, parseProbeMetric } from '../utils/latencyStats.js'
import { isDisabledProbeMetric } from '../utils/server.js'
import { resolvePlaybackCursor } from '../utils/playback.js'
import { normalizeThemeOptions } from '../utils/themeOptions.js'
import { activateSiteTheme, getSiteConfig } from '../utils/siteConfig.js'

Chart.register(LineController, LineElement, PointElement, CategoryScale, LinearScale, Filler, Tooltip, Legend)

const route = useRoute()
const router = useRouter()
const appConfig = inject('appConfig', null)

const serverId = route.params.id || new URLSearchParams(window.location.search).get('id')
const bases = getApiBases()
const apiIndex = computed(() => getServerRouteIndex(route.query))

const getInjectedRuntimeConfig = () => apiIndex.value === 0 || Array.isArray(appConfig?.site_configs)
  ? getSiteConfig(appConfig, apiIndex.value) : null

const themeOptions = ref(normalizeThemeOptions(getInjectedRuntimeConfig()?.theme_options))
const lineLabels = shallowRef(getInjectedRuntimeConfig() || {})
const historyRows = shallowRef([])
const summaryServer = shallowRef({})
const historyPending = ref(false)
const historyVerificationFailed = ref(false)
const latencySectionRef = ref(null)
const loginDialog = ref(null)
const loadFailed = ref(false)
let unmounted = false

const server = ref({})
const REALTIME_HISTORY_HOURS = 0.167
const LATEST_REPORT_MAX_REPLAY_DELAY = 120000
const REPORT_CHART_UPDATE_INTERVAL_MS = 30000
const currentHours = ref(REALTIME_HISTORY_HOURS)
const lastUpdateText = ref('')
const config = ref(null)
let detailAuthVersion
let detailGeneration = 0
let inflightDetailSeq = null
const showLoginModal = ref(false)
const showLiveTimeoutModal = ref(false)
const frontendWsTimeoutMinutes = ref(0)
const loading = ref(true)

const trans = useTranslation()
const isChinese = computed(() => currentLang.value.startsWith('zh'))
const backLabel = computed(() => !trans.value.back || trans.value.back === 'cd ..' ? 'Back' : trans.value.back)
const flagFailed = ref(false)
const flagUrl = computed(() => {
  const code = getFlagRegionCode(server.value?.region)
  return code && code !== 'xx' ? getPublicAssetUrl(`flags/${code}.svg`) : ''
})
watch(flagUrl, () => { flagFailed.value = false })
const agentVersion = computed(() => {
  const version = String(server.value.agent_version ?? '').trim().replace(/^(v\s*)+/i, '')
  return version ? `v${version}` : ''
})
const tags = computed(() => [...new Set(String(server.value.tags ?? '').split(',').map(tag => tag.trim()).filter(Boolean))])
const isReported = value => value != null && value !== ''
const hasMonthlyTraffic = computed(() => isReported(server.value.net_rx_monthly) || isReported(server.value.net_tx_monthly))
const formatMiB = value => formatBytes(value * 1024 ** 2)
const formatLatencyMs = value => `${Math.round(value * 10) / 10}ms`

const usageTone = value => value >= 85 ? 'detail-bad' : value >= 60 ? 'detail-warn' : 'detail-good'
const latencyTone = (value, loss = null) => {
  // 详情已过滤无样本线路，均值和丢包均为空时表示只有超时记录。
  if (value === null && loss === null) return 'detail-bad'
  return `detail-${getPingTone(value, loss)}`
}
const lossTone = value => value === null || value >= PING.HIGH_LOSS_PERCENT ? 'detail-bad' : value > 0 ? 'detail-warn' : 'detail-good'
const formatLoss = value => value === null ? trans.value.timeout || 'Timeout' : value.toFixed(1) + '%'

watch(showLoginModal, show => {
  const dialog = loginDialog.value
  if (!dialog) return
  if (show && !dialog.open) dialog.showModal()
  else if (!show && dialog.open) dialog.close()
})

const ChartExpandButton = {
  props: {
    expanded: { type: Boolean, default: false }
  },
  emits: ['toggle'],
  setup(props, { emit }) {
    const getLabel = () => props.expanded ? trans.value.collapseChart : trans.value.expandChart

    return () => h('button', {
      type: 'button',
      class: 'detail-expand-button',
      title: getLabel(),
      'aria-label': getLabel(),
      'aria-pressed': props.expanded ? 'true' : 'false',
      onClick: () => emit('toggle')
    }, [
      h('svg', {
        viewBox: '0 0 24 24',
        width: '16',
        height: '16',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true'
      }, props.expanded
        ? [
            h('polyline', { points: '4 14 10 14 10 20' }),
            h('polyline', { points: '20 10 14 10 14 4' })
          ]
        : [
            h('polyline', { points: '15 3 21 3 21 9' }),
            h('polyline', { points: '9 21 3 21 3 15' }),
            h('line', { x1: '21', y1: '3', x2: '14', y2: '10' }),
            h('line', { x1: '3', y1: '21', x2: '10', y2: '14' })
          ])
    ])
  }
}

const latencySummary = computed(() => computeLatencySummary(historyRows.value, summaryServer.value, lineLabels.value))
const hasPingData = computed(() => latencySummary.value.hasPingData)
const hasLossData = computed(() => latencySummary.value.hasLossData)
const pingLines = computed(() => latencySummary.value.lines.filter(line => line.hasPingSamples || line.timeoutCount > 0))
const lossLines = computed(() => latencySummary.value.lines.filter(line => line.hasLossSamples || line.lossTimeoutCount > 0))

const DISK_IO_FIELDS = ['read_bps', 'write_bps', 'read_iops', 'write_iops', 'await_ms', 'util']
const EMPTY_DISK_IO = Object.freeze(Object.fromEntries(DISK_IO_FIELDS.map(field => [field, 0])))
const hasOwn = (source, key) => Object.prototype.hasOwnProperty.call(source, key)
const isPlainObject = (value) => value && typeof value === 'object' && !Array.isArray(value)
const parseDiskIoValue = (value) => {
  if (value === null || value === undefined || value === '') return null
  const number = Number.parseFloat(value)
  return Number.isFinite(number) ? number : null
}

const isValidDiskIoObject = (disk) => {
  if (!isPlainObject(disk)) return false
  return DISK_IO_FIELDS.some(field => hasOwn(disk, field) && parseDiskIoValue(disk[field]) !== null)
}

const hasValidDiskIoPayload = (source) => {
  if (!isPlainObject(source)) return false
  return isValidDiskIoObject(source.disk)
}

const isDiskIoField = (key) => key === 'disk'

const getDiskIoNumber = (source, field) => {
  if (!source || typeof source !== 'object' || !isValidDiskIoObject(source.disk)) return 0
  const raw = hasOwn(source.disk, field) ? source.disk[field] : null
  return parseDiskIoValue(raw) ?? 0
}

const normalizeDiskIo = (source) => Object.fromEntries(
  DISK_IO_FIELDS.map(field => [field, getDiskIoNumber(source, field)])
)

const diskIoAccessor = (field) => (row) => getDiskIoNumber(row, field)
const formatDiskIoNumber = (value) => {
  const number = Number.parseFloat(value)
  return Number.isFinite(number) ? number.toFixed(1) : '0.0'
}
const formatDiskIoAxisTick = (value) => {
  const number = Number.parseFloat(value)
  if (!Number.isFinite(number)) return '0'
  const abs = Math.abs(number)
  if (abs >= 10000) return `${(number / 1000).toFixed(0)}k`
  if (abs >= 1000) return `${(number / 1000).toFixed(1)}k`
  if (abs >= 100) return number.toFixed(0)
  return number.toFixed(1)
}

const timeOptions = [
  { hours: REALTIME_HISTORY_HOURS, label: '10m' },
  { hours: 0.5, label: '30m' },
  { hours: 1, label: '1h' },
  { hours: 6, label: '6h' },
  { hours: 12, label: '12h' },
  { hours: 24, label: '24h' },
  { hours: 48, label: '2d' },
  { hours: 96, label: '4d' },
  { hours: 168, label: '7d' }
]

const now = ref(Date.now())
let clockTimer
const isOnline = computed(() => isServerOnline(server.value, now.value))

const cpuPercent = computed(() => (parseFloat(server.value.cpu) || 0).toFixed(1))

const parseGpuInfo = (raw) => {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch { return [] }
  }
  return []
}

const gpuInfoList = computed(() => parseGpuInfo(server.value?.gpu_info))

const gpuInfoText = computed(() => {
  const list = gpuInfoList.value
  if (list.length === 0) return server.value.gpu_info || 'N/A'
  return list.map(g => g.name || g.id || 'GPU').join(' / ')
})

const gpuPercentText = computed(() => {
  const list = gpuInfoList.value
  if (list.length === 0) return '0.0%'
  const formatUtil = (info) => {
    if (info === null || info === undefined) return 'N/A'
    const v = parseFloat(info)
    return Number.isNaN(v) ? 'N/A' : `${v.toFixed(1)}%`
  }
  if (list.length === 1) return formatUtil(list[0].info)
  return list.map(g => formatUtil(g.info)).join(' / ')
})

const gpuDetailValue = (g, field) => {
  if (!g) return null
  const v = parseFloat(g[field])
  return Number.isNaN(v) ? null : v
}

// 旧版 Agent 不上报这些扩展字段，缺失时隐藏对应图表
const hasGpuMemData = computed(() => gpuInfoList.value.some(g => gpuDetailValue(g, 'mem_used') !== null))
const hasGpuClockData = computed(() => gpuInfoList.value.some(g => gpuDetailValue(g, 'sm_clock') !== null))
const hasGpuPowerData = computed(() => gpuInfoList.value.some(g => gpuDetailValue(g, 'power') !== null))

const gpuMemText = computed(() => {
  const list = gpuInfoList.value
  if (list.length === 0) return 'N/A'
  return list.map(g => {
    const used = gpuDetailValue(g, 'mem_used')
    if (used === null) return 'N/A'
    const total = gpuDetailValue(g, 'mem_total')
    return total !== null ? `${formatBytes(used * 1024 * 1024)} / ${formatBytes(total * 1024 * 1024)}` : formatBytes(used * 1024 * 1024)
  }).join(' / ')
})

const gpuClockText = computed(() => {
  const list = gpuInfoList.value
  if (list.length === 0) return 'N/A'
  return list.map(g => {
    const v = gpuDetailValue(g, 'sm_clock')
    return v === null ? 'N/A' : `${Math.round(v)} MHz`
  }).join(' / ')
})

const gpuPowerText = computed(() => {
  const list = gpuInfoList.value
  if (list.length === 0) return 'N/A'
  return list.map(g => {
    const v = gpuDetailValue(g, 'power')
    return v === null ? 'N/A' : `${v.toFixed(1)} W`
  }).join(' / ')
})

const percentAccessor = (usedField, totalField) => row => {
  const total = Number.parseFloat(row[totalField])
  const used = Number.parseFloat(row[usedField])
  return total > 0 && Number.isFinite(used) ? used / total * 100 : 0
}
const ramUsage = percentAccessor('ram_used', 'ram_total')
const diskUsage = percentAccessor('disk_used', 'disk_total')
const ramPercent = computed(() => ramUsage(server.value).toFixed(2))
const diskPercent = computed(() => diskUsage(server.value).toFixed(2))
const diskIo = computed(() => hasValidDiskIoPayload(server.value) ? normalizeDiskIo(server.value) : EMPTY_DISK_IO)
const hasGpuData = computed(() => gpuInfoList.value.length > 0)

const expiry = computed(() => {
  const date = server.value.expire_date
  const days = Math.ceil((new Date(date).getTime() - now.value) / 86400000)
  if (!date || !Number.isFinite(days) || days > LONG_TERM_YEARS * 365) {
    return { text: trans.value.longTerm || 'Long-term' }
  }
  if (days <= 0) return { text: trans.value.expired || 'Expired', tone: 'detail-bad' }
  const pattern = trans.value.expireInDays || (isChinese.value ? '{days} 天' : days === 1 ? '{days} day' : '{days} days')
  return { text: pattern.replace('{days}', String(days)), tone: days <= 7 ? 'detail-warn' : '' }
})

const cpuChartRef = ref(null)
const gpuChartRef = ref(null)
const gpuMemChartRef = ref(null)
const gpuClockChartRef = ref(null)
const gpuPowerChartRef = ref(null)
const ramChartRef = ref(null)
const diskChartRef = ref(null)
const diskIoChartRef = ref(null)
const netChartRef = ref(null)
const procChartRef = ref(null)
const connChartRef = ref(null)
const pingChartRef = ref(null)
const lossChartRef = ref(null)
const loadChartRef = ref(null)
const historyLoaded = ref(false)
const hasDiskIoData = ref(false)

const charts = {}
const chartsReady = ref(false)
const expandedCharts = ref({})
let databaseUpgradeAlertShown = false
let lastReportChartUpdateTime = 0

const isChartExpanded = (key) => !!expandedCharts.value[key]

const resizeChartAfterLayout = (key) => {
  nextTick(() => {
    requestAnimationFrame(() => {
      const chart = charts[key]
      if (!chart) return
      if (typeof chart.resize === 'function') chart.resize()
      chart.update('none')
    })
  })
}

const toggleChartExpanded = (key) => {
  expandedCharts.value = {
    ...expandedCharts.value,
    [key]: !expandedCharts.value[key]
  }
  resizeChartAfterLayout(key)
}

const markDiskIoDataAvailable = (source) => {
  const hasReadableData = hasValidDiskIoPayload(source)
  if (hasReadableData) hasDiskIoData.value = true
  return hasReadableData
}

for (const [key, visible] of Object.entries({
  ping: hasPingData, loss: hasLossData, diskIo: hasDiskIoData, gpu: hasGpuData,
  gpuMem: hasGpuMemData, gpuClock: hasGpuClockData, gpuPower: hasGpuPowerData
})) {
  watch(visible, show => {
    if (show) resizeChartAfterLayout(key)
  })
}

watch([() => route.query.focus, historyLoaded, hasPingData], async ([focus, loaded, visible]) => {
  if (focus !== 'latency' || !loaded || !visible) return
  await nextTick()
  latencySectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
})

const trafficUsageBytes = computed(() => getTrafficUsageBytes(server.value))

const safeDestroyCharts = () => {
  lastGpuSignature = ''
  try {
    for (const key of Object.keys(charts)) {
      if (charts[key]) { charts[key].destroy(); charts[key] = null }
    }
  } catch (e) { /* ignore */ }
}

const loadValues = computed(() => parseLoadAvg(server.value.load_avg).map(value => value.toFixed(2)))

const formatUptime = (bootTime) => {
  const bootTimeMs = normalizeMetricTimestamp(bootTime)
  if (!bootTimeMs) return 'N/A'

  const diffMs = now.value - bootTimeMs

  if (diffMs < 0) return 'N/A'

  const seconds = Math.floor(diffMs / 1000)
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)

  const hoursStr = String(hours).padStart(2, '0')
  const minutesStr = String(minutes).padStart(2, '0')

  if (days > 0) {
    return `${days}${days === 1 ? trans.value.day : trans.value.days}, ${hoursStr}:${minutesStr}`
  } else {
    return `${hoursStr}:${minutesStr}`
  }
}

const formatTimestamp = (bootTime) => {
  const bootTimeMs = normalizeMetricTimestamp(bootTime)
  if (!bootTimeMs) return 'N/A'
  return formatDateTime(bootTimeMs)
}

const hexToRgba = (hex, alpha) => {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const getChartTimestamp = (point) => {
  const ts = Number(point?.x ?? point)
  return Number.isFinite(ts) ? ts : 0
}

const createChartPoint = (timestamp, y) => ({
  x: String(timestamp),
  y
})

const formatChartAxisTime = (value) => {
  const ts = Number(value)
  if (!Number.isFinite(ts)) return String(value || '')
  const date = new Date(ts)
  const pad = (num) => String(num).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (currentHours.value <= 1) return `${time}:${pad(date.getSeconds())}`
  if (currentHours.value <= 3) return time
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

const syncChartLabels = (chart) => {
  if (!chart) return
  const seen = new Set()
  const labels = []
  for (const dataset of chart.data.datasets || []) {
    for (const point of dataset.data || []) {
      const ts = getChartTimestamp(point)
      if (!ts) continue
      const label = String(ts)
      if (!seen.has(label)) {
        seen.add(label)
        labels.push(label)
      }
    }
  }
  labels.sort((a, b) => Number(a) - Number(b))
  chart.data.labels = labels
}

const CHART_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif'
const SERIES_COLORS = {
  teal: ['#34d3b1', '#068673'], gold: ['#fbbf66', '#b96b08'],
  blue: ['#65aaff', '#2563eb'], purple: ['#ba9cff', '#8050cc'],
  coral: ['#ff858b', '#dc454c'], cyan: ['#52d5ed', '#087f9f'],
  lime: ['#a4db77', '#56841b'], pink: ['#f390c6', '#bf3982']
}
const lineColors = Object.keys(SERIES_COLORS)
const isLightBodyTheme = () => document.body.classList.contains('light')
const colorDataset = (dataset) => {
  const color = SERIES_COLORS[dataset.seriesColor][isLightBodyTheme() ? 1 : 0]
  dataset.borderColor = color
  dataset.pointBackgroundColor = color
  dataset.backgroundColor = dataset.fill ? hexToRgba(color, 0.14) : 'transparent'
  return dataset
}

const ds = (label, seriesColor, opts = {}) => colorDataset({
  label, data: [], seriesColor, fill: false, tension: 0.3, borderWidth: 2,
  pointRadius: 0, hoverRadius: 5, spanGaps: false, ...opts
})

const probeDatasets = () => PING_LINE_DEFS.map(def => ds(def.defaultLabel, lineColors[def.datasetIndex], {
  pointRadius: context => context.dataset.data.length === 1 ? 3 : 0
}))

const GPU_DETAIL_CHART_KEYS = ['gpu', 'gpuMem', 'gpuClock', 'gpuPower']

const GPU_CHART_FIELD = {
  gpu: 'info',
  gpuMem: 'mem_used',
  gpuClock: 'sm_clock',
  gpuPower: 'power'
}

const gpuFieldAccessor = (gpuId, chartKey) => (d) => {
  const list = parseGpuInfo(d.gpu_info)
  const found = list.find((g, index) => String(g.id ?? index) === String(gpuId))
  if (!found) return null
  return gpuDetailValue(found, GPU_CHART_FIELD[chartKey])
}

const CHART_DEFS = [
  { key: 'cpu', ref: () => cpuChartRef.value, datasets: [ds('CPU', 'teal', { fill: true })], unit: '%' },
  { key: 'gpu', ref: () => gpuChartRef.value, datasets: [], unit: '%', legend: true },
  { key: 'gpuMem', ref: () => gpuMemChartRef.value, datasets: [], legend: true, tickFormat: (v) => formatBytes(v * 1024 * 1024) },
  { key: 'gpuClock', ref: () => gpuClockChartRef.value, datasets: [], unit: ' MHz', legend: true },
  { key: 'gpuPower', ref: () => gpuPowerChartRef.value, datasets: [], unit: ' W', legend: true },
  { key: 'ram', ref: () => ramChartRef.value, datasets: [ds('Memory', 'purple', { fill: true }), ds(trans.value.swapLabel || trans.value.swap || 'Swap', 'gold', { fill: true })], unit: '%', legend: true },
  { key: 'disk', ref: () => diskChartRef.value, datasets: [ds('Disk', 'cyan', { fill: true })], unit: '%' },
  {
    key: 'diskIo',
    ref: () => diskIoChartRef.value,
    datasets: [
      ds('Read', 'teal', { fill: true, yAxisID: 'y', formatValue: (v) => formatBytes(v) + '/s' }),
      ds('Write', 'gold', { fill: true, yAxisID: 'y', formatValue: (v) => formatBytes(v) + '/s' }),
      ds('Read IOPS', 'blue', { yAxisID: 'y1', borderDash: [5, 4], formatValue: (v) => `${formatDiskIoNumber(v)} ops/s` }),
      ds('Write IOPS', 'purple', { yAxisID: 'y1', borderDash: [5, 4], formatValue: (v) => `${formatDiskIoNumber(v)} ops/s` }),
      ds('await', 'pink', { yAxisID: 'y1', borderDash: [2, 4], formatValue: (v) => `${formatDiskIoNumber(v)} ms` }),
      ds('util', 'coral', { yAxisID: 'y1', borderDash: [8, 4], formatValue: (v) => `${formatDiskIoNumber(v)}%` })
    ],
    legend: true,
    tickFormat: (v) => formatBytes(v),
    extraScales: (chartTheme) => ({
      y1: {
        beginAtZero: true,
        position: 'right',
        grid: { color: chartTheme.grid, drawBorder: false, drawOnChartArea: false, tickLength: 0 },
        ticks: {
          color: chartTheme.axis,
          font: { size: 11, family: CHART_FONT },
          padding: 8,
          callback: formatDiskIoAxisTick
        }
      }
    })
  },
  { key: 'proc', ref: () => procChartRef.value, datasets: [ds('Processes', 'pink', { fill: true })] },
  { key: 'net', ref: () => netChartRef.value, datasets: [ds('Download', 'teal', { fill: true }), ds('Upload', 'blue', { fill: true })], legend: true, formatValue: (v) => formatBytes(v) + '/s', tickFormat: (v) => formatBytes(v) },
  { key: 'conn', ref: () => connChartRef.value, datasets: [ds('TCP', 'purple'), ds('UDP', 'pink')], legend: true },
  { key: 'ping', ref: () => pingChartRef.value, datasets: probeDatasets(), unit: ' ms', legend: true },
  { key: 'loss', ref: () => lossChartRef.value, datasets: probeDatasets(), unit: '%', legend: true },
  { key: 'load', ref: () => loadChartRef.value, datasets: [ds(trans.value.load1m || '1 Min', 'teal', { tension: 0.3 }), ds(trans.value.load5m || '5 Min', 'gold', { tension: 0.3 }), ds(trans.value.load15m || '15 Min', 'blue', { tension: 0.3 })], legend: true }
]

const syncProbeChartVisibility = (skipUpdate = false) => {
  for (const [key, lines] of [['ping', pingLines.value], ['loss', lossLines.value]]) {
    const chart = charts[key]
    if (!chart) continue
    let changed = false
    for (const def of PING_LINE_DEFS) {
      const dataset = chart.data.datasets[def.datasetIndex]
      const line = lines.find(item => item.key === def.key)
      if (line && dataset.label !== line.label) {
        dataset.label = line.label
        changed = true
      }
      // 仅在线路可用性变化时重置显隐，保留用户通过图例切换的状态。
      if (dataset.noDataProbe !== !line) {
        dataset.noDataProbe = !line
        chart.setDatasetVisibility(def.datasetIndex, !!line)
        changed = true
      }
    }
    if (changed && !skipUpdate) chart.update('none')
  }
}

watch(latencySummary, () => syncProbeChartVisibility())

let lastGpuSignature = ''

const rebuildGpuChartDatasets = (skipUpdate = false) => {
  const list = gpuInfoList.value
  const signature = JSON.stringify(list.map((g, i) => [g.id ?? i, g.name]))
  if (signature === lastGpuSignature) return
  lastGpuSignature = signature

  for (const chartKey of GPU_DETAIL_CHART_KEYS) {
    const chart = charts[chartKey]
    if (!chart) continue
    const newDatasets = list.map((g, i) => {
      const opts = chartKey === 'gpuMem'
        ? { fill: true, formatValue: (v) => formatBytes(v * 1024 * 1024) }
        : { fill: true }
      const dataset = ds(g.name || `GPU ${i}`, lineColors[i % lineColors.length], opts)
      dataset.gpuId = String(g.id ?? i)
      dataset.data = chart.data.datasets.find(item => item.gpuId === dataset.gpuId)?.data || []
      return dataset
    })
    chart.data.datasets = newDatasets
    if (!skipUpdate) chart.update('none')
  }
}

watch(gpuInfoList, () => {
  if (chartsReady.value) rebuildGpuChartDatasets()
})

const getChartThemeColors = () => {
  const light = isLightBodyTheme()
  const style = window.getComputedStyle(document.body)
  const color = (key, fallback) => style.getPropertyValue(key).trim() || fallback
  const text = color('--text-primary', light ? '#152539' : '#f0f5ff')
  return {
    axis: color('--text-secondary', light ? '#50627a' : '#b7c6db'),
    grid: light ? 'rgba(42, 68, 108, 0.10)' : 'rgba(183, 205, 240, 0.10)',
    tooltip: {
      backgroundColor: light ? 'rgba(255, 255, 255, 0.96)' : 'rgba(17, 26, 43, 0.95)',
      titleColor: color('--accent-primary', color('--accent-green', text)),
      bodyColor: text,
      borderColor: color('--glass-border', light ? 'rgba(59, 79, 110, 0.16)' : 'rgba(200, 219, 255, 0.20)')
    }
  }
}

const initCharts = () => {
  safeDestroyCharts()

  const chartTheme = getChartThemeColors()

  Chart.defaults.font.family = CHART_FONT
  Chart.defaults.font.size = 11
  Chart.defaults.color = chartTheme.axis
  Object.assign(Chart.defaults.plugins.tooltip, chartTheme.tooltip, {
    borderWidth: 1, cornerRadius: 12, padding: 12,
    titleFont: { size: 12, weight: 600, family: CHART_FONT },
    bodyFont: { size: 12, family: CHART_FONT }
  })

  const createChartOptions = (unit = '', showLegend = false, formatCallback = null, tickFormat = null, extraScales = null) => {
    const resolvedExtraScales = typeof extraScales === 'function'
      ? extraScales(chartTheme)
      : (extraScales || {})

    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: CHART.ANIMATION_DURATION, easing: 'easeOutCubic' },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: showLegend,
          position: 'top',
          labels: {
            boxWidth: 10,
            padding: 12,
            font: { size: 11, family: CHART_FONT },
            usePointStyle: true,
            color: chartTheme.axis,
            filter: (legendItem, chartData) => {
              const dataset = chartData.datasets[legendItem.datasetIndex]
              return !dataset?.noDataProbe
            }
          }
        },
        tooltip: {
          ...chartTheme.tooltip,
          callbacks: {
            title: function(items) {
              if (items.length > 0 && items[0].raw) {
                const label = items[0].raw.x ?? items[0].chart?.data?.labels?.[items[0].dataIndex]
                const date = new Date(Number(label))
                return date.toLocaleString(undefined, {
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  hour12: false
                })
              }
              return ''
            },
            label: function(context) {
              let label = context.dataset.label || ''
              if (label) label += ': '
              const value = context.parsed.y
              const datasetFormatter = context.dataset.formatValue
              if (value === null || value === undefined) {
                label += trans.value.timeout || 'Timeout'
              } else if (typeof datasetFormatter === 'function') {
                label += datasetFormatter(value)
              } else if (formatCallback) {
                label += formatCallback(value)
              } else {
                label += typeof value === 'number' ? value.toFixed(2) : value
                label += unit
              }
              return label
            }
          }
        }
      },
      scales: {
        x: {
          type: 'category',
          title: {
            display: false,
            text: '',
            color: chartTheme.axis,
            font: { size: 11, family: CHART_FONT }
          },
          ticks: {
            maxTicksLimit: CHART.MAX_TICKS,
            autoSkipPadding: 16,
            color: chartTheme.axis,
            font: { size: 11, family: CHART_FONT },
            maxRotation: 0,
            padding: 8,
            callback: function(value) {
              return formatChartAxisTime(this.getLabelForValue(value))
            }
          },
          grid: { color: chartTheme.grid, drawBorder: false, tickLength: 0 }
        },
        y: {
          beginAtZero: true,
          grid: { color: chartTheme.grid, drawBorder: false, tickLength: 0 },
          ticks: {
            color: chartTheme.axis,
            font: { size: 11, family: CHART_FONT },
            padding: 8,
            callback: tickFormat || function(value) { return value + unit; }
          }
        },
        ...resolvedExtraScales
      },
      elements: {
        point: { radius: 0, hoverRadius: 5, hitRadius: 10, borderWidth: 0, hoverBorderWidth: 2, hoverBorderColor: '#fff' },
        line: { tension: 0.3, borderWidth: 2, fill: false, spanGaps: false }
      }
    }
  }

  for (const def of CHART_DEFS) {
    const ref = def.ref()
    if (!ref) continue
    charts[def.key] = new Chart(ref.getContext('2d'), {
      type: 'line',
      data: { labels: [], datasets: def.datasets.map(d => colorDataset({ ...d, data: [] })) },
      options: createChartOptions(def.unit || '', def.legend, def.formatValue, def.tickFormat, def.extraScales)
    })
  }

  rebuildGpuChartDatasets()
  syncProbeChartVisibility()
}

const updateChartsTheme = () => {
  if (unmounted) return
  const chartTheme = getChartThemeColors()
  Chart.defaults.color = chartTheme.axis
  Object.assign(Chart.defaults.plugins.tooltip, chartTheme.tooltip)

  Object.values(charts).forEach(chart => {
    if (!chart) return
    chart.data.datasets.forEach(colorDataset)
    Object.assign(chart.options.plugins.tooltip, chartTheme.tooltip)
    if (chart.options.plugins.legend.labels) {
      chart.options.plugins.legend.labels.color = chartTheme.axis
    }

    for (const scale of Object.values(chart.options.scales || {})) {
      if (scale.title) {
        scale.title.color = chartTheme.axis
      }
      if (scale.ticks) {
        scale.ticks.color = chartTheme.axis
      }
      if (scale.grid) {
        scale.grid.color = chartTheme.grid
      }
    }

    chart.update('none')
  })
}

const { onThemeChange } = useTheme()
onThemeChange(updateChartsTheme)

const handleThemeOptionsChanged = (event) => {
  themeOptions.value = normalizeThemeOptions(event.detail)
  requestAnimationFrame(updateChartsTheme)
}

// ≤1h: gap超过5分钟断线; >1h: 按 long_history_points 计算采样间隔，允许点落在桶内不同位置造成的正常漂移
const getHistoryGapBreakMs = (hours = currentHours.value) => {
  if (hours <= 1) return 5 * 60 * 1000
  const configuredPoints = Number(config.value?.long_history_points)
  const samplePoints = HISTORY.LONG_RANGE_POINT_OPTIONS.includes(configuredPoints)
    ? configuredPoints
    : HISTORY.DEFAULT_LONG_RANGE_POINTS
  const expectedIntervalMs = Math.ceil(hours * 60 * 60 * 1000 / samplePoints)
  return Math.max(5 * 60 * 1000, expectedIntervalMs * 1.9)
}

const shouldBreakGap = (prevPoint, nextPoint) => {
  if (!prevPoint || !nextPoint) return false
  const prevTime = Number(prevPoint.x)
  const nextTime = Number(nextPoint.x)
  if (!Number.isFinite(prevTime) || !Number.isFinite(nextTime)) return false
  const gap = nextTime - prevTime
  const breakThreshold = getHistoryGapBreakMs()
  return gap > breakThreshold
}

const applyGapBreak = (data) => {
  if (!data || data.length < 2) return data

  const result = []
  for (let i = 0; i < data.length; i++) {
    result.push(data[i])
    if (i < data.length - 1) {
      if (shouldBreakGap(data[i], data[i + 1])) {
        const currentTime = getChartTimestamp(data[i])
        const nextTime = getChartTimestamp(data[i + 1])
        const gap = nextTime - currentTime
        result.push(createChartPoint(currentTime + gap / 2, null))
      }
    }
  }
  return result
}

const appendPointWithGapBreak = (data, point) => {
  if (!Array.isArray(data)) return [point]
  const lastPoint = data.at(-1)
  if (lastPoint && shouldBreakGap(lastPoint, point)) {
    const lastTime = getChartTimestamp(lastPoint)
    const pointTime = getChartTimestamp(point)
    data.push(createChartPoint(lastTime + (pointTime - lastTime) / 2, null))
  }
  data.push(point)
  return data
}

const fieldAccessor = field => row => {
  const value = Number.parseFloat(row[field])
  return Number.isFinite(value) ? value : null
}

// 历史与实时上报共用取值规则，保留零值；缺测与超时在曲线上都产生断点。
const chartAccessors = {
  cpu: [fieldAccessor('cpu')],
  ram: [ramUsage, percentAccessor('swap_used', 'swap_total')],
  net: [fieldAccessor('net_in_speed'), fieldAccessor('net_out_speed')],
  load: [0, 1, 2].map(i => row => parseLoadAvg(row.load_avg)[i]),
  disk: [diskUsage],
  diskIo: DISK_IO_FIELDS.map(diskIoAccessor),
  proc: [fieldAccessor('processes')],
  conn: [fieldAccessor('tcp_conn'), fieldAccessor('udp_conn')],
  ping: PING_LINE_DEFS.map(def => row => parseProbeMetric(row[def.field])),
  loss: PING_LINE_DEFS.map(def => row => parseProbeMetric(row[def.lossField]))
}

const getChartAccessor = (key, dataset, index) => GPU_DETAIL_CHART_KEYS.includes(key)
  ? gpuFieldAccessor(dataset.gpuId, key)
  : chartAccessors[key][index]

const renderHistory = (rows, includeLatest = true) => {
  if (!server.value) return
  lastReportChartUpdateTime = rows.at(-1)?.timestamp ?? 0
  rebuildGpuChartDatasets(true)
  const latest = includeLatest && normalizeMetricTimestamp(server.value.last_updated)
  const probeRows = rows.length || !latest ? rows : [{ ...server.value, timestamp: latest }]
  const sources = { ping: probeRows, loss: probeRows, diskIo: rows.filter(hasValidDiskIoPayload) }
  hasDiskIoData.value = sources.diskIo.length > 0 || hasValidDiskIoPayload(server.value)

  for (const [key, chart] of Object.entries(charts)) {
    if (!chart) continue
    const source = sources[key] || rows
    chart.data.datasets.forEach((dataset, index) => {
      const read = getChartAccessor(key, dataset, index)
      dataset.data = applyGapBreak(source.map(row => createChartPoint(row.timestamp, read(row) ?? null)))
    })
  }
  if (!sources.diskIo.length && hasDiskIoData.value && latest) appendDiskIoChart(server.value, latest)
  syncProbeChartVisibility(true)
  updateAllChartTimeUnits(currentHours.value)
}

let historyRequest = 0
let latestHistoryStart = 0
let displayedHours = REALTIME_HISTORY_HOURS
let needsHistoryReload = false

const hasRestrictedHistory = () => currentHours.value > 24 || displayedHours > 24

const clearHistory = ({ keepRanges = false } = {}) => {
  historyRequest++
  historyPending.value = false
  if (!keepRanges) historyLoaded.value = false
  needsHistoryReload = keepRanges
  historyRows.value = []
  if (hasRestrictedHistory()) currentHours.value = displayedHours = REALTIME_HISTORY_HOURS
}

const discardRestrictedHistory = () => {
  if (!hasRestrictedHistory()) return
  clearHistory({ keepRanges: true })
  if (chartsReady.value && server.value) renderHistory([], false)
}

const loadAllHistory = async (hours) => {
  const request = ++historyRequest
  latestHistoryStart = request
  needsHistoryReload = false
  const index = apiIndex.value
  const baseUrl = bases[index]
  const authVersion = getAuthVersion(baseUrl)
  const isCurrent = () => !unmounted && index === apiIndex.value && request === historyRequest
  currentHours.value = hours
  historyPending.value = true
  try {
    const allData = await fetchAllHistory(serverId, hours, index, { isCurrent })
    if (!isCurrent() || !server.value) return
    if (hours > 24 && (authVersion !== getAuthVersion(baseUrl) || !isAuthorized())) return discardRestrictedHistory()
    if (hasStaleAuthorizedDetail()) return
    const rows = allData
      .map(row => ({ ...row, timestamp: normalizeMetricTimestamp(row.timestamp), gpu_info: parseGpuInfo(row.gpu_info) }))
      .filter(row => row.timestamp !== null)
      .sort((a, b) => a.timestamp - b.timestamp)
    historyVerificationFailed.value = false
    historyRows.value = allData
    renderHistory(rows)
    displayedHours = hours
  } catch (e) {
    // 旧会话的错误不提示，但仍须撤销本次未成功的范围选择。
    if (isCurrent()) currentHours.value = displayedHours
    if (e?.status === 401) {
      // 本次 401 会先同步撤权并取消历史请求，只有它携带撤权后的新版本。
      if (unmounted || index !== apiIndex.value || request !== latestHistoryStart ||
        e.authVersion == null || e.authVersion !== getAuthVersion(baseUrl)) return
      if (server.value) historyLoaded.value = true
      showLoginModal.value = true
      return
    }
    if (!isCurrent() || authVersion !== getAuthVersion(baseUrl)) return
    if (e?.status === 403 && isTurnstileValueEnabled(getInjectedRuntimeConfig()?.turnstile_enabled)) {
      historyVerificationFailed.value = !reloadForTurnstile()
    } else if (e?.status === 409 || e?.message === 'databaseUpgradeRequired') {
      if (!databaseUpgradeAlertShown) {
        databaseUpgradeAlertShown = true
        alert(t('databaseUpgradeRequired'))
      }
    } else {
      console.error('Load history failed', e)
    }
  } finally {
    if (isCurrent()) {
      historyPending.value = false
      historyLoaded.value = !!server.value
    }
  }
}

const updateAllChartTimeUnits = (hours) => {
  const maxTicks = hours <= 3 ? CHART.MAX_TICKS : CHART.MAX_TICKS_HOUR

  Object.values(charts).forEach(chart => {
    if (chart?.options?.scales?.x) {
      chart.options.scales.x.ticks.maxTicksLimit = maxTicks
      delete chart.options.scales.x.min
      delete chart.options.scales.x.max
    }
    if (chart) {
      syncChartLabels(chart)
      chart.update('none')
    }
  })
}

const appendDataToChart = (key, row, timestamp) => {
  const chart = charts[key]
  if (!chart) return
  const startTime = Date.now() - currentHours.value * 3600000
  let changed = false
  chart.data.datasets.forEach((dataset, index) => {
    if (timestamp <= getChartTimestamp(dataset.data.at(-1))) return
    if (key === 'ping' || key === 'loss') {
      const probeField = key === 'ping' ? PING_LINE_DEFS[index].field : PING_LINE_DEFS[index].lossField
      if (!hasOwn(row, probeField) || isDisabledProbeMetric(row[probeField])) return
    }
    const value = getChartAccessor(key, dataset, index)(row) ?? null
    appendPointWithGapBreak(dataset.data, createChartPoint(timestamp, value))
    dataset.data = dataset.data.filter(point => getChartTimestamp(point) >= startTime).slice(-CHART.MAX_DATA_POINTS)
    changed = true
  })
  if (changed) {
    syncChartLabels(chart)
    chart.update('none')
  }
}

const STATIC_FIELDS = [
  'id', 'name', 'region', 'arch', 'os', 'kernel_version', 'cpu_info', 'cpu_cores', 'expire_date',
  'server_group', 'traffic_limit', 'net_rx_monthly', 'net_tx_monthly', 'boot_time', 'timestamp',
  'ip_v4', 'ip_v6', 'tags', 'agent_version'
]
const REALTIME_SAMPLE_FIELDS = new Set([
  'cpu', 'ram_total', 'ram_used', 'swap_total', 'swap_used',
  'net_in_speed', 'net_out_speed', 'disk'
])
const TIMING_FIELDS = new Set(['last_updated', 'sample_timestamp'])

const isRealtimeHistoryRange = () => currentHours.value === REALTIME_HISTORY_HOURS
const latestReportReplayTimers = new Set()

const clearLatestReportReplayTimers = () => {
  latestReportReplayTimers.forEach(timer => clearTimeout(timer))
  latestReportReplayTimers.clear()
}

const getReplaySampleData = (sample) => {
  if (!sample || typeof sample !== 'object') return null
  return sample.data || sample.payload || sample.metrics || null
}

const buildLiveStatusData = (event) => {
  const receiveTs = Date.now()
  // last_updated 必须使用上报方的时间戳，不能用浏览器接收时间，
  // 否则离线重放缓存上报时会把「最后更新」显示成当前时间。
  const reportTs = normalizeMetricTimestamp(
    event?.data?.last_updated ?? event?.data?.timestamp ?? event?.ts,
    receiveTs
  )
  return {
    ...event.data,
    sample_timestamp: reportTs,
    last_updated: reportTs,
    timestamp: receiveTs
  }
}

const scheduleLatestReportReplay = (event, delay) => {
  const timer = setTimeout(() => {
    latestReportReplayTimers.delete(timer)
    if (!canOpenLiveConnection() || !isRealtimeHistoryRange()) return
    fetchCurrentStatus(buildLiveStatusData(event), {
      mergeMode: 'sample',
      chartMode: 'sample'
    })
  }, delay)
  latestReportReplayTimers.add(timer)
}

const toReplayEvents = (update, messageTs = Date.now()) => {
  if (!update || String(update.serverId) !== String(serverId)) return []
  const samples = Array.isArray(update.samples) ? update.samples : []
  return samples
    .map(sample => {
      const data = getReplaySampleData(sample)
      if (!data) return null
      const ts = normalizeMetricTimestamp(
        sample.ts ?? sample.timestamp ?? data.sample_timestamp ?? data.last_updated ?? data.timestamp ?? update.ts ?? messageTs,
        null
      )
      return ts ? { ts, data } : null
    })
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts)
}

const replayReportUpdate = (update, { messageTs = Date.now(), replayCachedReport = false, includeReportUpdate = true } = {}) => {
  const events = toReplayEvents(update, messageTs)
  if (events.length === 0) return

  const shouldReplaySamples = isRealtimeHistoryRange()
  if (includeReportUpdate) {
    const latestEvent = events[events.length - 1]
    fetchCurrentStatus(buildLiveStatusData(latestEvent), {
      mergeMode: shouldReplaySamples ? 'report' : 'all',
      chartMode: 'report'
    })
  }
  if (!shouldReplaySamples) return

  const reportTs = normalizeMetricTimestamp(update.reportTs ?? update.report_timestamp, messageTs)
  const reportAge = Number(update.reportAgeMs)
  const reportAgeMs = Math.max(0, Number.isFinite(reportAge)
    ? reportAge
    : (reportTs ? Date.now() - reportTs : 0))
  const playbackStartTs = replayCachedReport
    ? resolvePlaybackCursor(events[0].ts, null, { replayCachedReport: true, reportAgeMs })
    : events[0].ts
  if (playbackStartTs === null) return

  let immediateEvent = null
  const futureEvents = []
  for (const event of events) {
    if (event.ts <= playbackStartTs) {
      immediateEvent = event
    } else {
      futureEvents.push(event)
    }
  }

  if (immediateEvent) {
    scheduleLatestReportReplay(immediateEvent, 0)
  }

  for (const event of futureEvents) {
    const delay = Math.max(0, Math.min(event.ts - playbackStartTs, LATEST_REPORT_MAX_REPLAY_DELAY))
    scheduleLatestReportReplay(event, delay)
  }
}

const replayLatestReportUpdates = (detailData) => {
  clearLatestReportReplayTimers()
  const updates = Array.isArray(detailData?.latestReportUpdates) ? detailData.latestReportUpdates : []
  for (const update of updates) {
    replayReportUpdate(update, {
      messageTs: Date.now(),
      replayCachedReport: true,
      includeReportUpdate: false
    })
  }
}

const appendRealtimeSampleCharts = (data, timestamp) => {
  for (const key of ['cpu', 'ram', 'net']) appendDataToChart(key, data, timestamp)
}

const appendDiskIoChart = (data, timestamp) => {
  if (markDiskIoDataAvailable(data)) appendDataToChart('diskIo', data, timestamp)
}

const appendReportCharts = (data, timestamp) => {
  rebuildGpuChartDatasets()
  for (const key of [...GPU_DETAIL_CHART_KEYS, 'disk', 'proc', 'conn', 'ping', 'loss', 'load']) {
    appendDataToChart(key, data, timestamp)
  }
  appendDiskIoChart(data, timestamp)
}

const appendReportChartsThrottled = (data, dataTimestamp) => {
  if (!Number.isFinite(dataTimestamp)) return
  if (lastReportChartUpdateTime && dataTimestamp - lastReportChartUpdateTime < REPORT_CHART_UPDATE_INTERVAL_MS) return

  // WS 只追加图表点，历史统计始终使用当前范围的 REST 快照。
  const startTime = Date.now() - REALTIME_HISTORY_HOURS * 3600000
  if (dataTimestamp < startTime) return
  appendReportCharts(data, dataTimestamp)
  lastReportChartUpdateTime = dataTimestamp
}

const shouldMergeIncomingField = (key, mergeMode) => {
  if (STATIC_FIELDS.includes(key)) return false
  if (mergeMode === 'sample') return REALTIME_SAMPLE_FIELDS.has(key) || TIMING_FIELDS.has(key)
  if (mergeMode === 'report') return isDiskIoField(key) || !REALTIME_SAMPLE_FIELDS.has(key)
  return true
}

const fetchCurrentStatus = async (incomingData, { mergeMode = 'all', chartMode = 'all' } = {}) => {
  try {
    const index = apiIndex.value
    const authVersion = getAuthVersion(bases[index])
    const generation = detailGeneration
    const isCurrent = () => !unmounted && apiIndex.value === index && generation === detailGeneration
    const applyDetail = data => {
      if (!data || (resyncing && (!canRefreshDetail() || authVersion !== getAuthVersion(bases[index])))) return null
      now.value = Date.now()
      config.value = data.sysConfig || null
      detailAuthVersion = authVersion
      summaryServer.value = { ...data }
      server.value = data
      // 详情已接收，随后同步发布的访客权限通知不能中断本次初始化。
      inflightDetailSeq = null
      return data
    }
    let data = incomingData
    if (!data) {
      const pending = fetchServerDetail(serverId, index, { isCurrent, applyDetail })
      const seq = getAuthRequestSeq(bases[index])
      inflightDetailSeq = seq
      try {
        data = await pending
      } finally {
        if (inflightDetailSeq === seq) inflightDetailSeq = null
      }
    }
    if (!data || !isCurrent() || !server.value || (chartsReady.value && !canRefreshDetail())) return null

    const hasValidIncomingDiskIo = markDiskIoDataAvailable(data)
    if (incomingData) {
      for (const key of Object.keys(data)) {
        if (!shouldMergeIncomingField(key, mergeMode)) continue
        if (isDiskIoField(key) && !hasValidIncomingDiskIo) continue
        server.value[key] = data[key]
      }
    } else if (authVersion === getAuthVersion(bases[index]) && config.value?.authorization === false && !isAuthorized()) {
      discardRestrictedHistory()
    }

    const dataTimestamp = normalizeMetricTimestamp(data.last_updated)
    if (dataTimestamp && chartsReady.value && isRealtimeHistoryRange() && !historyPending.value) {
      if (chartMode === 'sample' || chartMode === 'all') appendRealtimeSampleCharts(data, dataTimestamp)
      if (chartMode === 'report' || chartMode === 'all') appendReportChartsThrottled(data, dataTimestamp)
    }

    if (dataTimestamp) lastUpdateText.value = formatDateTime(dataTimestamp)
    return data
  } catch (e) {
    console.error('Update status failed', e)
    return null
  }
}

const detailAuthorization = () => config.value?.authorization ?? server.value?.sysConfig?.authorization
const hasConfirmedCurrentAuth = () => {
  const baseUrl = bases[apiIndex.value]
  return !!baseUrl && getLastAuthSeq(baseUrl) > 0 && getLastAuthorization(baseUrl) === true
}
const hasStaleAuthorizedDetail = () => detailAuthorization() === true &&
  detailAuthVersion !== getAuthVersion(bases[apiIndex.value]) && !hasConfirmedCurrentAuth()

const isAuthorized = () => {
  const baseUrl = bases[apiIndex.value]
  if (!baseUrl || !server.value) return false
  const site = getInjectedRuntimeConfig()
  if (typeof site?.authorization === 'boolean' && !site.config_unavailable) return site.authorization
  // 配置槽仍为空时可使用详情确认的 Cookie 会话，退出后不能复用旧快照。
  const confirmed = detailAuthorization()
  if (typeof confirmed === 'boolean') return confirmed && !hasStaleAuthorizedDetail()
  return !site?.config_unavailable && isAdminLoggedIn(baseUrl)
}

const setTimeRange = (hours) => {
  if (hours === currentHours.value || !timeOptions.some(option => option.hours === hours)) return
  if (hours > 24 && !isAuthorized()) {
    showLoginModal.value = true
    return
  }
  clearLatestReportReplayTimers()
  loadAllHistory(hours)
}

const goToLogin = () => {
  showLoginModal.value = false
  if (hasMultipleApiBases() || hasConfiguredApiBase()) {
    router.push({ path: '/admin', query: { apiIndex: String(apiIndex.value) } })
  } else {
    window.location.assign(ADMIN_ENTRY_URL)
  }
}

let liveSocket = null
let liveConnectionClosedByUser = false
let resyncing = false
let needsVisibilitySync = document.hidden
let initialLoaded = false
let initInProgress = false

// 旧授权失效后仍可请求新的公开详情，只有确认可用的详情才能恢复实时连接。
const canRefreshDetail = () => !unmounted && !document.hidden &&
  !liveConnectionClosedByUser && !showLiveTimeoutModal.value
const canOpenLiveConnection = () => canRefreshDetail() && !loadFailed.value && !hasStaleAuthorizedDetail()

const interruptDetailLoad = () => {
  detailGeneration++
  inflightDetailSeq = null
  initInProgress = resyncing = false
  if (!initialLoaded) {
    loading.value = false
    loadFailed.value = true
  }
}

const discardStaleDetail = (revoked = false, keepRequest = false) => {
  if (detailAuthorization() !== true || (!revoked && !hasStaleAuthorizedDetail())) return false
  initialLoaded = false
  if (keepRequest) loading.value = true
  else interruptDetailLoad()
  liveSocket?.close()
  liveSocket = null
  clearLatestReportReplayTimers()
  chartsReady.value = false
  safeDestroyCharts()
  clearHistory()
  server.value = summaryServer.value = config.value = null
  return true
}

const revokeDetailAccess = (notifySeq = null) => {
  // 旧配置可以撤销已展示的权限，但不能取消之后发出的详情请求。
  const keepRequest = inflightDetailSeq !== null && notifySeq !== null && notifySeq < inflightDetailSeq
  if (discardStaleDetail(true, keepRequest)) return
  if (inflightDetailSeq !== null && !keepRequest) interruptDetailLoad()
  discardRestrictedHistory()
}

const handleStorage = event => {
  const change = authStorageChange(event)
  if (event.key !== null && !(change?.revoked && change.baseUrl === bases[apiIndex.value])) return
  revokeDetailAccess()
}

const handleAuthChanged = ({ detail }) => {
  if (!detail || detail.baseUrl !== bases[apiIndex.value]) return
  if (detail.authorized === true) {
    if (detail.authVersion === getAuthVersion(detail.baseUrl) && detailAuthorization() === true) {
      detailAuthVersion = detail.authVersion
    }
    return
  }
  if (detail.authorized === false) revokeDetailAccess(getLastNotifySeq(detail.baseUrl))
}

const refreshInterrupted = generation => unmounted || generation !== detailGeneration || discardStaleDetail()

const openLiveConnection = () => {
  if (!canOpenLiveConnection()) return
  if (liveSocket) {
    liveSocket.reconnect()
    return
  }
  liveSocket = createLiveSocket(String(serverId), {
    replay: false,
    timeoutMinutes: frontendWsTimeoutMinutes.value,
    onMessage: handleLiveMessage,
    onTimeout: () => {
      if (unmounted) return
      clearLatestReportReplayTimers()
      showLiveTimeoutModal.value = true
    }
  }, apiIndex.value)
}

const handleVisibility = async () => {
  if (document.hidden) {
    needsVisibilitySync = true
    clearLatestReportReplayTimers()
    liveSocket?.close()
    return
  }
  if (!canRefreshDetail() || resyncing || initInProgress) return
  if (!initialLoaded) return init()
  if (!needsVisibilitySync) return
  const generation = detailGeneration
  resyncing = true
  try {
    const latest = await fetchCurrentStatus()
    if (refreshInterrupted(generation) || !canOpenLiveConnection()) return
    // 旧配置撤权时已销毁私有详情的图表，直接用较新的响应重建。
    if (!initialLoaded) return init(latest)
    needsVisibilitySync = false
    if ((!historyLoaded.value || needsHistoryReload) && !historyPending.value) loadAllHistory(REALTIME_HISTORY_HOURS)
    if (latest) replayLatestReportUpdates(latest)
    openLiveConnection()
  } finally {
    if (generation === detailGeneration) resyncing = false
  }
}

const closeLiveConnection = () => {
  showLiveTimeoutModal.value = false
  liveConnectionClosedByUser = true
  clearLatestReportReplayTimers()
  liveSocket?.close()
}

const continueLiveConnection = () => {
  showLiveTimeoutModal.value = false
  liveConnectionClosedByUser = false
  if (needsVisibilitySync) handleVisibility()
  else openLiveConnection()
}

const handleLiveMessage = (msg) => {
  if (!canOpenLiveConnection() || msg?.type !== 'batchUpdate') return
  const updates = Array.isArray(msg.updates) ? msg.updates : []
  const matchedUpdates = updates.filter(update => update && String(update.serverId) === String(serverId))
  if (matchedUpdates.length === 0) return

  clearLatestReportReplayTimers()
  const messageTs = normalizeMetricTimestamp(msg.ts, Date.now())
  for (const update of matchedUpdates) {
    replayReportUpdate(update, { messageTs })
  }
}

const loadThemeOptionsFromConfig = async () => {
  try {
    const index = apiIndex.value
    const isCurrent = () => !unmounted && apiIndex.value === index
    const runtimeConfig = appConfig ? getInjectedRuntimeConfig() : await fetchConfig(index, isCurrent)
    if (!isCurrent()) return
    activateSiteTheme(runtimeConfig)
    if (!runtimeConfig) return
    lineLabels.value = runtimeConfig
    frontendWsTimeoutMinutes.value = normalizeLiveSocketTimeoutMinutes(runtimeConfig.frontend_ws_timeout_minutes)
    themeOptions.value = normalizeThemeOptions(runtimeConfig.theme_options)
  } catch (e) {
    console.warn('Detail theme config unavailable', e)
  }
}

let themeConfigPromise
const init = async (detail) => {
  if (initialLoaded || initInProgress || !canRefreshDetail()) return
  if (apiIndex.value < 0) {
    loading.value = false
    loadFailed.value = true
    return
  }
  if (!serverId || String(serverId).toLowerCase() === 'all') {
    router.push('/')
    return
  }
  const generation = detailGeneration
  initInProgress = true
  needsVisibilitySync = false
  loading.value = true
  loadFailed.value = false
  let initialData
  try {
    const [data] = await Promise.all([
      detail === undefined ? fetchCurrentStatus() : detail,
      themeConfigPromise ??= loadThemeOptionsFromConfig()
    ])
    if (refreshInterrupted(generation)) return
    initialData = data
    loadFailed.value = !initialData
    loading.value = false
    if (initialData) {
      await nextTick()
      if (refreshInterrupted(generation)) return
      initCharts()
      chartsReady.value = true
      await loadAllHistory(currentHours.value)
      if (refreshInterrupted(generation)) return
      initialLoaded = true
    }
  } finally {
    if (generation === detailGeneration) initInProgress = false
  }
  if (!canOpenLiveConnection()) return
  if (needsVisibilitySync) return handleVisibility()
  if (!initialLoaded) return
  replayLatestReportUpdates(initialData)
  openLiveConnection()
}

onMounted(() => {
  window.addEventListener('storage', handleStorage)
  window.addEventListener('cfsm-auth-changed', handleAuthChanged)
  window.addEventListener('theme-options-changed', handleThemeOptionsChanged)
  document.addEventListener('visibilitychange', handleVisibility)
  // 上报中断后也能按时间显示离线，仅刷新本地时钟。
  clockTimer = setInterval(() => {
    if (canOpenLiveConnection()) now.value = Date.now()
  }, 30000)
  init()
})

onUnmounted(() => {
  unmounted = true
  clearInterval(clockTimer)
  window.removeEventListener('storage', handleStorage)
  window.removeEventListener('cfsm-auth-changed', handleAuthChanged)
  window.removeEventListener('theme-options-changed', handleThemeOptionsChanged)
  document.removeEventListener('visibilitychange', handleVisibility)
  liveSocket?.close()
  clearLatestReportReplayTimers()
  safeDestroyCharts()
})
</script>

<style scoped>
.detail-page {
  --surface: var(--glass-bg, rgba(20, 30, 49, .69));
  --surface-strong: var(--glass-bg-strong, rgba(24, 36, 57, .94));
  --inset: var(--glass-bg-subtle, rgba(184, 210, 255, .055));
  --edge: var(--glass-border, rgba(207, 226, 255, .12));
  --hover-edge: var(--glass-border-hover, rgba(198, 224, 255, .28));
  --shadow: var(--glass-shadow, 0 12px 36px rgba(0, 8, 24, .16));
  --highlight: var(--accent-primary, var(--accent-green, #78b6ff));
  --highlight-soft: var(--accent-primary-soft, color-mix(in srgb, var(--highlight) 14%, transparent));
  --secondary: var(--text-secondary, #aebed4);
  --muted: var(--text-muted, #9aaec9);
  --gap: clamp(14px, 1.6vw, 24px);
  min-height: 100vh;
  color: var(--text-primary, #edf4ff);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-variant-numeric: tabular-nums;
}

:global(body.light .detail-page) {
  --surface: var(--glass-bg, rgba(255, 255, 255, .74));
  --surface-strong: var(--glass-bg-strong, rgba(255, 255, 255, .96));
  --inset: var(--glass-bg-subtle, rgba(82, 114, 164, .055));
  --edge: var(--glass-border, rgba(54, 80, 120, .12));
  --hover-edge: var(--glass-border-hover, rgba(54, 80, 120, .24));
  --shadow: var(--glass-shadow, 0 12px 36px rgba(39, 59, 93, .08));
  --highlight: var(--accent-primary, var(--accent-green, #235dba));
  --secondary: var(--text-secondary, #51647b);
  --muted: var(--text-muted, #61728a);
  color: var(--text-primary, #17283f);
}

.detail-content {
  padding-block: var(--gap);
}

.detail-back, .detail-ranges, .detail-host-card, .detail-chart-card,
.detail-state, .detail-modal-dialog, .detail-modal-overlay :deep(.live-timeout-dialog) {
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: var(--glass-radius, 22px);
  box-shadow: var(--shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur, 18px));
  backdrop-filter: blur(var(--glass-blur, 18px));
}

.detail-nav, .detail-host-header, .detail-host-name, .detail-badges,
.detail-chart-header, .detail-readings, .detail-summary, .detail-modal-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.detail-nav, .detail-host-header {
  justify-content: space-between;
  margin-bottom: var(--gap);
}

.detail-content button, .detail-modal-dialog button, .detail-modal-overlay :deep(button),
.detail-back, .detail-expand-button {
  font: inherit;
  font-variant-numeric: tabular-nums;
  color: inherit;
  cursor: pointer;
  transition: color .18s, background-color .18s, border-color .18s;
}

.detail-content :focus-visible, .detail-modal-dialog button:focus-visible {
  outline: 2px solid var(--highlight);
  outline-offset: 2px;
}

.detail-back, .detail-ranges {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  min-height: 42px;
  font-weight: 550;
  font-size: 13px;
}

.detail-back {
  gap: 6px;
  padding: 0 18px 0 13px;
  text-decoration: none;
}

.detail-ranges {
  padding: 4px;
  gap: 2px;
  color: var(--secondary);
}

.detail-ranges button {
  min-height: 32px;
  min-width: 44px;
  padding-inline: 12px;
  border-radius: inherit;
  border: none;
  background: transparent;
}

.detail-back:hover, .detail-ranges button:hover {
  border-color: var(--hover-edge);
  background-color: var(--inset);
  color: var(--highlight);
}

.detail-ranges button[aria-pressed="true"],
.detail-badges .detail-group, .detail-modal-actions .detail-primary,
.detail-modal-overlay :deep(.btn-primary) {
  background: var(--highlight-soft);
  color: var(--highlight);
}

.detail-state {
  min-height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--secondary);
}

.detail-spinner {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--edge);
  border-top-color: var(--highlight);
  animation: detail-spin .8s linear infinite;
}

@keyframes detail-spin { to { transform: rotate(360deg); } }

.detail-host-card {
  padding: clamp(16px, 2vw, 30px);
  margin-bottom: var(--gap);
}

.detail-identity, .detail-host-name h1 { min-width: 0; }
.detail-host-name > svg, .detail-flag { flex-shrink: 0; }
.detail-flag { width: 30px; height: 21px; object-fit: cover; border-radius: 4px; }
.detail-host-name :deep(.os-icon-img) { width: 22px; height: 22px; }

.detail-host-name h1 {
  font-size: clamp(20px, 2vw, 26px);
  letter-spacing: -.025em;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.detail-badges { flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.detail-badges:empty { display: none; }

.detail-badges span, .detail-status, .detail-summary li {
  border: 1px solid var(--edge);
  background: var(--inset);
  color: var(--secondary);
  padding: 3px 10px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 999px;
  overflow-wrap: anywhere;
}

.detail-status {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 6px 13px;
  white-space: nowrap;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 8%, transparent);
}

.detail-status::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 10px currentColor;
}

.detail-info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 222px), 1fr));
  gap: 10px;
}

.detail-info-grid > div {
  padding: 12px 15px;
  border-radius: var(--glass-radius-sm, 13px);
  border: 1px solid var(--edge);
  background: var(--inset);
}

.detail-info-grid dt, .detail-reading small {
  color: var(--muted);
  font-size: 12px;
  font-weight: 450;
}

.detail-info-grid dd {
  font-weight: 550;
  overflow-wrap: anywhere;
  margin: 4px 0 0;
}

.detail-charts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--gap);
}

.detail-chart-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: clamp(16px, 1.6vw, 24px);
  transition: border-color .18s;
}

.detail-chart-card:hover { border-color: var(--hover-edge); }
.detail-expanded { grid-column: 1 / -1; }
.detail-latency { scroll-margin-top: 84px; }

.detail-chart-header {
  min-height: 44px;
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}

.detail-chart-header h2 {
  font-size: 16px;
  font-weight: 620;
  margin-right: auto;
  line-height: 1.35;
}

.detail-chart-header strong { font-size: 17px; font-weight: 600; text-align: right; }
.detail-reading { display: grid; text-align: right; }
.detail-readings { flex-wrap: wrap; gap: 4px 12px; color: var(--secondary); font-size: 13px; }
.detail-chart-header .detail-readings { justify-content: flex-end; }
.detail-readings b, .detail-summary b { color: var(--text-primary, inherit); font-weight: 600; }

.detail-content .detail-expand-button {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: 1px solid var(--edge);
  border-radius: 10px;
  background-color: var(--inset);
  color: var(--secondary);
}

.detail-content .detail-expand-button:is(:hover, [aria-pressed="true"]) {
  background: var(--highlight-soft);
  color: var(--highlight);
  border-color: var(--hover-edge);
}

.detail-summary {
  list-style: none;
  flex-wrap: wrap;
  gap: 7px;
}

.detail-summary li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 5px;
  padding: 6px 10px;
  border-radius: var(--glass-radius-sm, 12px);
}

.detail-summary span { white-space: nowrap; }
.detail-content .detail-muted { color: var(--text-muted); }
.detail-content .detail-good { color: var(--semantic-green, var(--accent-green, #21bd8c)); }
.detail-content .detail-warn { color: var(--semantic-yellow, var(--accent-yellow, #e7a333)); }
.detail-content .detail-bad { color: var(--semantic-red, var(--accent-red, #ef646a)); }

.detail-chart-body {
  position: relative;
  flex: 1 0 235px;
  min-width: 0;
  min-height: 235px;
  margin-top: 8px;
}

.detail-expanded .detail-chart-body { min-height: clamp(290px, 42vh, 480px); }

.detail-modal-dialog::backdrop, .detail-modal-overlay {
  background: rgba(6, 13, 27, .44);
  backdrop-filter: blur(8px);
}

.detail-modal-dialog, .detail-modal-overlay :deep(.live-timeout-dialog) {
  background: var(--surface-strong);
  color: inherit;
  font: inherit;
  width: min(420px, 90vw);
  margin: auto;
  padding: 24px;
}

.detail-modal-dialog h2, .detail-modal-overlay :deep(.live-timeout-message strong) {
  font-size: 18px;
  margin-bottom: 10px;
}

.detail-modal-dialog p, .detail-modal-overlay :deep(.live-timeout-message p) { color: var(--secondary); }
.detail-modal-overlay :deep(.modal-header), .detail-modal-overlay :deep(.live-timeout-icon) { display: none; }
.detail-modal-overlay :deep(.live-timeout-message) { background: transparent; border: 0; padding: 0; }

.detail-modal-actions, .detail-modal-overlay :deep(.modal-footer) {
  justify-content: flex-end;
  margin-top: 22px;
  border: 0;
  padding: 0;
}

.detail-modal-actions button, .detail-modal-overlay :deep(.btn) {
  background-color: var(--inset);
  border: 1px solid var(--edge);
  border-radius: var(--glass-radius-sm, 12px);
  padding: 8px 16px;
}

.detail-modal-actions button:hover, .detail-modal-overlay :deep(.btn:hover) { border-color: var(--hover-edge); }

@media (max-width: 880px) {
  .detail-charts-grid { grid-template-columns: minmax(0, 1fr); }
  .detail-info-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 650px) {
  .detail-nav { flex-wrap: wrap; }
  .detail-ranges { width: 100%; gap: 0; }
  .detail-ranges button { flex: 1; min-width: 0; font-size: 12px; padding-inline: 0; }
  .detail-host-header { align-items: flex-start; }
  .detail-host-name { gap: 6px; }
  .detail-status { padding: 4px 9px; }
  .detail-info-grid { gap: 7px; }
  .detail-info-grid > div { padding: 10px; font-size: 13px; }
  .detail-chart-header { display: grid; grid-template-columns: 1fr auto; gap: 7px; }
  .detail-chart-header .detail-expand-button { grid-area: 1 / 2; }
  .detail-chart-header > :is(.detail-readings, .detail-reading, strong) {
    grid-column: 1 / -1;
    justify-content: flex-start;
    text-align: left;
  }
  .detail-reading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
  .detail-reading small { font-size: 11px; }
  .detail-chart-body { flex-basis: 210px; min-height: 210px; }
}

@media (prefers-reduced-motion: reduce) {
  .detail-spinner { animation: none; }
}
</style>
