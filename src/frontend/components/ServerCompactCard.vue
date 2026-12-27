<template>
  <router-link class="compact-node" :class="{ 'is-offline': !isOnline }" :to="to || '/server/' + encodeURIComponent(server.id)">
    <div class="compact-heading">
      <i class="node-dot" :title="statusText"></i>
      <img v-if="flagUrl" :src="flagUrl" :alt="server.region">
      <span v-else class="unknown" aria-hidden="true">—</span>
      <strong :title="server.name">{{ server.name }}</strong>
      <span v-if="!isOnline" class="offline-note" :title="lastReportedText">{{ trans.offline }}</span>
      <span v-if="sysConfig.show_expire && expireBadgeText" class="compact-badge" :class="expireStatus" :title="expireDateTitle">
        {{ expireBadgeText }}
      </span>
      <span v-else-if="isOnline" class="compact-badge" :title="uptimeText">{{ shortUptimeText || trans.online }}</span>
    </div>
    <div class="mini-metrics">
      <div
        v-for="metric in usageMetrics" :key="metric.key" class="mini-item"
        :style="{ '--health': metric.color }" :title="metric.label + ' ' + metric.text"
      >
        <div class="mini-caption">
          <span>{{ metric.key === 'traffic' && !isZh ? 'NET' : metric.label }}</span>
          <b>{{ metric.key === 'traffic' && !trafficLimitSummary ? '∞' : metric.text }}</b>
        </div>
        <div class="mini-track"><i :style="{ width: metric.width }"></i></div>
      </div>
    </div>
    <div class="compact-net">
      <span><b>↓</b>{{ netInSpeed }}/s</span>
      <span><b>↑</b>{{ netOutSpeed }}/s</span>
      <span class="compact-badge" :title="latencySummary.title" :style="{ color: latencySummary.color }">
        {{ latencySummary.text }}
      </span>
    </div>
  </router-link>
</template>

<script setup>
import { DEFAULT_SERVER_CARD_CONFIG, useServerCardData } from '../composables/useServerCardData.js'
import { DEFAULT_EXCHANGE_RATES } from '../utils/finance.js'

const props = defineProps({
  server: { type: Object, required: true },
  sysConfig: { type: Object, default: () => ({ ...DEFAULT_SERVER_CARD_CONFIG }) },
  to: { type: String, default: '' },
  currency: { type: String, default: 'CNY' },
  exchangeRates: { type: Object, default: () => DEFAULT_EXCHANGE_RATES }
})
const {
  trans, isZh, isOnline, statusText, flagUrl, expireStatus, expireBadgeText, expireDateTitle,
  shortUptimeText, uptimeText, lastReportedText, usageMetrics, trafficLimitSummary,
  netInSpeed, netOutSpeed, latencySummary
} = useServerCardData(props)
</script>

<style scoped>
.compact-node {
  --green: var(--semantic-green, var(--accent-green, #34d399));
  --red: var(--semantic-red, var(--accent-red, #f87171));
  --line: var(--glass-border, #92a7c630);
  --muted: var(--text-secondary, #9dacc1);
  --soft: var(--glass-bg-subtle, #93a6c220);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: center;
  gap: 10px;
  padding: 13px 14px;
  background: var(--glass-bg, #0c142399);
  border: 1px solid var(--line);
  border-radius: var(--glass-radius-sm, 14px);
  backdrop-filter: blur(var(--glass-blur, 5px));
  box-shadow: var(--glass-shadow, 0 5px 20px #0001);
  color: var(--text-primary, #eef4ff);
  font-size: 12px;
  line-height: 1.4;
  text-decoration: none;
  font-variant-numeric: tabular-nums;
  container-type: inline-size;
}
body.light .compact-node { background: var(--glass-bg, #ffffffb3); color: var(--text-primary, #18283e); --muted: var(--text-secondary, #53647a); }
.compact-node:hover, .compact-node:focus-visible { border-color: var(--glass-border-hover, var(--accent-primary, #65adff)); }
.compact-heading, .compact-net, .mini-caption { display: flex; align-items: center; gap: 7px; }
.compact-node span, .compact-node strong, .mini-caption b { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.node-dot { width: 7px; height: 7px; flex: none; background: var(--green); border-radius: 50%; }
.compact-heading img, .compact-heading .unknown { width: 21px; height: 16px; border-radius: 3px; object-fit: cover; flex: none; }
.unknown { text-align: center; background: var(--soft); }
.compact-heading strong { flex: 1; font-size: 14px; font-weight: 650; }
.compact-badge { padding: 2px 7px; border-radius: 99px; color: var(--muted); background: var(--soft); font-size: 11px; max-width: 47%; }
.is-offline { border-color: color-mix(in srgb, var(--red) 40%, var(--line)); }
.is-offline .node-dot { background: var(--red); }
.offline-note, .expired { color: var(--red); }
.warning { color: var(--semantic-yellow, var(--accent-yellow, #fbbf24)); }
.mini-metrics { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 10px; }
.mini-caption { font-size: 11px; justify-content: space-between; gap: 2px; color: var(--muted); }
.mini-caption b { color: var(--health); font-weight: 600; flex-shrink: 0; max-width: 68%; }
.mini-track { margin-top: 4px; height: 4px; background: var(--soft); border-radius: 3px; }
.mini-track i { display: block; height: 100%; border-radius: inherit; background: var(--health); }
.compact-net b { color: var(--accent-primary, #65adff); margin-right: 3px; }
.compact-net span:nth-child(2) b { color: var(--green); }
.compact-net .compact-badge { margin-left: auto; }
@container (max-width: 300px) {
  .mini-metrics, .compact-net { gap: 5px; }
  .mini-caption, .compact-net, .compact-badge { font-size: 10px; }
  .compact-badge { padding-inline: 5px; }
}
</style>
