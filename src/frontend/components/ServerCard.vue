<template>
  <article
    class="glass-server-card"
    :class="{ 'is-offline': !isOnline }"
    role="link"
    tabindex="0"
    :aria-label="server.name"
    @click="navigateToDetail"
    @keydown.enter.self="navigateToDetail"
    @keydown.space.self.prevent="navigateToDetail"
  >
    <header class="node-heading">
      <img v-if="flagUrl" class="node-flag" :src="flagUrl" :alt="server.region">
      <span v-else class="node-flag unknown" aria-hidden="true">—</span>
      <div class="identity">
        <h3 class="truncate" :title="server.name">{{ server.name }}</h3>
        <div class="platform" :title="server.os">
          <OsIcon :os="server.os" />
          <span class="truncate">{{ cleanOsText }}<template v-if="server.arch"> · {{ server.arch }}</template></span>
        </div>
      </div>
      <div class="badges">
        <span class="pill health" :title="isOnline ? uptimeText : lastReportedText">
          <i class="status-dot"></i>{{ isOnline ? shortUptimeText || trans.online : trans.offline }}
        </span>
        <span v-if="sysConfig.show_expire && expireStatus !== 'none'" class="pill" :class="expireStatus" :title="expireDateTitle">
          {{ expireBadgeText }}
        </span>
      </div>
    </header>
    <div v-if="tagList.length || hasPublicIPv4 || hasPublicIPv6" class="node-tags">
      <span v-if="hasPublicIPv4" class="pill ip">IPv4</span>
      <span v-if="hasPublicIPv6" class="pill ip">IPv6</span>
      <span v-for="(tag, i) in tagList" :key="i" class="pill truncate" :title="tag">{{ tag }}</span>
    </div>

    <div class="card-body-wrap">
      <div class="card-body-content">
        <div class="resource-grid">
          <div v-for="metric in usageMetrics" :key="metric.key" class="resource" :style="{ '--health': metric.color }">
            <div class="resource-heading">
              <span>{{ metric.label }}</span>
              <small v-if="metric.key === 'cpu' && cpuCores">
                {{ cpuCores }} {{ trans.cpuCoresUnit || (isZh ? '核' : 'cores') }}
              </small>
              <small v-if="metric.key === 'traffic' && resetDaysLeft !== null" class="truncate" :title="resetText">{{ resetText }}</small>
              <strong>{{ metric.text }}</strong>
            </div>
            <div class="usage-track"><i :style="{ width: metric.width }"></i></div>
            <div v-if="metric.key === 'cpu'" class="resource-info load-values" :title="loadText">
              <span>{{ loadLabel }}</span>
              <span v-for="(value, index) in loadValues" :key="index">{{ value }}</span>
            </div>
            <div v-else-if="metric.key === 'ram'" class="resource-info memory">
              <span class="truncate" :title="ramUsageText">{{ ramUsageText }}</span>
              <small v-if="hasSwapData" class="swap" :title="swapTitle" :aria-label="swapTitle">
                {{ trans.swapLabel || trans.swap || 'Swap' }}
              </small>
            </div>
            <div v-else-if="metric.key === 'disk'" class="resource-info truncate" :title="diskUsageText">{{ diskUsageText }}</div>
            <div v-else class="resource-info truncate" :title="trafficText">{{ trafficText }}</div>
          </div>
        </div>

        <div class="network-grid">
          <strong :title="trans.dl"><b>↓</b>{{ netInSpeed }}/s</strong>
          <strong :title="trans.ul"><b>↑</b>{{ netOutSpeed }}/s</strong>
          <span :title="trans.trafficIn"><b>↓</b>{{ totalRx }}</span>
          <span :title="trans.trafficOut"><b>↑</b>{{ totalTx }}</span>
        </div>

        <div
          v-if="sysConfig.show_three_net_details === true && threeNetPanelCount > 0"
          class="latency-wrap"
          :style="{ '--latency-rows': threeNetPanelCount }"
        >
          <router-link
            v-if="hasEnabledPingDisplay"
            :to="resolvedLatencyTo"
            class="latency-zone latency-zone-link"
            :title="trans.latencyClickHint || (isZh ? '点击查看延迟详情' : 'View latency details')"
            @click.stop
          >
            <div v-for="row in threeNetDetails" :key="row.key" class="probe-row">
              <span class="truncate" :title="row.label">{{ row.label }}</span>
              <div class="blocks">
                <i
                  v-for="(point, i) in row.points" :key="i"
                  :style="{ backgroundColor: point.pingColor }" :title="point.tooltip"
                ></i>
              </div>
              <span v-if="row.averageLoss > 0" class="loss" :style="{ color: getLossColor(row.averageLoss) }">
                {{ formatLossValue(row.averageLoss) }}
              </span>
              <strong :style="{ color: getPingColor(row.latestPing, row.latestLoss, 'var(--text-muted)') }">
                {{ formatPingValue(row.latestPing, row.latestLoss) }}
              </strong>
            </div>
          </router-link>
          <div v-else class="latency-zone latency-zone-placeholder" :class="{ muted: !connectionsSummary.hasAny }">
            {{ connectionsSummary.hasAny ? connectionsSummary.text : trans.pingDisabledPlaceholder || (isZh ? '未启用延迟探测' : 'Latency probe disabled') }}
          </div>
        </div>
      </div>

      <div v-if="!isOnline" class="offline-layer">
        <div class="offline-message">
          <strong><i class="status-dot"></i>{{ offlineText }}</strong>
          <span v-if="lastReportedText">{{ lastReportLabel }}</span>
        </div>
      </div>
    </div>

    <div v-if="sysConfig.show_price && priceText" class="price-strip">
      <span>{{ priceText }}</span>
      <span v-if="remainingValueInfo" :title="remainingValueInfo.tooltip">
        {{ trans.remainingValueShort || (isZh ? '剩余' : 'Remaining') }}
        <strong>{{ remainingValueInfo.formatted }}</strong>
      </span>
    </div>
  </article>
