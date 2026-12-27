import { computed } from 'vue'
import { formatBytes, getFlagRegionCode, isServerOnline } from '../utils/api'
import { getPublicAssetUrl } from '../utils/config'
import { currentLang, useTranslation } from '../utils/i18n'
import { getThreeNetPanelCount } from '../utils/themeOptions'
import { LATENCY_WINDOW, PING } from '../utils/constants'
import { detectCurrencySymbol, formatBillingPrice } from '../utils/server.js'
import { formatDateTime, normalizeTimestamp } from '../utils/time.js'
import {
  calculateFinanceSummary, convertCnyAmount, CURRENCY_SYMBOLS, DEFAULT_EXCHANGE_RATES,
  formatFinanceAmount, LONG_TERM_YEARS, normalizeFinanceCurrency
} from '../utils/finance.js'

export const DEFAULT_SERVER_CARD_CONFIG = {
  show_price: true,
  show_expire: true,
  show_tf: true,
  show_three_net_details: true,
  latency_window: {
    points: LATENCY_WINDOW.POINTS,
    hours: LATENCY_WINDOW.HOURS
  },
  display_mode: 'card'
}

const DAY_MS = 86_400_000

export function parseLoadAvg(raw) {
  const parts = String(raw ?? '').trim().split(/[\s,]+/)
  return [0, 1, 2].map(index => {
    const value = Number.parseFloat(parts[index])
    return Number.isFinite(value) ? value : 0
  })
}

export function normalizeGlassDashboardView(value, fallback = 'card') {
  if (typeof value !== 'string') return fallback
  switch (value.trim().toLowerCase()) {
    case 'bar':
    case 'ring':
    case 'card': return 'card'
    case 'list':
    case 'table': return 'table'
    case 'compact': return 'compact'
    default: return fallback
  }
}

export function resolveDashboardThemeOptions(rawOptions, displayMode) {
  const options = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {}
  const enabled = key => {
    const value = options[key]
    return value !== false && value !== 0 && !(typeof value === 'string' && ['false', '0', 'off', 'no'].includes(value.trim().toLowerCase()))
  }
  return {
    desktop_default_view: normalizeGlassDashboardView(options.desktop_default_view ?? displayMode),
    mobile_default_view: normalizeGlassDashboardView(options.mobile_default_view, 'compact'),
    show_overview: enabled('show_overview'),
    show_overview_online: enabled('show_overview_online'),
    show_overview_speed: enabled('show_overview_speed'),
    show_overview_traffic: enabled('show_overview_traffic'),
    show_overview_value: enabled('show_overview_value'),
    default_currency: typeof options.default_currency === 'string' && options.default_currency.trim().toUpperCase() === 'USD' ? 'USD' : 'CNY',
    three_net_panel_count: getThreeNetPanelCount(options)
  }
}

// 普通字段的空值保留已有数据，探针的 false / null / 0 都有独立含义。
export function mergeServerIncremental(existing, incoming, timingFields = {}) {
  return applyServerIncremental({ ...existing }, incoming, timingFields)
}

// 首页需直接修改响应式对象，否则 Object.assign 写回时无法清除上一轮遗留的探针字段。
export function applyServerIncremental(merged, incoming, timingFields = {}) {
  for (const source of [incoming, timingFields]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value === undefined || key === '__proto__') continue
      if ((key === 'ping' || key === 'loss') && !Array.isArray(value)) continue
      if (value === null && !key.startsWith('ping_') && !key.startsWith('loss_') &&
          merged[key] !== undefined && merged[key] !== null) continue
      const peer = probePeers.get(key)
      if (peer && source[peer] === undefined) delete merged[peer]
      merged[key] = value
    }
  }
  return merged
}

export function serverFilterKey(server, dimension) {
  if (dimension === 'region') {
    const region = String(server.region || '').trim().toLowerCase()
    return region && region !== 'xx' ? region : 'unknown'
  }
  return String(server.server_group || '').trim() || 'ungrouped'
}

const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const ramUsage = s => s.ram_total > 0 ? Number(s.ram_used || 0) / s.ram_total : 0
const speed = s => (Number(s.net_in_speed) || 0) + (Number(s.net_out_speed) || 0)

