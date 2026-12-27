<template>
  <div class="glass-table-wrap" tabindex="0" :aria-label="trans.servers" role="region">
    <table>
      <thead>
        <tr>
          <th scope="col" :aria-label="trans.status"></th>
          <th scope="col">{{ trans.hostname }}</th>
          <th scope="col">{{ trans.osArch }}</th>
          <th scope="col">CPU</th>
          <th scope="col">{{ trans.ram }}</th>
          <th scope="col">{{ trans.disk }}</th>
          <th v-if="sysConfig.show_tf" scope="col">{{ trans.monthlyTraffic || trans.traffic }}</th>
          <th scope="col">{{ trans.realtimeSpeed }}</th>
          <th scope="col">{{ trans.latencyMonitor || (isZh ? '延迟' : 'Latency') }}</th>
          <th v-if="sysConfig.show_expire" scope="col">{{ trans.expirationDate }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows" :key="row.key" tabindex="0"
          :class="{ 'is-offline': !row.isOnline }"
          @click="select(row.server)" @keydown.enter.self.prevent="select(row.server)" @keydown.space.self.prevent="select(row.server)"
        >
          <td>
            <span class="table-dot" :style="{ background: row.statusColor }" role="img" :aria-label="row.statusText" :title="row.statusText"></span>
          </td>
          <th scope="row">
            <div class="table-identity">
              <img v-if="row.flagUrl" :src="row.flagUrl" :alt="row.server.region">
              <span v-else class="unknown" aria-hidden="true">—</span>
              <span class="clip" :title="row.server.name">{{ row.server.name }}</span>
            </div>
          </th>
          <td>
            <div class="table-platform">
              <OsIcon :os="row.server.os" />
              <span class="clip" :title="row.server.os">{{ row.cleanOsText }}<template v-if="row.server.arch"> / {{ row.server.arch }}</template></span>
            </div>
          </td>
          <td v-for="metric in row.usageMetrics" :key="metric.key" class="table-usage" :style="{ color: metric.color }">
            {{ metric.text }}
            <div class="table-track"><i :style="{ width: metric.width }"></i></div>
          </td>
          <td class="table-speeds">
            <div><b>↓</b>{{ row.netInSpeed }}/s</div>
            <div><b>↑</b>{{ row.netOutSpeed }}/s</div>
          </td>
          <td :style="{ color: row.latencySummary.color }" :title="row.latencySummary.title">{{ row.latencySummary.text }}</td>
          <td v-if="sysConfig.show_expire">
            <span v-if="row.expireBadgeText" class="table-expiry" :class="row.expireStatus" :title="row.expireDateTitle">{{ row.expireBadgeText }}</span>
            <span v-else>—</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup>
import { computed, proxyRefs } from 'vue'
import { useRouter } from 'vue-router'
import OsIcon from './OsIcon.vue'
import { DEFAULT_SERVER_CARD_CONFIG, useServerCardData } from '../composables/useServerCardData.js'
import { DEFAULT_EXCHANGE_RATES } from '../utils/finance.js'
import { currentLang, useTranslation } from '../utils/i18n.js'

const props = defineProps({
  servers: { type: Array, required: true },
  sysConfig: { type: Object, default: () => ({ ...DEFAULT_SERVER_CARD_CONFIG }) },
  currency: { type: String, default: 'CNY' },
  exchangeRates: { type: Object, default: () => DEFAULT_EXCHANGE_RATES },
  now: Number,
  getServerLink: Function
})
const emit = defineEmits(['select'])
const router = useRouter()
const trans = useTranslation()
const isZh = computed(() => currentLang.value.startsWith('zh'))
const select = server => {
  emit('select', server)
  if (props.getServerLink) router?.push(props.getServerLink(server))
}

// 行数据随原节点对象更新，时钟变化无需重新创建各行的 computed。
const rowCache = new WeakMap()
const rows = computed(() => props.servers.map(server => {
  if (!rowCache.has(server)) {
    const fields = useServerCardData({
      server,
      get sysConfig() { return props.sysConfig },
      get now() { return props.now }
    })
    rowCache.set(server, proxyRefs({ key: `${server.source || ''}/${server.id}`, server, ...fields }))
  }
  return rowCache.get(server)
}))
</script>

<style scoped>
.glass-table-wrap {
  --line: var(--glass-border, #92a7c630);
  --subtle: var(--glass-bg-subtle, #93a6c220);
  --secondary: var(--text-secondary, #9dacc1);
  --red: var(--semantic-red, var(--accent-red, #f87171));
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: var(--glass-radius, 18px);
  background: var(--glass-bg, #0c142399);
  color: var(--text-primary, #eef4ff);
  backdrop-filter: blur(var(--glass-blur, 5px));
  box-shadow: var(--glass-shadow, 0 6px 24px #0001);
  scrollbar-width: thin;
  scroll-behavior: smooth;
}
body.light .glass-table-wrap { background: var(--glass-bg, #ffffffb3); color: var(--text-primary, #18283e); --secondary: var(--text-secondary, #53647a); }
table { width: 100%; border-collapse: collapse; font-size: 12px; white-space: nowrap; text-align: left; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 12px 10px; }
tr > :first-child { width: 25px; padding-left: 18px; padding-right: 0; }
tr > :last-child { padding-right: 18px; }
thead th { color: var(--secondary); font-weight: 550; background: var(--subtle); }
tbody tr { cursor: pointer; border-top: 1px solid var(--line); }
tbody tr:hover, tbody tr:focus-visible { background: var(--accent-primary-soft, #5a99fa20); }
.table-dot { display: block; width: 8px; height: 8px; border-radius: 50%; }
.table-identity, .table-platform { display: flex; align-items: center; gap: 7px; font-size: 13px; }
.table-identity img, .unknown { width: 23px; height: 17px; border-radius: 3px; object-fit: cover; }
.unknown { text-align: center; background: var(--subtle); }
.table-platform { color: var(--secondary); font-size: 12px; }
.table-platform :deep(img) { width: 16px; height: 16px; }
.clip { max-width: 175px; overflow: hidden; text-overflow: ellipsis; }
.table-usage { min-width: 84px; font-weight: 550; }
.table-track { margin-top: 4px; height: 4px; background: var(--subtle); border-radius: 3px; }
.table-track i { display: block; height: 100%; background: currentColor; border-radius: inherit; }
.table-speeds b { margin-right: 5px; color: var(--accent-primary, #65adff); }
.table-speeds div + div b { color: var(--semantic-green, var(--accent-green, #34d399)); }
.table-expiry { display: inline-block; border-radius: 99px; background: var(--subtle); padding: 3px 8px; }
.warning { color: var(--semantic-yellow, var(--accent-yellow, #fbbf24)); }
.is-offline .table-identity, .expired { color: var(--red); }
</style>