</template>

<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import OsIcon from './OsIcon.vue'
import { DEFAULT_SERVER_CARD_CONFIG, getTrafficUsageBytes, useServerCardData } from '../composables/useServerCardData.js'
import { DEFAULT_EXCHANGE_RATES } from '../utils/finance.js'

const props = defineProps({
  server: { type: Object, required: true },
  sysConfig: { type: Object, default: () => ({ ...DEFAULT_SERVER_CARD_CONFIG }) },
  to: { type: String, default: '' },
  latencyTo: { type: String, default: '' },
  currency: { type: String, default: 'CNY' },
  exchangeRates: { type: Object, default: () => DEFAULT_EXCHANGE_RATES }
})
const router = useRouter()
const detailTo = computed(() => props.to || `/server/${encodeURIComponent(props.server.id)}`)
const navigateToDetail = () => router?.push(detailTo.value)
const resolvedLatencyTo = computed(() => props.latencyTo ||
  detailTo.value + (detailTo.value.includes('?') ? '&' : '?') + 'focus=latency')

const {
  trans, isZh, flagUrl, isOnline, cleanOsText, uptimeText, shortUptimeText, expireStatus, expireBadgeText,
  expireDateTitle, tagList, hasPublicIPv4, hasPublicIPv6, usageMetrics, cpuCores, loadAvg, hasSwapData,
  swapPercent, ramUsageText, diskUsageText, resetDaysLeft, trafficLimitSummary, trafficLimitText,
  netInSpeed, netOutSpeed, totalRx, totalTx, threeNetPanelCount, hasEnabledPingDisplay,
  threeNetDetails, formatLossValue, formatPingValue, getPingColor, getLossColor,
  connectionsSummary, offlineDurationText, lastReportedText, priceText, remainingValueInfo, formatBytes
} = useServerCardData(props)

const loadLabel = computed(() => trans.value.loadLabel || (isZh.value ? '负载' : 'Load'))
const loadValues = computed(() => loadAvg.value.map(value => value.toFixed(2)))
const loadText = computed(() => [loadLabel.value, ...loadValues.value].join(' '))
const swapTitle = computed(() => `${trans.value.swapLabel || trans.value.swap || 'Swap'} ${swapPercent.value.toFixed(1)}%`)
const resetText = computed(() => (trans.value.trafficResetDays || (isZh.value ? '距重置 {days} 天' : 'Reset in {days}d'))
  .replace('{days}', resetDaysLeft.value))
const trafficText = computed(() => trafficLimitSummary.value ? trafficLimitText.value
  : `${formatBytes(getTrafficUsageBytes(props.server))} · ${trans.value.trafficUnlimited || (isZh.value ? '不限' : 'Unlimited')}`)
const offlineText = computed(() => offlineDurationText.value
  ? (trans.value.offlineFor || (isZh.value ? '已离线 {duration}' : 'Offline for {duration}')).replace('{duration}', offlineDurationText.value)
  : trans.value.offline)
const lastReportLabel = computed(() => {
  const label = trans.value.lastReportedAt || (isZh.value ? '最后上报 {time}' : 'Last report {time}')
  return label.includes('{time}') ? label.replace('{time}', lastReportedText.value) : `${label} ${lastReportedText.value}`
})
</script>