export function filterAndSortServers(servers, {
  searchQuery = '', filterDimension = 'group', currentFilter = 'all', sortBy = 'default', now = Date.now()
} = {}) {
  const query = String(searchQuery || '').trim().toLowerCase()
  const filter = filterDimension === 'region' ? currentFilter.toLowerCase() : currentFilter
  const result = (Array.isArray(servers) ? servers : []).filter(server => {
    if (filter !== 'all' && serverFilterKey(server, filterDimension) !== filter) return false
    return !query || [server.name, server.tags, server.server_group, server.region, server.os]
      .some(field => String(field ?? '').toLowerCase().includes(query))
  })
  const expiryOrder = server => {
    const remaining = Date.parse(server.expire_date) - now
    return Number.isFinite(remaining) ? remaining : Infinity
  }
  switch (sortBy) {
    case 'name': return result.sort((a, b) => nameOrder.compare(a.name || '', b.name || ''))
    case 'cpu': return result.sort((a, b) => (Number(b.cpu) || 0) - (Number(a.cpu) || 0))
    case 'ram': return result.sort((a, b) => ramUsage(b) - ramUsage(a))
    case 'speed': return result.sort((a, b) => speed(b) - speed(a))
    case 'expire': return result.sort((a, b) => expiryOrder(a) - expiryOrder(b))
    default: return result.sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
  }
}

export function calcResetDaysLeft(resetDay, nowMs = Date.now()) {
  if (typeof resetDay !== 'number' && typeof resetDay !== 'string') return null
  const day = Number(resetDay)
  const today = new Date(nowMs)
  if (!Number.isInteger(day) || day < 1 || day > 31 || !Number.isFinite(today.getTime())) return null
  // 取本地日历的年月日，用 UTC 日序做差，避免夏令时切换带来的 23/25 小时日。
  const year = today.getFullYear()
  const month = today.getMonth()
  const start = Date.UTC(year, month, today.getDate())
  const reset = m => Date.UTC(year, m, Math.min(day, new Date(Date.UTC(year, m + 1, 0)).getUTCDate()))
  const thisMonth = reset(month)
  return ((thisMonth < start ? reset(month + 1) : thisMonth) - start) / DAY_MS
}

export function formatServerRemainingValue(server, currency = 'CNY', exchangeRates = DEFAULT_EXCHANGE_RATES, nowMs = Date.now()) {
  const { remainingValueCNY } = calculateFinanceSummary([server], exchangeRates, nowMs)
  if (!(remainingValueCNY > 0)) return null
  const format = code => formatFinanceAmount(convertCnyAmount(remainingValueCNY, code, exchangeRates), code)
  const original = normalizeFinanceCurrency(server.currency || detectCurrencySymbol(server.price))
  const active = normalizeFinanceCurrency(currency)
  const amounts = new Map([...new Set([original, 'CNY', 'USD', active])].map(code => [code, format(code)]))
  const text = code => amounts.get(code).symbol + amounts.get(code).value
  return {
    ...amounts.get(active),
    formatted: text(active),
    cnyFormatted: text('CNY'),
    usdFormatted: text('USD'),
    tooltip: [...new Set([original, 'CNY', 'USD'])].map(code => `${code} ${text(code)}`).join(' · ')
  }
}

// 首页三网面板的候选节点，按展示优先级排列。
const THREE_NET_DEFS = [
  { key: 'ct', pingField: 'ping_ct', lossField: 'loss_ct', nameKey: 'custom_ct_name', labelKey: 'customCt', fallbackLabel: 'CT' },
  { key: 'cu', pingField: 'ping_cu', lossField: 'loss_cu', nameKey: 'custom_cu_name', labelKey: 'customCu', fallbackLabel: 'CU' },
  { key: 'cm', pingField: 'ping_cm', lossField: 'loss_cm', nameKey: 'custom_cm_name', labelKey: 'customCm', fallbackLabel: 'CM' },
  { key: 'bd', pingField: 'ping_bd', lossField: 'loss_bd', nameKey: 'custom_bd_name', labelKey: null, fallbackLabel: 'BGP' },
  { key: 'node_1', pingField: 'ping_node_1', lossField: 'loss_node_1', nameKey: 'node_1_name', labelKey: null, fallbackLabel: 'Node 1' },
  { key: 'node_2', pingField: 'ping_node_2', lossField: 'loss_node_2', nameKey: 'node_2_name', labelKey: null, fallbackLabel: 'Node 2' },
  { key: 'node_3', pingField: 'ping_node_3', lossField: 'loss_node_3', nameKey: 'node_3_name', labelKey: null, fallbackLabel: 'Node 3' },
  { key: 'node_4', pingField: 'ping_node_4', lossField: 'loss_node_4', nameKey: 'node_4_name', labelKey: null, fallbackLabel: 'Node 4' }
]

const probePeers = new Map(THREE_NET_DEFS.flatMap(({ pingField, lossField }) => [
  [pingField, lossField], [lossField, pingField]
]))

const normalizeLatencyTimestamp = (value, fallback = 0) => {
  const timestamp = Number(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return fallback
  return timestamp < 10000000000 ? timestamp * 1000 : timestamp
}

const normalizeProbeMetricValue = (value) => {
  if (value === false || value === 'false') return false
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

const formatPercentValue = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '--'
  return `${Number.isInteger(number) ? number : number.toFixed(1)}%`
}

const trimFixed = (value, digits = 1) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  return number.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

const formatCount = (value) => {
  const number = Number.parseInt(value, 10)
  if (!Number.isFinite(number) || number < 0) return '0'
  return number.toLocaleString('en-US')
}

export const getTrafficUsageBytes = (server) => {
  const rx = parseFloat(server.net_rx_monthly) || 0
  const tx = parseFloat(server.net_tx_monthly) || 0
  const calcType = server.traffic_calc_type || 'total'
  if (calcType === 'dl') return rx
  if (calcType === 'ul') return tx
  if (calcType === 'max') return Math.max(rx, tx)
  return rx + tx
}

export const calcTrafficUsagePercent = (server) => {
  const limit = parseFloat(server.traffic_limit) || 0
  if (limit <= 0) return 0
  const limitBytes = limit * 1024 * 1024 * 1024
  const usedBytes = getTrafficUsageBytes(server)
  return (usedBytes / limitBytes) * 100
}

const clampPercent = (value) => {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.max(0, Math.min(100, num))
}

export const getUsageColor = (percent) => {
  const p = clampPercent(percent)
  if (p >= 85) return 'var(--accent-red)'
  if (p >= 60) return 'var(--accent-yellow)'
  return 'var(--accent-green)'
}

const neutralProbeColor = 'rgba(255, 255, 255, 0.08)'
const isMissingProbeMetric = value => value === null || value === undefined || value === ''
const isPingDisabled = value => value === false || value === 'false'

export function isPingValid(ping, loss = null) {
  if (isPingDisabled(ping) || isPingDisabled(loss)) return false
  const val = normalizeProbeMetricValue(ping)
  return Number.isFinite(val) && val >= 0
}

export function getProbeStatus(ping, loss) {
  if (isPingDisabled(ping) || isPingDisabled(loss)) return 'disabled'
  if (isPingValid(ping)) return 'value'
  // 首页用 null/null 占位空桶。只上报 ping: null 则是一次明确的超时。
  if (ping === null && loss !== null) return 'timeout'
  if (normalizeProbeMetricValue(loss) >= 100) return 'timeout'
  return 'no-sample'
}

export function getPingTone(ping, loss) {
  const status = getProbeStatus(ping, loss)
  if (status === 'disabled') return 'muted'
  const lossPercent = normalizeProbeMetricValue(loss)
  if (status === 'timeout' || lossPercent >= PING.HIGH_LOSS_PERCENT) return 'bad'
  if (lossPercent > 0) return 'warn'
  if (status === 'no-sample') return 'muted'
  return ping >= PING.STABLE_WARNING_THRESHOLD ? 'warn' : 'good'
}

export function getPingColor(ping, loss, neutral = neutralProbeColor) {
  switch (getPingTone(ping, loss)) {
    case 'good': return 'var(--accent-green)'
    case 'warn': return 'var(--accent-yellow)'
    case 'bad': return 'var(--accent-red)'
    default: return neutral
  }
}

export function getLossColor(loss, neutral = neutralProbeColor) {
  const value = normalizeProbeMetricValue(loss)
  if (value === null || value === false) return neutral
  if (value <= 0) return 'var(--accent-green)'
  if (value < PING.HIGH_LOSS_PERCENT) return 'var(--accent-yellow)'
  return 'var(--accent-red)'
}

const shortDuration = (elapsedMs, zh) => {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return ''
  const minutes = Math.floor(elapsedMs / 60000)
  if (minutes >= 1440) return Math.floor(minutes / 1440) + (zh ? ' 天' : 'd')
  if (minutes >= 60) return Math.floor(minutes / 60) + (zh ? ' 小时' : 'h')
  if (minutes > 0) return minutes + (zh ? ' 分钟' : 'm')
  return Math.floor(elapsedMs / 1000) + (zh ? ' 秒' : 's')
}

const validCount = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : null
}