<style scoped>
.glass-server-card {
  --line: var(--glass-border, rgba(150, 170, 200, .2));
  --subtle: var(--glass-bg-subtle, rgba(142, 162, 190, .12));
  --secondary: var(--text-secondary, #a6b5c8);
  --primary: var(--accent-primary, #65adff);
  --status: var(--semantic-green, var(--accent-green, #34d399));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: var(--glass-radius, 20px);
  background: var(--glass-bg, rgba(12, 20, 35, .6));
  backdrop-filter: blur(var(--glass-blur, 5px));
  box-shadow: var(--glass-shadow, 0 6px 24px #0001);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  color: var(--text-primary, #eef4ff);
  cursor: pointer;
  transition: border-color .2s, box-shadow .2s;
}
body.light .glass-server-card {
  --secondary: var(--text-secondary, #53647a);
  color: var(--text-primary, #18283e);
  background: var(--glass-bg, #ffffffb3);
}
.glass-server-card:hover { border-color: var(--glass-border-hover, var(--primary)); }
.glass-server-card:focus-visible, .latency-zone-link:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
.node-heading, .platform, .node-tags, .pill, .resource-heading, .memory, .price-strip, .offline-message strong {
  display: flex;
  align-items: center;
  gap: 6px;
}
.node-heading { gap: 11px; min-height: 48px; }
.node-flag { width: 32px; height: 24px; border-radius: 5px; object-fit: cover; }
.unknown { display: grid; place-items: center; background: var(--subtle); }
.identity { min-width: 0; flex: 1; }
.truncate { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.identity h3 { font-size: 17px; font-weight: 650; margin: 0; letter-spacing: -.02em; }
.platform { margin-top: 3px; color: var(--secondary); font-size: 12px; }
.platform :deep(img) { width: 14px; height: 14px; }
.badges { display: grid; gap: 4px; justify-items: end; max-width: 48%; }
.pill { font-size: 11px; padding: 3px 8px; line-height: 1.35; border-radius: 99px; background: var(--subtle); }
.health { color: var(--status); }
.status-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--status); }
.warning { color: var(--semantic-yellow, var(--accent-yellow, #fbbf24)); }
.expired { color: var(--semantic-red, var(--accent-red, #f87171)); }
.node-tags { flex-wrap: wrap; margin-top: 10px; color: var(--secondary); }
.node-tags .pill { display: block; max-width: 100%; border-radius: 6px; }
.ip { color: var(--primary); }
.health, .warning, .expired, .ip, .loss { background: color-mix(in srgb, currentColor 11%, transparent); }
.card-body-wrap { position: relative; margin: 18px 0 0; }
.resource-grid, .network-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px 18px; }
.resource-heading { gap: 4px; font-weight: 550; font-size: 12px; }
.resource-heading small { color: var(--secondary); font-size: 10px; font-weight: 400; }
.resource-heading strong { margin-left: auto; color: var(--health); font-weight: 650; }
.usage-track { background: var(--subtle); margin: 6px 0 5px; height: 5px; border-radius: 5px; overflow: hidden; }
.usage-track i { display: block; height: 100%; border-radius: inherit; background: var(--health); transition: width .35s ease; }
.resource-info { font-size: 11px; line-height: 16px; color: var(--secondary); }
.memory { justify-content: space-between; gap: 3px; }
.swap { padding: 0 4px; background: var(--subtle); border-radius: 5px; font-size: 10px; }
.network-grid, .latency-wrap { margin-top: 15px; padding-top: 12px; border-top: 1px solid var(--line); }
.network-grid { row-gap: 4px; }
.network-grid strong { font-weight: 600; }
.network-grid span { color: var(--secondary); font-size: 12px; }
.network-grid b { color: var(--primary); margin-right: 7px; }
.network-grid :nth-child(even) b { color: var(--semantic-green, var(--accent-green, #34d399)); }
.latency-zone {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: calc(24px * var(--latency-rows));
  font-size: 12px;
  color: inherit;
  text-decoration: none;
  border-radius: var(--glass-radius-sm, 10px);
}
.latency-zone-placeholder { align-items: center; text-align: center; font-weight: 500; background: var(--subtle); }
.latency-zone-placeholder.muted { color: var(--text-muted, var(--secondary)); }
.latency-zone-link:hover { background: var(--subtle); }
.probe-row { display: flex; align-items: center; gap: 7px; min-height: 24px; }
.probe-row > span:first-child { width: 19%; color: var(--secondary); }
.blocks { display: flex; flex: 1; gap: 2px; min-width: 0; overflow: hidden; }
.blocks i { flex: 1; border-radius: 2px; height: 12px; box-shadow: inset 0 0 0 1px #91a0b31f; }
.blocks i:hover { opacity: .6; }
.loss { font-size: 10px; padding: 1px 5px; border-radius: 5px; }
.probe-row strong { min-width: 50px; text-align: right; font-weight: 600; }
.glass-server-card.is-offline {
  --status: var(--semantic-red, var(--accent-red, #f87171));
  border-color: color-mix(in srgb, var(--status) 38%, var(--line));
}
.is-offline .card-body-content { filter: blur(1.5px); opacity: .55; }
.offline-layer { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
.offline-message {
  background: var(--glass-bg-strong, #101926ee);
  border: 1px solid var(--line);
  border-radius: 32px;
  padding: 10px 20px;
  text-align: center;
  box-shadow: var(--glass-shadow, 0 6px 24px #0002);
}
body.light .offline-message { background: var(--glass-bg-strong, #fffffff5); }
.offline-message strong { justify-content: center; color: var(--status); }
.offline-message span { display: block; font-size: 11px; margin-top: 3px; color: var(--secondary); }
.price-strip { margin-top: auto; padding-top: 16px; justify-content: space-between; flex-wrap: wrap; font-size: 12px; color: var(--secondary); }
.price-strip strong { color: var(--text-primary, inherit); font-size: 14px; margin-left: 3px; }
@media (max-width: 380px) {
  .glass-server-card { padding: 13px; }
  .resource-grid, .network-grid { column-gap: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .usage-track i, .glass-server-card { transition: none; }
}
</style>