export function useServerCardData(props) {
  const trans = useTranslation()
  const isZh = computed(() => currentLang.value.startsWith('zh'))
  const currentTime = computed(() => normalizeTimestamp(props.now ?? props.server.current_timestamp, Date.now()))
  const regionCode = computed(() => getFlagRegionCode(props.server.region))
  const flagUrl = computed(() => /^[a-z]{2}$/.test(regionCode.value) && regionCode.value !== 'xx'
    ? getPublicAssetUrl(`flags/${regionCode.value}.svg`) : '')
  const isOnline = computed(() => Boolean(isServerOnline(props.server, currentTime.value)))
  const statusColor = computed(() => isOnline.value ? 'var(--accent-green)' : 'var(--accent-red)')
  const statusText = computed(() => isOnline.value ? trans.value.online : trans.value.offline)

  const cpuPercent = computed(() => clampPercent(Number.parseFloat(props.server.cpu || 0) || 0))
  const cpuCores = computed(() => parseInt(props.server.cpu_cores) || 0)
  const ramPercent = computed(() => clampPercent(ramUsage(props.server) * 100))
  const swapTotal = computed(() => Number.parseFloat(props.server.swap_total) || 0)
  const swapUsed = computed(() => Number.parseFloat(props.server.swap_used) || 0)
  const hasSwapData = computed(() => swapTotal.value > 0)
  const swapPercent = computed(() => hasSwapData.value ? clampPercent((swapUsed.value / swapTotal.value) * 100) : 0)
  const diskPercent = computed(() => {
    const total = Number.parseFloat(props.server.disk_total) || 0
    if (total > 0) {
      return clampPercent(((Number.parseFloat(props.server.disk_used) || 0) / total) * 100)
    }
    return 0
  })

  const trafficLimitSummary = computed(() => {
    const limitGb = Number.parseFloat(props.server.traffic_limit) || 0
    if (limitGb <= 0) return null
    const limitBytes = limitGb * 1024 * 1024 * 1024
    const usedBytes = getTrafficUsageBytes(props.server)
    return {
      usedBytes,
      limitBytes,
      percent: (usedBytes / limitBytes) * 100
    }
  })

  const trafficUsagePercent = computed(() => trafficLimitSummary.value ? trafficLimitSummary.value.percent : 0)
  const trafficUsagePercentText = computed(() => trafficUsagePercent.value.toFixed(2))
  const trafficLimitPercentText = computed(() => {
    if (!trafficLimitSummary.value) return '0.0'
    return trafficUsagePercent.value.toFixed(1)
  })
  const trafficLimitText = computed(() => {
    if (trafficLimitSummary.value){
      return `${formatBytes(trafficLimitSummary.value.usedBytes)} / ${formatBytes(trafficLimitSummary.value.limitBytes)}`
    }else{
      return `↓ ${totalRxMonthly.value} ↑ ${totalTxMonthly.value}`
    }
  })

  const tagList = computed(() => String(props.server.tags || '')
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean)
  )
  const tagColorClass = (index) => `tag-color-${index % 6}`
  const hasPublicIPv4 = computed(() => String(props.server.ip_v4 ?? '').trim() === '1')
  const hasPublicIPv6 = computed(() => String(props.server.ip_v6 ?? '').trim() === '1')

  const netInSpeed = computed(() => formatBytes(props.server.net_in_speed))
  const netOutSpeed = computed(() => formatBytes(props.server.net_out_speed))
  const tcpConn = computed(() => formatCount(props.server.tcp_conn))
  const udpConn = computed(() => formatCount(props.server.udp_conn))
  const connPair = computed(() => `${tcpConn.value} / ${udpConn.value}`)
  const connectionsSummary = computed(() => {
    const tcp = validCount(props.server.tcp_conn)
    const udp = validCount(props.server.udp_conn)
    const processes = validCount(props.server.processes)
    const parts = []
    if (tcp !== null) parts.push(`TCP ${formatCount(tcp)}`)
    if (udp !== null) parts.push(`UDP ${formatCount(udp)}`)
    if (processes !== null) parts.push(`${trans.value.processes || (isZh.value ? '进程' : 'Processes')} ${formatCount(processes)}`)
    const template = trans.value.connectionsProcessSummary
    const text = template && parts.length === 3
      ? template.replace('{tcp}', formatCount(tcp)).replace('{udp}', formatCount(udp)).replace('{proc}', formatCount(processes))
      : parts.join(' · ')
    return { tcp, udp, processes, hasAny: parts.length > 0, text }
  })
  const totalRx = computed(() => formatBytes(props.server.net_rx))
  const totalTx = computed(() => formatBytes(props.server.net_tx))
  const totalRxMonthly = computed(() => formatBytes(props.server.net_rx_monthly))
  const totalTxMonthly = computed(() => formatBytes(props.server.net_tx_monthly))
  const priceText = computed(() => {
    const { price, currency, billing_cycle } = props.server
    return formatBillingPrice({ price, currency: CURRENCY_SYMBOLS[currency] || currency, billing_cycle }, currentLang.value)
  })
  const remainingValueInfo = computed(() => formatServerRemainingValue(
    props.server, props.currency, props.exchangeRates, currentTime.value
  ))
  const resetDaysLeft = computed(() => calcResetDaysLeft(props.server.reset_day, currentTime.value))
  const cleanOsText = computed(() => String(props.server.os || '')
    .replace(/\s*GNU\/Linux\b/gi, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/(\d+\.\d+)(?:\.\d+)+/g, '$1')
    .replace(/\s+LTS\b/gi, '')
    .replace(/\s+/g, ' ').trim() || '—')

  const formatDateOnly = (value) => {
    const raw = String(value || '').trim()
    if (!raw) return ''
    const dateOnly = raw.match(/^(\d{4}-\d{2}-\d{2})/)?.[1]
    if (dateOnly) return dateOnly

    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) return ''
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-')
  }

  const expireDateTitle = computed(() => {
    const expireDate = formatDateOnly(props.server.expire_date)
    return expireDate ? `${trans.value.expirationDate || 'Expiration Date'}: ${expireDate}` : ''
  })

  const loadAvg = computed(() => parseLoadAvg(props.server.load_avg))

  const formatUptime = (bootTime, nowTs = Date.now()) => {
    if (!bootTime) return 'N/A'

    let bootTimeMs = null
    if (typeof bootTime === 'string' && !/^\d+$/.test(bootTime)) {
      const parsed = new Date(bootTime)
      if (!Number.isNaN(parsed.getTime())) {
        bootTimeMs = parsed.getTime()
      }
    } else {
      const timestamp = Number.parseInt(bootTime)
      if (Number.isFinite(timestamp)) {
        bootTimeMs = timestamp < 1000000000000 ? timestamp * 1000 : timestamp
      }
    }

    if (!bootTimeMs) return 'N/A'

    const diffMs = nowTs - bootTimeMs
    if (diffMs < 0) return 'N/A'

    const totalSeconds = Math.floor(diffMs / 1000)
    const days = Math.floor(totalSeconds / 86400)
    const hours = Math.floor((totalSeconds % 86400) / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = totalSeconds % 60
    const zh = currentLang.value.startsWith('zh')
    const parts = []

    if (days > 0) parts.push(zh ? `${days}天` : `${days}d`)
    if (hours > 0) parts.push(zh ? `${hours}小时` : `${hours}h`)
    if (minutes > 0) parts.push(zh ? `${minutes}分` : `${minutes}m`)
    if (seconds > 0 || parts.length === 0) parts.push(zh ? `${seconds}秒` : `${seconds}s`)

    return parts.slice(0, 3).join(' ')
  }

  const uptimeText = computed(() => formatUptime(props.server.boot_time, currentTime.value))
  const shortUptimeText = computed(() => {
    const boot = normalizeTimestamp(props.server.boot_time)
    return boot ? shortDuration(currentTime.value - boot, isZh.value) : ''
  })
  const lastReport = computed(() => normalizeTimestamp(props.server.report_timestamp ?? props.server.last_updated))
  const offlineDurationText = computed(() => !isOnline.value && lastReport.value
    ? shortDuration(currentTime.value - lastReport.value, isZh.value) : '')
  const lastReportedText = computed(() => lastReport.value ? formatDateTime(lastReport.value).slice(0, 16) : '')

  const formatMetricUsage = (used, total) => `${formatBytes((Number(used) || 0) * 1024 * 1024)} / ${formatBytes((Number(total) || 0) * 1024 * 1024)}`
  const ramUsageText = computed(() => formatMetricUsage(props.server.ram_used, props.server.ram_total))
  const diskUsageText = computed(() => formatMetricUsage(props.server.disk_used, props.server.disk_total))

  const expireDiff = computed(() => Date.parse(props.server.expire_date) - currentTime.value)
  const expireStatus = computed(() => {
    const diff = expireDiff.value
    if (!Number.isFinite(diff)) return 'none'
    if (diff <= 0) return 'expired'
    if (diff > LONG_TERM_YEARS * 365 * DAY_MS) return 'long_term'
    return diff <= 7 * DAY_MS ? 'warning' : 'normal'
  })
  const isExpired = computed(() => expireStatus.value === 'expired')
  const expireDaysLeft = computed(() => ['none', 'long_term'].includes(expireStatus.value)
    ? null : Math.max(0, Math.ceil(expireDiff.value / DAY_MS)))
  const expireBadgeText = computed(() => {
    if (expireStatus.value === 'none') return ''
    if (expireStatus.value === 'long_term') return trans.value.longTerm || (isZh.value ? '长期' : 'Long term')
    if (isExpired.value) return trans.value.expired || (isZh.value ? '已过期' : 'Expired')
    const label = trans.value.expireInDays || (isZh.value ? '{days} 天后到期' : 'Expires in {days}d')
    return label.replace('{days}', expireDaysLeft.value)
  })

  // 三种视图共享进度、颜色及未上报状态；无限流量没有可计算的占比。
  const usageMetrics = computed(() => {
    const s = props.server
    const reported = value => value !== null && value !== '' && Number.isFinite(Number(value))
    const metric = (key, label, percent, available, missing = '—') => ({
      key, label,
      width: available ? clampPercent(percent) + '%' : '0%',
      text: available ? trimFixed(percent) + '%' : missing,
      color: available ? getUsageColor(percent) : 'var(--semantic-muted, var(--text-muted))'
    })
    const items = [
      metric('cpu', 'CPU', cpuPercent.value, reported(s.cpu)),
      metric('ram', trans.value.ram || 'RAM', ramPercent.value, s.ram_total > 0 && reported(s.ram_used)),
      metric('disk', trans.value.disk || 'Disk', diskPercent.value, s.disk_total > 0 && reported(s.disk_used))
    ]
    if (props.sysConfig?.show_tf) {
      const unlimited = trans.value.trafficUnlimited || (isZh.value ? '不限' : 'Unlimited')
      items.push(metric('traffic', trans.value.traffic || 'Traffic', trafficUsagePercent.value,
        trafficLimitSummary.value && (reported(s.net_rx_monthly) || reported(s.net_tx_monthly)),
        trafficLimitSummary.value ? '—' : unlimited))
    }
    return items
  })

  const expireText = computed(() => {
    const expTime = new Date(props.server.expire_date).getTime()
    if (isNaN(expTime)) return ''
    const diff = expTime - currentTime.value
    const days = Math.ceil(diff / (1000 * 3600 * 24))
    return days > 0 ? `${days}${trans.value.expireDays}` : trans.value.expired
  })

  const getRingStyle = (value, color) => ({
    '--ring-value': `${clampPercent(value)}`,
    '--ring-color': color
  })

  const getMemoryRingStyle = (ramValue, ramColor, swapValue, swapColor) => ({
    ...getRingStyle(ramValue, ramColor),
    '--swap-ring-value': `${clampPercent(swapValue)}`,
    '--swap-ring-color': swapColor
  })

  const roundedPercent = (value) => Math.round(clampPercent(value))

  const noSampleText = computed(() => trans.value.noSamples || (isZh.value ? '无样本' : 'No samples'))
  const formatPingValue = (value, loss) => {
    const status = getProbeStatus(value, loss)
    if (status === 'value') return `${Math.round(Number(value))}ms`
    if (status === 'no-sample' || status === 'disabled') return noSampleText.value
    return trans.value.timeout || (isZh.value ? '超时' : 'TIMEOUT')
  }

  const formatLossValue = (value) => {
    const normalized = normalizeProbeMetricValue(value)
    if (typeof normalized === 'number' && Number.isFinite(normalized)) return formatPercentValue(normalized)
    if (isMissingProbeMetric(value) || isPingDisabled(value)) return noSampleText.value
    return trans.value.timeout || (isZh.value ? '超时' : 'TIMEOUT')
  }

  const formatLatencyTimeText = (timestamp) => {
    const startTs = normalizeLatencyTimestamp(timestamp, 0)
    if (!startTs) return ''
    const date = new Date(startTs)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }

  const formatBucketTooltip = (timestamp, summary) => {
    const timeText = formatLatencyTimeText(timestamp)
    return timeText ? `${timeText} · ${summary}` : summary
  }

  const isDisabledByLatestLoss = key => {
    const loss = normalizeProbeMetricValue(props.server[`loss_${key}`])
    if (loss !== null) return loss === false
    return Array.isArray(props.server.loss) && isPingDisabled(props.server.loss.at(-1)?.[key])
  }

  const isDisabledProbe = key => {
    const ping = normalizeProbeMetricValue(props.server[`ping_${key}`])
    if (ping === false || isDisabledByLatestLoss(key)) return true
    if (ping !== null || normalizeProbeMetricValue(props.server[`loss_${key}`]) !== null) return false
    return Array.isArray(props.server.ping) && isPingDisabled(props.server.ping.at(-1)?.[key])
  }

  // 用时间戳对齐两个窗口。空桶保留原位置，不用实时样本填充历史条。
  const buckets = computed(() => {
    const byTime = new Map()
    for (const field of ['ping', 'loss']) {
      const series = props.server[field]
      if (!Array.isArray(series)) continue
      for (const [index, point] of series.entries()) {
        if (!point || typeof point !== 'object') continue
        const ts = normalizeLatencyTimestamp(point.ts ?? point.timestamp)
        const key = ts || `index-${index}`
        if (!byTime.has(key)) byTime.set(key, { ts })
        byTime.get(key)[field] = point
      }
    }
    return [...byTime.values()].sort((a, b) => a.ts - b.ts)
  })

  const readProbe = (rawPing, rawLoss) => {
    const loss = rawLoss === undefined ? undefined : normalizeProbeMetricValue(rawLoss)
    // 不把缺失的 ping 字段转换成明确上报的 null。两者在丢包率为 0 时含义不同。
    const ping = rawPing === null ? null : normalizeProbeMetricValue(rawPing) ?? undefined
    return { ping, loss }
  }
  const hasReading = ({ ping, loss }) => {
    if (ping === false || loss === false) return false
    if (ping === null && loss === undefined) return true
    return (Number.isFinite(ping) && ping >= 0) || (Number.isFinite(loss) && loss >= 0)
  }

  const latestReading = def => {
    const realtime = readProbe(props.server[def.pingField], props.server[def.lossField])
    if (hasReading(realtime)) return realtime
    // 按同一个时间桶取值，避免将历史成功延迟和最近一次超时拼成正常探测。
    for (let i = buckets.value.length - 1; i >= 0; i--) {
      const point = buckets.value[i]
      const reading = readProbe(point.ping?.[def.key], point.loss?.[def.key])
      if (hasReading(reading)) return reading
    }
    return null
  }

  const probes = computed(() => {
    const measured = []
    const unmeasured = []
    for (const def of THREE_NET_DEFS) {
      if (isDisabledProbe(def.key)) continue
      const latest = latestReading(def)
      if (latest) measured.push({ def, latest })
      else unmeasured.push({ def, latest: null })
    }
    return { measured, unmeasured }
  })
  const hasAnyPingProbe = computed(() => probes.value.measured.length > 0)
  const probeLabel = def => String(props.sysConfig?.[def.nameKey] || trans.value[def.labelKey] || def.fallbackLabel)
  const buildThreeNetRow = ({ def, latest }) => {
    const label = probeLabel(def)
    const latestPing = latest ? latest.ping : null
    const latestLoss = latest ? latest.loss : null
    const points = buckets.value.map(bucket => {
      const { ping, loss } = readProbe(bucket.ping?.[def.key], bucket.loss?.[def.key])
      const hasPing = isPingValid(ping, loss)
      const hasLoss = Number.isFinite(loss)
      const pingSummary = hasPing ? `${trimFixed(ping)} ms` : formatPingValue(ping, loss)
      const lossSummary = formatLossValue(loss)
      return {
        ping, loss,
        pingHeight: hasPing ? 84 : 25,
        lossHeight: hasLoss ? 84 : 25,
        pingColor: getPingColor(ping, loss),
        lossColor: getLossColor(loss),
        pingOpacity: hasPing ? 0.94 : 0.52,
        lossOpacity: hasLoss ? 0.94 : 0.42,
        pingTooltip: formatBucketTooltip(bucket.ts, pingSummary),
        lossTooltip: formatBucketTooltip(bucket.ts, lossSummary),
        tooltip: formatBucketTooltip(bucket.ts, `${pingSummary} · ${lossSummary}`)
      }
    })
    const losses = points.filter(p => p.ping !== false && Number.isFinite(p.loss))
    const averageLoss = losses.length ? losses.reduce((sum, p) => sum + p.loss, 0) / losses.length : latestLoss
    return {
      ...def, label, latestPing, latestLoss, averageLoss, points,
      title: latest ? '' : `${label} ${noSampleText.value}`
    }
  }

  const threeNetPanelCount = computed(() => getThreeNetPanelCount(props.sysConfig?.theme_options))
  const threeNetDetails = computed(() => {
    const { measured, unmeasured } = probes.value
    return [...measured, ...unmeasured].slice(0, threeNetPanelCount.value).map(buildThreeNetRow)
  })
  const hasEnabledThreeNetRows = computed(() => threeNetDetails.value.length > 0)
  const hasThreeNetDetails = hasEnabledThreeNetRows
  const hasEnabledPingDisplay = computed(() => threeNetPanelCount.value > 0 && hasAnyPingProbe.value)

  // 紧凑视图与表格只取一条摘要，不构建整套色块。
  const latencySummary = computed(() => {
    if (props.sysConfig?.show_three_net_details === true && threeNetPanelCount.value > 0) {
      for (const { def, latest } of probes.value.measured) {
        if (getPingTone(latest.ping, latest.loss) === 'muted') continue
        return {
          text: formatPingValue(latest.ping, latest.loss),
          color: getPingColor(latest.ping, latest.loss),
          title: `${probeLabel(def)} · ${formatLossValue(latest.loss)}`
        }
      }
    }
    const { tcp, udp, text } = connectionsSummary.value
    return {
      text: tcp === null && udp === null ? '—' : `TCP/UDP ${tcp ?? '–'}/${udp ?? '–'}`,
      color: 'var(--text-muted)', title: text
    }
  })

  const pingList = computed(() => probes.value.measured.map(({ def, latest }) => ({
    label: probeLabel(def), value: latest.ping, loss: latest.loss
  })))

  const hasPingData = computed(() => pingList.value.length > 0)

  return {
    trans,
    isZh,
    flagUrl,
    usageMetrics,
    cleanOsText,
    connectionsSummary,
    resetDaysLeft,
    expireStatus,
    expireDaysLeft,
    expireBadgeText,
    remainingValueInfo,
    shortUptimeText,
    offlineDurationText,
    lastReportedText,
    isDisabledProbe,
    getProbeStatus,
    hasEnabledThreeNetRows,
    hasAnyPingProbe,
    hasEnabledPingDisplay,
    latencySummary,
    currentTime,
    regionCode,
    isOnline,
    statusColor,
    statusText,
    cpuPercent,
    cpuCores,
    ramPercent,
    swapPercent,
    hasSwapData,
    diskPercent,
    trafficLimitSummary,
    trafficUsagePercent,
    trafficUsagePercentText,
    trafficLimitPercentText,
    trafficLimitText,
    tagList,
    tagColorClass,
    hasPublicIPv4,
    hasPublicIPv6,
    netInSpeed,
    netOutSpeed,
    tcpConn,
    udpConn,
    connPair,
    totalRx,
    totalTx,
    totalRxMonthly,
    totalTxMonthly,
    priceText,
    expireDateTitle,
    loadAvg,
    uptimeText,
    ramUsageText,
    diskUsageText,
    isExpired,
    expireText,
    getUsageColor,
    getRingStyle,
    getMemoryRingStyle,
    roundedPercent,
    isPingValid,
    isPingDisabled,
    getPingColor,
    getLossColor,
    formatPingValue,
    formatLossValue,
    pingList,
    hasPingData,
    threeNetDetails,
    hasThreeNetDetails,
    threeNetPanelCount,
    getPublicAssetUrl,
    formatBytes
  }
}
