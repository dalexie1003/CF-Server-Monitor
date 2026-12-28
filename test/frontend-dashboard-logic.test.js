import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { compile, createRenderer, createSSRApp, h, reactive, ssrContextKey } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { routeLocationKey, routerKey } from 'vue-router'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key)
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: 'en', languages: ['en'] }
})
globalThis.window = {
  location: { origin: 'http://localhost:8787', protocol: 'http:', host: 'localhost:8787', pathname: '/' },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}

let vite, dashboard, setLanguage
before(async () => {
  vite = await createServer({
    configFile: false,
    plugins: [vue(), {
      name: 'test-startup-config',
      transform(code, id) {
        if (!id.endsWith('/src/frontend/main.js')) return
        // 运行真实启动流程到挂载边界，避免在 Node 中创建浏览器历史记录和 DOM。
        return code.replace("import router from './router'", '')
          .replace(/  const app = createApp\(App\)[^]*$/, '  return config\n}\nexport { initApp }')
      }
    }],
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false }
  })
  dashboard = await vite.ssrLoadModule('/src/frontend/composables/useServerCardData.js')
  setLanguage = (await vite.ssrLoadModule('/src/frontend/utils/i18n.js')).setLanguage
})
after(async () => { await vite?.close() })

const now = Date.UTC(2026, 0, 15, 12)
const day = 86_400_000
const dateAfter = days => new Date(now + days * day).toISOString()
const green = 'var(--accent-green)'
const yellow = 'var(--accent-yellow)'
const red = 'var(--accent-red)'
const neutral = 'rgba(255, 255, 255, 0.08)'
const makeCard = (server = {}, config = {}) => dashboard.useServerCardData({
  server: { id: 'node', current_timestamp: now, ping: [], loss: [], ...server },
  sysConfig: { show_tf: true, show_three_net_details: true, ...config }
})
const probeKeys = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4']
const disabled = Object.fromEntries(probeKeys.flatMap(key => [[`ping_${key}`, false], [`loss_${key}`, false]]))

test('usage, latency and loss colors change at the exact thresholds', () => {
  const { getUsageColor, getPingColor, getLossColor } = makeCard()
  for (const [value, expected] of [[0, green], [59.99, green], [60, yellow], [84.99, yellow], [85, red], [110, red]]) {
    assert.equal(getUsageColor(value), expected)
  }
  for (const [value, expected] of [[null, red], [false, neutral], [-1, neutral], ['bad', neutral], [0, green],
    [79.99, green], [80, green], [179.99, green], [180, green], [199.99, green], [200, yellow], [500, yellow]]) {
    assert.equal(getPingColor(value), expected)
  }
  for (const [value, expected] of [[null, neutral], [false, neutral], [0, green], [-1, green], [0.1, yellow], [4.99, yellow], [5, red]]) {
    assert.equal(getLossColor(value), expected)
  }
})

test('zero latency, disabled probes, empty buckets and timeouts are distinct', () => {
  const card = makeCard()
  for (const [ping, loss, status, text, color] of [
    [0, 0, 'value', '0ms', green],
    ['0', 0, 'value', '0ms', green],
    [null, undefined, 'timeout', 'TIMEOUT', red],
    [null, 0, 'timeout', 'TIMEOUT', red],
    [undefined, 0, 'no-sample', 'No samples', neutral],
    [null, 100, 'timeout', 'TIMEOUT', red],
    [-1, 0, 'no-sample', 'No samples', neutral],
    [-1, 100, 'timeout', 'TIMEOUT', red],
    ['bad', 100, 'timeout', 'TIMEOUT', red],
    [null, null, 'no-sample', 'No samples', neutral],
    [false, false, 'disabled', 'No samples', neutral],
    [0, false, 'disabled', 'No samples', neutral],
    ['false', 0, 'disabled', 'No samples', neutral]
  ]) {
    assert.equal(card.isPingValid(ping, loss), status === 'value')
    assert.equal(card.getProbeStatus(ping, loss), status)
    assert.equal(card.formatPingValue(ping, loss), text)
    assert.equal(card.getPingColor(ping, loss), color)
  }
  for (const invalid of [undefined, '', true, Infinity, '5ms']) assert.equal(card.isPingValid(invalid), false)
})

test('缺失延迟时，部分丢包仅影响颜色，全部丢包和明确超时才显示 TIMEOUT', () => {
  for (const [ping, loss, status, text, tone, color] of [
    [undefined, 2, 'no-sample', 'No samples', 'warn', yellow],
    [undefined, 5, 'no-sample', 'No samples', 'bad', red],
    [-1, 2, 'no-sample', 'No samples', 'warn', yellow],
    ['bad', 99, 'no-sample', 'No samples', 'bad', red],
    [undefined, 100, 'timeout', 'TIMEOUT', 'bad', red],
    [null, 0, 'timeout', 'TIMEOUT', 'bad', red]
  ]) {
    const card = makeCard({ ping_ct: ping, loss_ct: loss })
    assert.equal(card.getProbeStatus(ping, loss), status)
    assert.equal(card.formatPingValue(ping, loss), text)
    assert.equal(dashboard.getPingTone(ping, loss), tone)
    assert.equal(card.latencySummary.value.text, text)
    assert.equal(card.latencySummary.value.color, color)
  }
})

test('前台在线状态仍使用 5 分钟阈值，独立于离线通知', () => {
  for (const [elapsed, online] of [[60_001, true], [299_999, true], [300_000, false]]) {
    assert.equal(makeCard({ report_timestamp: now - elapsed }).isOnline.value, online)
  }
})

test('Po0 never pads disabled rows and preserves zero counters in the placeholder', () => {
  const card = makeCard({ ...disabled, ping: [{ ts: now, ct: 20 }], tcp_conn: 0, udp_conn: '42', processes: '0' })
  assert.deepEqual(card.threeNetDetails.value, [])
  assert.equal(card.hasEnabledThreeNetRows.value, false)
  assert.equal(card.hasAnyPingProbe.value, false)
  assert.equal(card.hasEnabledPingDisplay.value, false)
  const summary = card.connectionsSummary.value
  assert.equal(summary.tcp, 0)
  assert.equal(summary.udp, 42)
  assert.equal(summary.processes, 0)
  assert.equal(summary.hasAny, true)
  assert.match(summary.text, /TCP\s*0.*UDP\s*42.*0/i)
  assert.doesNotMatch(summary.text, /\{(tcp|udp|proc)\}/)
  assert.equal(card.latencySummary.value.text, 'TCP/UDP 0/42')
  const missing = makeCard({ ...disabled, tcp_conn: null, udp_conn: '', processes: undefined })
  assert.deepEqual(missing.connectionsSummary.value, {
    tcp: null, udp: null, processes: null, hasAny: false, text: ''
  })
  assert.equal(makeCard({ tcp_conn: 7 }).connectionsSummary.value.text, 'TCP 7')
})

test('probe enablement uses both real-time fields, then both windows, without hiding null/null', () => {
  const card = makeCard({
    ...disabled, ping_ct: null, loss_ct: null, ping_cu: 0, loss_cu: 0, ping_cm: 30, loss_cm: false,
    ping_bd: undefined, loss_bd: undefined,
    ping: [{ ts: now, cu: false, bd: false }]
  })
  assert.deepEqual(card.threeNetDetails.value.map(row => row.key), ['cu', 'ct'])
  assert.equal(card.threeNetDetails.value[0].latestPing, 0)
  assert.equal(card.threeNetDetails.value[1].latestPing, null)
  assert.equal(card.hasEnabledThreeNetRows.value, true)
  assert.equal(card.hasAnyPingProbe.value, true)
  assert.equal(card.hasEnabledPingDisplay.value, true)
  assert.equal(card.latencySummary.value.text, '0ms')
  const empty = makeCard({ ping_ct: null, loss_ct: null })
  assert.equal(empty.threeNetDetails.value[0].key, 'ct')
  assert.equal(empty.threeNetDetails.value[0].latestPing, null)
  assert.equal(empty.hasEnabledThreeNetRows.value, true)
  assert.equal(empty.hasAnyPingProbe.value, false)
  assert.equal(empty.hasEnabledPingDisplay.value, false)
  const windowOnly = makeCard({ loss: [{ ts: now, ...Object.fromEntries(probeKeys.map(key => [key, false])) }] })
  assert.deepEqual(windowOnly.threeNetDetails.value, [])
  const hidden = makeCard({ ping_ct: 50 }, { theme_options: { three_net_panel_count: 0 } })
  assert.equal(hidden.hasAnyPingProbe.value, true)
  assert.equal(hidden.hasEnabledPingDisplay.value, false)
  assert.deepEqual(hidden.threeNetDetails.value, [])
})

test('实时超时即使零丢包也不回退到历史成功值', () => {
  for (const loss of [0, '0', 100]) {
    const card = makeCard({
      ping_ct: null, loss_ct: loss, ping: [{ ts: now, ct: 12 }], loss: [{ ts: now, ct: 1 }]
    })
    const row = card.threeNetDetails.value[0]
    assert.equal(row.latestPing, null)
    assert.equal(row.latestLoss, Number(loss))
    assert.equal(row.points[0].ping, 12)
    assert.equal(card.getProbeStatus(row.latestPing, row.latestLoss), 'timeout')
    assert.equal(card.latencySummary.value.text, 'TIMEOUT')
  }
})

test('仅有 BGP 或自定义探针时，实时和历史观测都排在空行前面', () => {
  for (const key of ['bd', 'node_1']) {
    for (const server of [
      { ['ping_' + key]: 0 },
      { ['ping_' + key]: null, ['loss_' + key]: 0 },
      { ping: [{ ts: now, [key]: 9 }] },
      { loss: [{ ts: now, [key]: 100 }] }
    ]) {
      const card = makeCard(server)
      assert.equal(card.hasEnabledPingDisplay.value, true)
      assert.deepEqual(card.threeNetDetails.value.map(row => row.key), [key, 'ct', 'cu'])
      const single = makeCard(server, { theme_options: { three_net_panel_count: 1 } })
      assert.deepEqual(single.threeNetDetails.value.map(row => row.key), [key])
    }
  }
  assert.equal(makeCard().hasEnabledPingDisplay.value, false)
  assert.equal(makeCard({ ping_ct: -1, ping_cu: 'bad' }).hasEnabledPingDisplay.value, false)
  assert.equal(makeCard({ ping_ct: false, loss_ct: 0, ping: [{ ct: 4 }] }).hasEnabledPingDisplay.value, false)
  assert.equal(makeCard({ ping_ct: 5, loss: [{ ct: false }] }).hasEnabledPingDisplay.value, false)
  const missingPing = makeCard({ loss_ct: 0, loss: [{ ts: now, ct: 0 }] }).threeNetDetails.value[0]
  assert.equal(dashboard.getProbeStatus(missingPing.latestPing, missingPing.latestLoss), 'no-sample')
  assert.match(missingPing.points[0].pingTooltip, /No samples/)
})

test('latency uses timestamp-aligned REST windows, and honors the latest timeout', () => {
  const ping = [{ ts: now - 1000, ct: 0 }]
  const loss = [{ ts: now, ct: 100 }, { ts: now - 1000, ct: 0 }]
  const card = makeCard({ ping, loss })
  const row = card.threeNetDetails.value[0]
  assert.equal(card.hasAnyPingProbe.value, true)
  assert.equal(row.points.length, 2)
  assert.equal(row.points[0].pingColor, green)
  assert.equal(row.points[1].pingColor, red)
  assert.match(row.points[1].tooltip, /TIMEOUT.*100%/)
  assert.equal(row.averageLoss, 50)
  assert.equal(card.latencySummary.value.text, 'TIMEOUT')
  assert.equal(makeCard({ ping, ping_ct: null, loss_ct: 100 }).latencySummary.value.text, 'TIMEOUT')
  const live = makeCard({ ping_ct: 0, loss_ct: 0 })
  assert.equal(live.hasAnyPingProbe.value, true)
  assert.deepEqual(live.threeNetDetails.value[0].points, [])
  assert.equal(makeCard({ ping_ct: 0, tcp_conn: 2 }, { show_three_net_details: false }).latencySummary.value.text, 'TCP/UDP 2/–')
  assert.equal(makeCard({ loss: [{ ct: 0 }] }).hasAnyPingProbe.value, true)
  assert.equal(makeCard({ ping: [{ ct: 0 }] }).latencySummary.value.text, '0ms')
})

test('usage metrics distinguish zero, missing reports, metered and unlimited traffic', () => {
  const server = {
    cpu: 0, ram_used: 6, ram_total: 10, disk_total: 20, net_rx_monthly: 2 ** 30,
    net_tx_monthly: 2 ** 29, traffic_limit: 1, traffic_calc_type: 'max'
  }
  const card = makeCard(server)
  assert.deepEqual(card.usageMetrics.value.map(m => m.text), ['0%', '60%', '—', '100%'])
  assert.equal(card.usageMetrics.value[1].color, yellow)
  assert.equal(card.usageMetrics.value[3].color, red)
  assert.equal(makeCard({ ...server, traffic_limit: 0 }).usageMetrics.value[3].width, '0%')
  assert.equal(makeCard(server, { show_tf: false }).usageMetrics.value.length, 3)
})

test('monthly resets use calendar dates, including month ends, leap days and year rollover', () => {
  const left = (reset, year, month, date) => dashboard.calcResetDaysLeft(reset, new Date(year, month - 1, date, 23, 59).getTime())
  assert.equal(left(15, 2026, 1, 10), 5)
  assert.equal(left('15', 2026, 1, 15), 0)
  assert.equal(left(5, 2026, 1, 30), 6)
  assert.equal(left(2, 2026, 12, 31), 2)
  assert.equal(left(31, 2025, 2, 27), 1)
  assert.equal(left(31, 2025, 2, 28), 0)
  assert.equal(left(31, 2024, 2, 28), 1)
  assert.equal(left(31, 2024, 2, 29), 0)
  assert.equal(left(31, 2026, 4, 29), 1)
  for (const value of [undefined, null, '', 'abc', true, 0, 1.5, -1, 32]) {
    assert.equal(dashboard.calcResetDaysLeft(value, now), null)
  }
})

test('八条探针的增量各自成对更新，单侧上报清除旧值，轻量样本保留原始配对', () => {
  const { mergeServerIncremental } = dashboard
  for (const key of probeKeys) {
    const ping = 'ping_' + key
    const loss = 'loss_' + key
    const existing = Object.freeze({ [ping]: 20, [loss]: 10 })
    const next = mergeServerIncremental(existing, { [ping]: 220 })
    assert.deepEqual(next, { [ping]: 220 })
    assert.equal(makeCard(next).latencySummary.value.color, yellow)
    const timeout = mergeServerIncremental({ [ping]: 20, [loss]: null }, { [ping]: null })
    assert.deepEqual(timeout, { [ping]: null })
    assert.equal(makeCard(timeout).latencySummary.value.text, 'TIMEOUT')
    assert.equal(makeCard(timeout).latencySummary.value.color, red)
    assert.deepEqual(mergeServerIncremental(existing, { [loss]: 2 }), { [loss]: 2 })
    assert.deepEqual(mergeServerIncremental(existing, { [loss]: 0, [ping]: undefined }), { [loss]: 0 })
    assert.deepEqual(mergeServerIncremental(existing, { [ping]: 0, [loss]: undefined }), { [ping]: 0 })
    assert.deepEqual(mergeServerIncremental(existing, { cpu: 50 }), { ...existing, cpu: 50 })
  }
})

test('incremental updates keep report fields, static metadata and valid history arrays', () => {
  const { mergeServerIncremental } = dashboard
  const server = Object.freeze({
    id: 's1', name: 'Node', region: 'hk', server_group: 'Core', os: 'Ubuntu', arch: 'arm64', tags: 'vps',
    price: '30', currency: '¥', billing_cycle: 'month', expire_date: dateAfter(10), reset_day: 15,
    traffic_limit: 500, traffic_calc_type: 'max', ip_v4: '1', ip_v6: '0', ram_total: 1024, disk_total: 5000,
    cpu_cores: 2, boot_time: now - day, sort_order: 4, cpu: 3, ram_used: 2, tcp_conn: 40, udp_conn: 0,
    processes: 12, ping_ct: 30, loss_ct: 0, disk: { read_bps: 1 }, gpu_info: [{ id: 0 }],
    ping: [{ ts: now, ct: 30 }], loss: [{ ts: now, ct: 0 }]
  })
  const fast = { cpu: 77, ram_used: 87, net_in_speed: 12, net_out_speed: 0 }
  const result = mergeServerIncremental(server, {
    ...fast, name: undefined, ping_ct: undefined, loss_ct: undefined, tcp_conn: undefined, disk: undefined,
    ping: null, loss: {}, last_updated: now - day
  }, { last_updated: now })
  assert.deepEqual(result, { ...server, ...fast, last_updated: now })
  assert.equal(result.ping, server.ping)
  assert.equal(result.loss, server.loss)
  const partial = mergeServerIncremental(result, {
    cpu: 45, tcp_conn: null, udp_conn: null, processes: null, disk: null, gpu_info: null,
    name: null, os: null, ram_total: null, ping_ct: null, loss_ct: null
  })
  for (const key of ['tcp_conn', 'udp_conn', 'processes', 'disk', 'gpu_info', 'name', 'os', 'ram_total']) {
    assert.equal(partial[key], result[key], key)
  }
  assert.equal(partial.cpu, 45)
  assert.equal(partial.ping_ct, null)
  assert.equal(partial.loss_ct, null)
  const timeout = mergeServerIncremental(result, { ping_ct: null, loss_ct: 100, udp_conn: 14 })
  assert.equal(timeout.ping_ct, null)
  assert.equal(timeout.loss_ct, 100)
  const next = mergeServerIncremental(timeout, { ping_ct: 0, loss_ct: false, ping: [], loss: [{ ts: now, ct: false }] })
  assert.equal(next.ping_ct, 0)
  assert.equal(next.loss_ct, false)
  assert.equal(next.udp_conn, 14)
  assert.deepEqual(next.ping, [])
  assert.deepEqual(next.loss, [{ ts: now, ct: false }])
  assert.equal(server.cpu, 3)
})

test('glass view migration and theme options default safely without old display-mode dependencies', () => {
  const { normalizeGlassDashboardView: view, resolveDashboardThemeOptions: options } = dashboard
  for (const input of ['bar', 'ring', 'card']) assert.equal(view(input), 'card')
  for (const input of ['list', 'table']) assert.equal(view(input), 'table')
  assert.equal(view('compact'), 'compact')
  assert.equal(view('bad', 'compact'), 'compact')
  assert.equal(view(null), 'card')
  const defaults = {
    desktop_default_view: 'card', mobile_default_view: 'compact', show_overview: true,
    show_overview_online: true, show_overview_speed: true, show_overview_traffic: true,
    show_overview_value: true, default_currency: 'CNY', three_net_panel_count: 3
  }
  assert.deepEqual(options(null), defaults)
  assert.deepEqual(options({ default_currency: 'EUR', mobile_default_view: 'bad', three_net_panel_count: 9 }), {
    ...defaults, three_net_panel_count: 8
  })
  assert.deepEqual(options({ default_currency: 'EUR', mobile_default_view: 'bad', three_net_panel_count: 'bad' }), defaults)
  assert.equal(options({}, 'table').desktop_default_view, 'table')
  assert.equal(options({ desktop_default_view: 'compact' }, 'table').desktop_default_view, 'compact')
  assert.deepEqual(options({
    desktop_default_view: 'list', mobile_default_view: 'ring', default_currency: 'USD',
    show_overview: 'false', show_overview_online: false, show_overview_speed: '0',
    show_overview_traffic: true, show_overview_value: 0, three_net_panel_count: 0
  }), {
    ...defaults, desktop_default_view: 'table', mobile_default_view: 'card', default_currency: 'USD',
    show_overview: false, show_overview_online: false, show_overview_speed: false,
    show_overview_value: false, three_net_panel_count: 0
  })
  assert.equal(options({ three_net_panel_count: '8' }).three_net_panel_count, 8)
})

const nodes = [
  { id: 'a', name: 'Zulu', tags: 'fast,blue', os: 'Ubuntu', server_group: 'Edge', region: 'HK', cpu: 45,
    ram_used: 100, ram_total: 200, net_in_speed: 8, net_out_speed: 2, expire_date: dateAfter(5), sort_order: 2 },
  { id: 'b', name: 'Alpha', tags: 'red', os: 'Debian', region: 'us', cpu: 2,
    ram_used: 500, ram_total: 2000, net_in_speed: 1, net_out_speed: 25, sort_order: 1 },
  { id: 'c', name: 'Beta', server_group: 'Edge', region: 'xx', cpu: 80,
    ram_used: 90, ram_total: 100, net_in_speed: 2, net_out_speed: 3, expire_date: dateAfter(-1), sort_order: 3 }
]
const ids = options => dashboard.filterAndSortServers(nodes, { now, ...options }).map(s => s.id).join('')

test('search spans name, tags, group, region and OS, and combines with either filter', () => {
  for (const [query, expected] of [[' ZUlu ', 'a'], ['blue', 'a'], ['edge', 'ac'], ['US', 'b'], ['debian', 'b']]) {
    assert.equal(ids({ searchQuery: query }), expected)
  }
  assert.equal(ids({ currentFilter: 'Edge' }), 'ac')
  assert.equal(ids({ currentFilter: 'ungrouped' }), 'b')
  assert.equal(ids({ filterDimension: 'region', currentFilter: 'hk' }), 'a')
  assert.equal(ids({ filterDimension: 'region', currentFilter: 'US', searchQuery: 'alpha' }), 'b')
  assert.equal(ids({ filterDimension: 'region', currentFilter: 'unknown' }), 'c')
  assert.equal(ids({ searchQuery: 'debian', currentFilter: 'Edge' }), '')
})

test('six sorts keep the source intact and use RAM ratio, combined speeds and missing expiry last', () => {
  const expected = { default: 'bac', name: 'bca', cpu: 'cab', ram: 'cab', speed: 'bac', expire: 'cab' }
  for (const [sortBy, order] of Object.entries(expected)) assert.equal(ids({ sortBy }), order, sortBy)
  assert.equal(nodes.map(s => s.id).join(''), 'abc')
})

test('expiry badges, short uptime, offline report times and concise OS labels follow the supplied clock', async () => {
  assert.equal(makeCard({ expire_date: dateAfter(36500) }).expireStatus.value, 'normal')
  for (const [days, state, left] of [[-1, 'expired', 0], [0, 'expired', 0], [7, 'warning', 7], [7.5, 'normal', 8], [36501, 'long_term', null]]) {
    const card = makeCard({ expire_date: dateAfter(days) })
    assert.equal(card.expireStatus.value, state)
    assert.equal(card.expireDaysLeft.value, left)
    assert.ok(card.expireBadgeText.value)
  }
  assert.equal(makeCard().expireStatus.value, 'none')
  assert.equal(makeCard().expireDaysLeft.value, null)
  const card = makeCard({
    boot_time: (now - 12 * day) / 1000, report_timestamp: now - 18 * 60000, last_updated: now,
    os: 'Ubuntu 22.04.5 LTS (Jammy Jellyfish)', expire_date: dateAfter(3)
  })
  assert.equal(card.shortUptimeText.value, '12d')
  assert.equal(card.isOnline.value, false)
  assert.equal(card.offlineDurationText.value, '18m')
  assert.match(card.lastReportedText.value, /^\d{4}-\d\d-\d\d \d\d:\d\d$/)
  assert.equal(card.cleanOsText.value, 'Ubuntu 22.04')
  assert.equal(makeCard({ os: 'Debian GNU/Linux 12 (bookworm)' }).cleanOsText.value, 'Debian 12')
  try {
    await setLanguage('zh')
    assert.equal(card.shortUptimeText.value, '12 天')
    assert.match(card.expireBadgeText.value, /3/)
  } finally {
    await setLanguage('en')
  }
})

test('remaining value uses billing cycle and the active, original, CNY and USD rates', () => {
  const rates = { CNY: 1, USD: 0.15, EUR: 0.1 }
  const server = { price: '30', billing_cycle: 'month', currency: '€', expire_date: dateAfter(15) }
  const value = patch => dashboard.formatServerRemainingValue({ ...server, ...patch }, 'USD', rates, now)
  const result = value({})
  assert.match(makeCard({ ...server, currency: 'CNY' }).priceText.value, /^¥30\.00\//)
  assert.equal(result.formatted, '$22.50')
  assert.equal(result.value, '22.50')
  assert.equal(result.symbol, '$')
  assert.equal(result.currency, 'USD')
  assert.equal(result.cnyFormatted, '¥150.00')
  assert.equal(result.usdFormatted, '$22.50')
  assert.match(result.tooltip, /EUR.*15\.00.*CNY.*USD/)
  for (const patch of [{ price: '0' }, { price: '-1' }, { price: '' }, { expire_date: '' }, { expire_date: dateAfter(-1) }]) {
    assert.equal(value(patch), null)
  }
})

// 挂载组件的实际 setup 和生命周期，无需浏览器或网络。
const bases = ['https://a.example', 'https://b.example']
function frontendFixture(t, config, respond) {
  const apps = new Map(), requests = [], sockets = []
  const route = reactive({ params: { id: 'node' }, query: { apiIndex: '1' } })
  const router = {
    replace: t.mock.fn(location => Object.assign(route, location)),
    push: t.mock.fn()
  }
  const session = new Map()
  const globals = ['window', 'document', 'requestAnimationFrame', 'fetch', 'WebSocket', 'sessionStorage']
  const descriptors = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  t.after(() => {
    for (const state of [...apps.keys()].reverse()) unmount(state)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    storage.clear()
  })
  const reload = t.mock.fn()
  const events = new EventTarget()
  globalThis.window = {
    addEventListener: (type, fn) => { if (fn) events.addEventListener(type, fn) },
    removeEventListener: (type, fn) => { if (fn) events.removeEventListener(type, fn) },
    dispatchEvent: event => events.dispatchEvent(event),
    location: { ...window.location, reload, assign: t.mock.fn() }, innerWidth: 1200, __APP_API_BASES__: bases,
    setTimeout, clearTimeout, getComputedStyle: () => ({ getPropertyValue: () => '' })
  }
  globalThis.document = Object.assign(new EventTarget(), {
    hidden: false, querySelector: () => null,
    body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }
  })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value)
  } })
  globalThis.requestAnimationFrame = callback => callback()
  globalThis.fetch = async (url, options) => {
    const { method, headers, credentials, signal } = options
    const request = { url, method, headers, credentials, signal, body: options.body && JSON.parse(options.body) }
    requests.push(request)
    return respond(url, requests.length, request)
  }
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) { super(); this.url = url; sockets.push(this) }
    send(payload) { this.subscription = JSON.parse(payload) }
    close() { this.closed = true }
  }
  const { createApp } = createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode: () => ({}), nextSibling: () => null
  })
  const mount = async (path, props = {}, appConfig = config) => {
    const { default: component } = await vite.ssrLoadModule('/src/frontend/' + path + '.vue')
    const subject = { ...component, render: () => null }
    const attributes = reactive({ ...props })
    const app = createApp({ render: () => h(subject, { ...attributes }) })
    app.provide(ssrContextKey, {})
    app.provide(routeLocationKey, route)
    app.provide(routerKey, router)
    app.provide('appConfig', appConfig)
    const { setupState: state, provides } = app.mount({}).$.subTree.component
    apps.set(state, { app, attributes, provides })
    await nextTurn()
    return state
  }
  const setProps = async (state, props) => {
    Object.assign(apps.get(state).attributes, props)
    await nextTurn()
  }
  const unmount = state => {
    apps.get(state).app.unmount()
    apps.delete(state)
  }
  const visibility = hidden => {
    document.hidden = hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const provided = state => apps.get(state).provides
  return { mount, setProps, unmount, requests, sockets, reload, visibility, route, router, events, provided }
}

// 可复用挂载后的状态，验证异步请求完成后的真实 Vue 模板。
async function renderComponent(path, props, state, context = {}) {
  const { default: component } = await vite.ssrLoadModule('/src/frontend/' + path + '.vue')
  const app = createSSRApp(state ? { ...component, setup: () => state } : component, props)
  app.provide(routerKey, {})
  if (context.route) app.provide(routeLocationKey, context.route)
  if (context.appConfig) app.provide('appConfig', context.appConfig)
  if (context.activeThemeOptions) app.provide('activeThemeOptions', context.activeThemeOptions)
  app.component('RouterLink', { render() { return h('a', this.$slots.default()) } })
  return renderToString(app, context)
}

test('首页导航保留三种视图和可选货币切换，不再包含搜索或排序', async t => {
  frontendFixture(t, {}, () => Response.json({}))
  const props = { mode: 'dashboard', currentView: 'compact', showPrice: true, currency: 'USD' }
  const html = await renderComponent('components/GlassNavbar', props)
  const tools = html.match(/class="navbar-tools"([^]*?)class="navbar-actions"/)?.[1]
  assert.ok(tools)
  assert.deepEqual([...tools.matchAll(/aria-pressed="(\w+)"[^>]*aria-label="([^"]+)"/g)].map(m => m.slice(1)),
    [['false', 'Cards'], ['true', 'Compact'], ['false', 'Table']])
  assert.match(tools, /class="navbar-currency"[^>]*>USD<\/button>/)
  assert.doesNotMatch(html, /type="search"|<select\b/)
  assert.doesNotMatch(await renderComponent('components/GlassNavbar', { ...props, showPrice: false }), /navbar-currency/)
})

const dashboardSource = readFileSync(new URL('../src/frontend/views/Dashboard.vue', import.meta.url), 'utf8')
const navbarSource = readFileSync(new URL('../src/frontend/components/GlassNavbar.vue', import.meta.url), 'utf8')
const overviewMetrics = html => html.split(/<span class="overview-metric"[^>]*>/).slice(1)
const metricPair = metric => metric.split(/<span class="overview-number"[^>]*>/)
  .map(part => part.replace(/<[^>]*>/g, ' ').trim().replace(/\s+/g, ' '))

test('首页概览分列显示在线和离线数、时钟、双向速率和流量', async t => {
  t.mock.method(Date, 'now', () => now)
  const server = {
    id: 'node', report_timestamp: now, net_in_speed: 102.4 * 1024 ** 2, net_out_speed: 512 * 1024,
    net_rx: 1.5 * 1024 ** 4, net_tx: 902.5 * 1024 ** 3
  }
  const { mount } = frontendFixture(t, {}, url => Response.json({
    servers: url.startsWith(bases[0]) ? [server] : [], sysConfig: { show_price: false }
  }))
  const page = await mount('views/Dashboard')
  const overview = async () => (await renderComponent('views/Dashboard', {}, page))
    .match(/<div class="overview"[^]*?(?=<div class="filter-tools")/)[0]
  const cards = (await overview()).split(/<(?:div|button)\b[^>]*class="surface overview-item[^>]*>/).slice(1).map(overviewMetrics)
  assert.deepEqual(cards.map(card => card.length), [2, 2, 2])
  const [[counts, clock], speed, traffic] = cards
  assert.match(counts, /class="overview-label"[^]*?<\/svg><span title="Online"[^>]*>Online<\/span>/)
  assert.match(counts, /class="overview-number overview-counts"[^>]*><span class="overview-ratio"[^>]*><b class="positive"[^>]*>1<\/b>/)
  assert.match(counts, /<span class="overview-total" title="Total nodes"[^>]*>\/ 1<\/span><\/span><span class="overview-offline"[^>]*>Offline <b[^>]*>0<\/b><\/span>/)
  assert.doesNotMatch(counts, /negative/)
  assert.match(clock, /title="Current time"[^>]*><span[^>]*>Current time<\/span><\/span><span class="overview-number"[^>]*><time[^>]*>\d{2}:\d{2}:\d{2}<\/time>/)
  assert.match(speed[1], /class="overview-label" title="Upload speed"/)
  assert.match(traffic[1], /class="overview-label" title="Outbound traffic"/)
  assert.deepEqual(speed.map(metricPair), [
    ['Download speed', '↓ 102.4 MB/s'], ['Upload speed', '↑ 512 KB/s']
  ])
  assert.deepEqual(traffic.map(metricPair), [
    ['Inbound traffic', '↓ 1.5 TB'], ['Outbound traffic', '↑ 902.5 GB']
  ])
  page.servers[0].report_timestamp = now - day
  try {
    await setLanguage('zh')
    assert.match(await overview(), /<span class="(?:negative overview-offline|overview-offline negative)"[^>]*>离线 <b[^>]*>1<\/b><\/span>/)
    page.servers[0].report_timestamp = now
    page.servers.push(...[2, 3, 4].map(id => ({ id: String(id), report_timestamp: now })))
    const online = await overview()
    assert.match(online, /class="overview-ratio"[^>]*><b class="positive"[^>]*>4<\/b><span class="overview-total"[^>]*>\/ 4<\/span><\/span>/)
    assert.match(online, /<span class="overview-offline"[^>]*>离线 <b[^>]*>0<\/b><\/span>/)
    assert.doesNotMatch(online, /negative/)
  } finally {
    await setLanguage('en')
  }
})

test('财务概览整卡打开弹窗，剩余价值和月均支出同步切换货币', async t => {
  t.mock.method(Date, 'now', () => now)
  const server = { id: 'node', price: '120', currency: 'CNY', billing_cycle: 'month', expire_date: dateAfter(15) }
  const { mount } = frontendFixture(t, {}, url => url.endsWith('/api/servers')
    ? Response.json({ servers: url.startsWith(bases[0]) ? [server] : [], sysConfig: { show_price: true } })
    : Response.json({ rates: { USD: 0.15 } }))
  const page = await mount('views/Dashboard')
  const renderButton = compile(dashboardSource.match(/<button\s+v-if="sysConfig\.show_price[^]*?<\/button>/)[0])
  let button
  const checkAmounts = async (remaining, monthly) => {
    const html = await renderToString(createSSRApp({ render: () => (button = renderButton(page, [])) }))
    assert.match(html, /<button type="button" class="surface overview-item finance-trigger" aria-haspopup="dialog">/)
    assert.match(html, /class="overview-label" title="Monthly Avg"><span>Monthly Avg<\/span><span class="down finance-arrow" aria-hidden="true">↗<\/span>/)
    assert.doesNotMatch(html, /CNY|USD/)
    assert.deepEqual(overviewMetrics(html).map(metricPair), [
      ['Remaining value', remaining], ['Monthly Avg ↗', monthly]
    ])
    assert.equal(page.financeItems[2].amount, page.monthlyAverageCost)
  }
  await checkAmounts('¥60.00', '¥120.00')
  const showModal = t.mock.fn()
  page.financeDialog = { showModal }
  await button.props.onClick()
  assert.equal(showModal.mock.callCount(), 1)
  page.handleCurrencyChange('USD')
  await checkAmounts('$9.00', '$18.00')
  const html = await renderComponent('views/Dashboard', {}, page)
  assert.equal(html.match(/class="surface overview-item/g).length, 4)
  assert.match(html, /class="finance-figures"[^]*?Monthly Avg<\/span><strong[^>]*>\$18\.00<\/strong>/)
  page.handleCurrencyChange('CNY')
  await checkAmounts('¥60.00', '¥120.00')
})

test('概览桌面双栏左对齐，平板和手机保留双列网格，手机次指标单行两端对齐', () => {
  const [desktop, narrow] = dashboardSource.split('@media (max-width: 1020px)')
  const [tablet, mobile] = narrow.split('@media (max-width: 639px)')
  assert.match(desktop, /\.overview\s*\{[^}]*grid-auto-flow: column;[^}]*grid-auto-columns: minmax\(0, 1fr\)/)
  assert.match(desktop, /\.overview-item\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(desktop, /\.overview-online\s*\{[^}]*grid-template-columns: minmax\(0, 1\.22fr\) minmax\(0, 1fr\)/)
  assert.match(desktop, /\.overview-metric \+ \.overview-metric\s*\{[^}]*border-inline-start: 1px solid var\(--line\)[^}]*text-align: left/)
  assert.match(desktop, /\.overview-metric \+ \.overview-metric \.overview-label\s*\{[^}]*justify-content: flex-start/)
  assert.doesNotMatch(desktop, /\.overview-metric \+ \.overview-metric(?: \.overview-label)?\s*\{[^}]*(?:text-align: right|justify-content: flex-end)/)
  assert.match(desktop, /\.overview-number\s*\{[^}]*font-variant-numeric: tabular-nums/)
  assert.match(desktop, /\.overview-counts\s*\{[^}]*display: flex;[^}]*align-items: baseline;[^}]*flex-wrap: wrap/)
  assert.match(desktop, /\.overview-ratio\s*\{[^}]*display: inline-flex;[^}]*align-items: baseline;[^}]*white-space: nowrap/)
  assert.match(desktop, /\.overview-total, \.overview-offline\s*\{[^}]*font-size: \.72em;[^}]*line-height: 1\.2;/)
  assert.match(desktop, /\.overview-offline b\s*\{[^}]*font-size: inherit;[^}]*font-weight: 600;[^}]*color: inherit/)
  assert.match(desktop, /\.finance-arrow\s*\{[^}]*flex: none;[^}]*margin-inline-start: auto/)
  assert.match(tablet, /\.overview\s*\{[^}]*grid-auto-flow: row;[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(tablet, /\.overview-item:last-child:nth-child\(odd\)\s*\{[^}]*grid-column: 1 \/ -1/)
  assert.doesNotMatch(mobile, /\.overview\s*\{[^}]*grid-template-columns:/)
  assert.match(mobile, /\.overview\s*\{[^}]*gap: 9px/)
  assert.match(mobile, /\.overview-item\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/)
  assert.match(mobile, /\.overview-counts\s*\{[^}]*justify-content: space-between;[^}]*align-items: baseline/)
  assert.match(mobile, /\.overview-total, \.overview-offline\s*\{[^}]*font-size: max\(13px, \.72em\)/)
  assert.match(mobile, /\.overview-metric \+ \.overview-metric\s*\{[^}]*display: flex;[^}]*align-items: baseline;[^}]*justify-content: space-between;/)
  assert.match(mobile, /\.overview-metric \+ \.overview-metric\s*\{[^}]*border-inline-start: 0;\s*padding-inline-start: 0;\s*border-block-start: 1px solid var\(--line\)/)
  assert.match(mobile, /\.overview-metric \+ \.overview-metric \.overview-label\s*\{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/)
  assert.match(mobile, /\.overview-metric \+ \.overview-metric \.overview-number\s*\{[^}]*font-size: 13px;[^}]*white-space: nowrap;[^}]*text-align: right/)
  assert.match(mobile, /\.finance-trigger \.overview-metric:first-child \.overview-label\s*\{[^}]*padding-inline-end: 18px/)
  assert.match(mobile, /\.finance-arrow\s*\{[^}]*position: absolute;[^}]*inset-block-start: 10px;[^}]*inset-inline-end: 10px/)
})

test('首页筛选栏在网格和表格上方提供搜索、六种排序和键盘操作', async t => {
  const { mount } = frontendFixture(t, {}, url => Response.json({
    servers: url.startsWith(bases[0]) ? nodes : [], sysConfig: { show_price: false }
  }))
  const page = await mount('views/Dashboard')
  const renderPage = () => renderComponent('views/Dashboard', {}, page)
  const html = await renderPage()
  const toolbar = html.match(/class="filter-tools"[^]*?<\/div>\s*<\/div>/)?.[0]
  assert.ok(toolbar && html.indexOf('class="node-grid"') > html.indexOf(toolbar))
  assert.match(toolbar, /class="filter-switch surface"[^]*?class="filter-items"[^]*?class="filter-controls"/)
  const controls = toolbar.split('class="filter-controls"')[1]
  assert.match(controls, /class="filter-search surface"[^]*?<input[^>]*type="search"[^>]*aria-keyshortcuts="\/"/)
  assert.match(controls, /<kbd[^>]*>\/<\/kbd>/)
  assert.match(controls, /class="filter-sort surface"[^]*?<select[^>]*aria-label="Default order" title="Default order"/)
  assert.deepEqual([...controls.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map(m => m.slice(1)), [
    ['default', 'Default order'], ['name', 'Name'], ['cpu', 'CPU usage'],
    ['ram', 'Memory usage'], ['speed', 'Network speed'], ['expire', 'Expiry date']
  ])

  // SSR 不保留事件，用同一份模板的客户端绑定驱动已挂载的页面。
  const source = readFileSync(new URL('../src/frontend/views/Dashboard.vue', import.meta.url), 'utf8')
  const renderControls = compile(source.match(/<div class="filter-controls">[^]*?<\/div>/)[0])
  let group
  await renderToString(createSSRApp({ render: () => (group = renderControls(page, [])) }))
  const [search, sort] = group.children
  const input = search.children.find(child => child.type === 'input').props
  const select = sort.children.find(child => child.type === 'select').props
  const keydown = (key, props) => Object.assign(new Event('keydown', { cancelable: true }), { key, ...props })
  assert.equal(window.dispatchEvent(keydown('/')), true)
  const focus = t.mock.fn(), blur = t.mock.fn()
  page[input.ref] = { focus, blur }
  for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
    assert.equal(window.dispatchEvent(keydown('/', { [flag]: true })), true)
  }
  const handled = keydown('/')
  handled.preventDefault()
  window.dispatchEvent(handled)
  const slashOn = target => Object.defineProperty(keydown('/'), 'target', { value: target })
  const element = name => ({ closest: selector => selector.includes(name) })
  for (const name of ['input', 'textarea', 'select', '[role="textbox"]']) {
    assert.equal(window.dispatchEvent(slashOn(element(name))), true, name)
  }
  assert.equal(window.dispatchEvent(slashOn({ isContentEditable: true })), true)
  document.body.classList.contains = name => name === 'theme-config-open'
  window.dispatchEvent(keydown('/'))
  document.body.classList.contains = () => false
  assert.equal(focus.mock.callCount(), 0)
  assert.equal(window.dispatchEvent(keydown('/')), false)
  assert.equal(focus.mock.callCount(), 1)
  const afterButton = slashOn(element('button'))
  window.dispatchEvent(afterButton)
  assert.equal(afterButton.defaultPrevented, true)
  assert.equal(focus.mock.callCount(), 2)
  const shiftedSlash = keydown('/', { code: 'Digit7', shiftKey: true })
  window.dispatchEvent(shiftedSlash)
  assert.equal(shiftedSlash.defaultPrevented, true)
  assert.equal(focus.mock.callCount(), 3)

  input['onUpdate:modelValue']('edge')
  assert.deepEqual(page.filteredServers.map(s => s.name), ['Zulu', 'Beta'])
  select['onUpdate:modelValue']('cpu')
  page.switchView('table')
  const table = await renderPage()
  assert.match(table, /class="filter-controls"[^]*?value="edge"[^]*?<option value="cpu"[^>]* selected[^]*?<table\b/)
  assert.match(table, /<tbody\b[^]*?>Beta<[^]*?>Zulu</)
  assert.doesNotMatch(table, /<kbd|>Alpha</)
  input.onKeydown(keydown('Escape'))
  assert.equal(blur.mock.callCount(), 1)
  assert.equal(page.searchQuery, '')
  assert.deepEqual(page.filteredServers.map(s => s.name), ['Beta', 'Zulu', 'Alpha'])
})

test('页脚只在自定义备注可见时渲染，主题更新不会恢复署名或版本提示', async t => {
  const { mount } = frontendFixture(t, { theme_options: { custom_footer_text: '站点备注', hide_extra_footer: false } })
  const footer = await mount('components/Footer')
  const renderFooter = () => renderComponent('components/Footer', {}, footer)
  const html = await renderFooter()
  assert.match(html, /<footer class="footer status-bar"[^>]*><span class="footer-note"[^>]*>站点备注<\/span><\/footer>/)
  assert.doesNotMatch(html, /Powered by|CF Server Monitor|footer-credit|footer-version/)
  for (const detail of [{ custom_footer_text: '', hide_extra_footer: false }, { custom_footer_text: '  ' },
    { custom_footer_text: '隐藏备注', hide_extra_footer: true }]) {
    window.dispatchEvent(new CustomEvent('theme-options-changed', { detail }))
    assert.doesNotMatch(await renderFooter(), /<footer\b|Powered by|CF Server Monitor|隐藏备注/)
  }
})

test('首页同帧回放和响应式写回都清除上一轮的探测字段', async t => {
  const { mount } = frontendFixture(t, {}, url => Response.json({
    servers: url.startsWith(bases[0]) ? [{ id: 'node', ping_ct: 20, loss_ct: 10, ping_cu: 15, loss_cu: 1 }] : []
  }))
  const page = await mount('views/Dashboard')
  const ts = Date.now()
  const samples = [{ ping_ct: 25, loss_ct: 8 }, { ping_ct: 220, loss_cu: 2 }, { cpu: 50 }].map(data => ({ ts, data }))
  page.queueUpdates([{ serverId: 'node', samples }], 0, ts)
  page.runDashboardTick()
  const server = page.servers[0]
  assert.equal(server.cpu, 50)
  assert.equal(server.ping_ct, 220)
  assert.equal(Object.hasOwn(server, 'loss_ct'), false)
  assert.equal(server.loss_cu, 2)
  assert.equal(Object.hasOwn(server, 'ping_cu'), false)
  assert.equal(makeCard(server).latencySummary.value.color, yellow)
})

test('地区排在分组前，切换维度后全部节点始终在同一网格内按全局顺序展示', async t => {
  const { mount } = frontendFixture(t, {}, url => Response.json({
    servers: url.startsWith(bases[0]) ? nodes : [], sysConfig: { show_price: false }
  }))
  const page = await mount('views/Dashboard')
  assert.equal(page.filterDimension, 'region')
  assert.deepEqual(page.dimensions.map(item => item.key), ['region', 'group'])
  assert.deepEqual(page.filterOptions.map(item => item.key), ['all', 'hk', 'us', 'unknown'])
  const checkFlat = order => {
    assert.deepEqual(page.sections, [{ key: 'all', servers: page.filteredServers }])
    assert.equal(page.sections[0].servers.map(s => s.id).join(''), order)
  }
  checkFlat('bac')
  page.currentFilter = 'hk'
  checkFlat('a')
  page.setDimension('group')
  assert.equal(page.currentFilter, 'all')
  assert.deepEqual(page.filterOptions.map(item => item.key), ['all', 'Edge', 'ungrouped'])
  page.sortBy = 'cpu'
  checkFlat('cab')
  const html = await renderComponent('views/Dashboard', {}, page)
  assert.equal(html.match(/class="node-grid"/g)?.length, 1)
  const section = html.match(/<section class="node-section"[^]*?<\/section>/)?.[0]
  assert.ok(section)
  assert.doesNotMatch(section, /<h2/)
  page.currentFilter = 'Edge'
  checkFlat('ca')
  page.setDimension('region')
  assert.equal(page.currentFilter, 'all')
  checkFlat('cab')
})

test('卡片与详情负载以三个独立数字展示，保留完整提示、8px 间距与单行截断', async t => {
  const server = { id: 'node', name: 'Test', load_avg: '0.12, 0.15 0.08' }
  const { mount } = frontendFixture(t, { site_configs: [{}, {}] }, url =>
    Response.json(url.includes('/history/') ? [] : server))
  const page = await mount('views/ServerDetail')
  for (const [raw, values] of [
    [server.load_avg, ['0.12', '0.15', '0.08']],
    ['12.345 1.1 0', ['12.35', '1.10', '0.00']],
    [null, ['0.00', '0.00', '0.00']]
  ]) {
    server.load_avg = raw
    page.server.load_avg = raw
    const card = await renderComponent('components/ServerCard', { server })
    const detail = await renderComponent('views/ServerDetail', {}, page)
    for (const [html, tag, parts] of [[card, 'div', ['Load', ...values]], [detail, 'dd', values]]) {
      const block = html.match(new RegExp(`<${tag} class="[^"]*load-values"[^]*?</${tag}>`))?.[0]
      assert.ok(block?.includes(`title="${parts.join(' ')}"`))
      assert.deepEqual([...block.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(match => match[1]), parts)
      assert.equal(block.replace(/<[^>]+>|\s/g, ''), parts.join(''))
    }
  }
  const css = readFileSync(new URL('../src/frontend/styles/glass.css', import.meta.url), 'utf8')
  const loadStyles = css.match(/\.load-values\s*\{([^}]+)\}/)[1]
  for (const rule of ['white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis', 'font-variant-numeric: tabular-nums']) {
    assert.ok(loadStyles.includes(rule), rule)
  }
  assert.match(css, /\.load-values > span \+ span\s*\{[^}]*margin-inline-start: 8px/)
})

test('卡片、紧凑卡和表格显示最新探测颜色，详情用同一规则判断平均丢包和延迟', async t => {
  const { mount } = frontendFixture(t, { site_configs: [{}, {}] }, url =>
    Response.json(url.includes('/history/') ? [{ timestamp: Date.now(), ping_ct: 20, loss_ct: 5 }] : { id: 'node' }))
  const page = await mount('views/ServerDetail')
  for (const [ping, loss, tone, color] of [
    [199, null, 'good', green], [200, 0, 'warn', yellow], [500, null, 'warn', yellow],
    [20, 0.1, 'warn', yellow], [20, 4.99, 'warn', yellow], [20, 5, 'bad', red], [null, 0, 'bad', red]
  ]) {
    assert.equal(page.latencyTone(ping, loss), 'detail-' + tone)
    const server = { id: 'node', name: 'Test', ping_ct: ping, loss_ct: loss, ping: [{ ct: 12 }], loss: [{ ct: 0 }] }
    const value = ping === null ? 'TIMEOUT' : ping + 'ms'
    for (const component of ['ServerCard', 'ServerCompactCard', 'ServerTable']) {
      const html = await renderComponent('components/' + component, component === 'ServerTable' ? { servers: [server] } : { server })
      const element = html.split('>' + value + '<')[0].split('<').at(-1)
      assert.ok(element.includes('color:' + color), `${component} ${value} ${loss}%: ${element}`)
    }
  }
  assert.equal(page.latencyTone(null), 'detail-bad')
  assert.equal(page.latencyTone(null, false), 'detail-muted')
  assert.equal(page.latencyTone(false), 'detail-muted')
  assert.equal(page.latencyTone(undefined), 'detail-muted')
  const html = await renderComponent('views/ServerDetail', {}, page)
  assert.match(html, /<span class="detail-bad"[^>]*>[^<]*20\s*ms/)
})

test('详情页按原始均值着色，展示值仍按一位小数舍入', async t => {
  const rows = [0, 1, 2].map(index => ({
    timestamp: Date.now() - (2 - index) * 60_000,
    ping_ct: 21, loss_ct: index === 2 ? 0.1 : 0,
    ping_cu: 31, loss_cu: index === 2 ? 4.9 : 5,
    ping_cm: index === 2 ? 199.9 : 200, loss_cm: 0
  }))
  const { mount } = frontendFixture(t, { site_configs: [{}, {}] }, url =>
    Response.json(url.includes('/history/') ? rows : { id: 'node' }))
  const page = await mount('views/ServerDetail')
  const html = await renderComponent('views/ServerDetail', {}, page)
  assert.match(html, /<span class="detail-warn"[^>]*>[^<]*21ms/)
  assert.match(html, /<span class="detail-warn"[^>]*>[^<]*31ms/)
  assert.match(html, /<span class="detail-good"[^>]*>[^<]*200ms/)
  assert.equal(html.match(/<b class="detail-warn"[^>]*>0\.0%<\/b>/g)?.length, 2)
  assert.equal(html.match(/<b class="detail-warn"[^>]*>5\.0%<\/b>/g)?.length, 2)
})

function renderLatencyPanel(card, props) {
  return renderComponent('components/ServerLatencyPanel', {
    hasThreeNetDetails: card.hasThreeNetDetails.value, threeNetDetails: card.threeNetDetails.value,
    pingList: card.pingList.value, hasPingData: card.hasPingData.value, ...props,
    getPingColor: card.getPingColor, getLossColor: card.getLossColor, formatPingValue: card.formatPingValue,
    formatLossValue: card.formatLossValue, isPingValid: card.isPingValid, timeoutText: 'TIMEOUT'
  })
}

test('两种回退面板均显示零延迟及仅来自历史的读数，按各自丢包率着色', async () => {
  const card = makeCard({
    ping_ct: 0, loss_ct: 0, ping_cu: 0, loss_cu: 5,
    ping: [{ ts: now, cm: 223 }], loss: [{ ts: now, cm: 1 }]
  })
  assert.deepEqual(card.pingList.value.map(({ value, loss }) => [value, loss]), [[0, 0], [0, 5], [223, 1]])
  for (const variant of ['bar', 'ring']) {
    const html = await renderLatencyPanel(card, { variant, showThreeNetDetails: false })
    assert.match(html, /color:var\(--accent-green\)[^>]*>0ms</)
    assert.match(html, /color:var\(--accent-red\)[^>]*>0ms</)
    assert.match(html, /color:var\(--accent-yellow\)[^>]*>223ms</)
  }
})

test('探测面板用最新丢包率判断延迟，空行文字使用弱化色', async () => {
  const server = { id: 'node', name: 'Test', ping_ct: 42, loss_ct: 5, ping: [{ ct: 42 }], loss: [{ ct: 0 }] }
  const card = makeCard(server)
  const panel = await renderLatencyPanel(card, { showThreeNetDetails: true })
  const emptyValues = panel.match(/<strong[^>]*>No samples<\/strong>/g)
  assert.equal(emptyValues.length, 4)
  for (const value of emptyValues) {
    assert.ok(value.includes('color:var(--text-muted)'))
    assert.ok(!value.includes(neutral))
  }
  for (const html of [panel, await renderComponent('components/ServerCard', { server })]) {
    assert.match(html, /color:var\(--accent-red\)[^>]*>42ms</)
    assert.match(html, /color:var\(--text-muted\)[^>]*>No samples</)
  }
})

test('主题抽屉在明暗切换后为每个色块使用自己的前景色', async t => {
  const { mount } = frontendFixture(t, { authorization: true }, () => Response.json({}))
  const drawer = await mount('components/ThemeConfigDrawer')
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'monochrome')
  for (const mode of ['dark', 'light']) {
    drawer.draft.appearance_mode = mode
    const ctx = {}
    await renderComponent('components/ThemeConfigDrawer', {}, drawer, ctx)
    const swatches = [...ctx.teleports.body.matchAll(/<button[^>]*--swatch:([^;]+);--swatch-fg:([^;]+);[^>]*>/g)]
    assert.equal(swatches.length, 7)
    assert.match(swatches[0][0], /aria-pressed="true"/)
    assert.equal(swatches[0][1], mode === 'dark' ? '#f4f4f5' : '#18181b')
    for (const [index, swatch] of swatches.entries()) {
      assert.equal(swatch[2], mode === 'light' ? '#ffffff' : index === 0 ? '#111827' : '#071527')
    }
  }
  await drawer.cancel()
})

test('后台未登录时隐藏主题设置抽屉按钮且拒绝打开或保存，登录后或失效时实时同步', async t => {
  let status = 200
  const config = {
    authorization: true,
    site_configs: [{ authorization: false }, { authorization: true }]
  }
  let loggedIn = false
  const { mount, requests } = frontendFixture(t, config, url => {
    if (url.endsWith('/api/config')) return Response.json({ authorization: loggedIn && url.startsWith(bases[1]) })
    return status === 401 ? new Response(null, { status: 401 }) : Response.json({ success: true })
  })
  await mount('App')

  // 未登录且即使残留过期 token，站点 authorization=false 时也必须隐藏按钮并禁止打开/保存
  storage.set(siteATokenKey, 'expired')
  const guestNavbarHtml = await renderComponent('components/GlassNavbar', { mode: 'dashboard', apiIndex: 0 }, null, { appConfig: config })
  assert.doesNotMatch(guestNavbarHtml, /theme-config-btn/)
  const guestDrawer = await mount('components/ThemeConfigDrawer', { apiIndex: 0 })
  assert.equal(guestDrawer.admin, false)
  await guestDrawer.showDrawer()
  assert.equal(guestDrawer.open, false)
  await guestDrawer.save()
  assert.equal(guestDrawer.saved, false)
  assert.equal(guestDrawer.error, guestDrawer.trans.themeConfigLoginRequired)
  assert.equal(requests.length, 0)

  // 仅靠服务端 authorization=true（如 HttpOnly Cookie）也可显示按钮并保存
  storage.clear()
  const authedNavbarHtml = await renderComponent('components/GlassNavbar', { mode: 'detail', apiIndex: 1 }, null, { appConfig: config })
  assert.match(authedNavbarHtml, /theme-config-btn/)
  assert.match(authedNavbarHtml, /navbar-lang-btn/)
  assert.doesNotMatch(authedNavbarHtml, /<select\b/)
  const authedDrawer = await mount('components/ThemeConfigDrawer', { apiIndex: 1 })
  assert.equal(authedDrawer.admin, true)
  await authedDrawer.showDrawer()
  assert.equal(authedDrawer.open, true)
  await authedDrawer.save()
  assert.equal(authedDrawer.saved, true)
  assert.equal(authedDrawer.open, false)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, bases[1] + '/api/theme_options')
  assert.equal(requests[0].credentials, 'include')
  assert.equal(new Headers(requests[0].headers).has('Authorization'), false)

  // 保存时若后端返回 401，报错而非提示保存成功，并撤销管理员状态隐藏按钮
  status = 401
  await authedDrawer.showDrawer()
  const previousTheme = authedDrawer.currentTheme
  const previousOptions = config.site_configs[1].theme_options
  const published = []
  window.addEventListener('theme-options-changed', e => published.push(e.detail))
  authedDrawer.draft.appearance_mode = previousTheme === 'light' ? 'dark' : 'light'
  await authedDrawer.changeLanguage({ target: { value: 'zh' } })
  assert.equal(authedDrawer.currentLang, 'zh')
  assert.notEqual(authedDrawer.currentTheme, previousTheme)
  const beforeSave = published.length
  await authedDrawer.save()
  await nextTurn()
  assert.equal(authedDrawer.saved, false)
  assert.equal(authedDrawer.admin, false)
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(config.authorization, false)
  assert.equal(authedDrawer.currentTheme, previousTheme)
  assert.equal(authedDrawer.currentLang, 'en')
  assert.equal(storage.has('language_preference'), false)
  assert.deepEqual(published.slice(beforeSave), [previousOptions])
  assert.equal(authedDrawer.error, authedDrawer.trans.themeConfigLoginRequired)
  assert.equal(authedDrawer.open, false)
  const ctx = {}
  assert.doesNotMatch(await renderComponent('components/ThemeConfigDrawer', { apiIndex: 1 }, authedDrawer, ctx), /theme-config-btn/)
  assert.match(ctx.teleports.body, /role="alert"/)
  assert.ok(ctx.teleports.body.includes(authedDrawer.trans.themeConfigLoginRequired))
  assert.doesNotMatch(ctx.teleports.body, /role="dialog"|role="status"/)

  // 其他标签页登录或退出通过 storage 事件同步显示与关闭
  const loginEvent = new Event('storage')
  loginEvent.key = siteBTokenKey
  loginEvent.newValue = 'fresh-token'
  loggedIn = true
  window.dispatchEvent(loginEvent)
  assert.equal(authedDrawer.admin, false)
  await nextTurn()
  assert.equal(guestDrawer.admin, false)
  assert.equal(authedDrawer.admin, true)
  await authedDrawer.showDrawer()
  assert.equal(authedDrawer.open, true)
  const logoutEvent = new Event('storage')
  logoutEvent.key = siteBTokenKey
  logoutEvent.newValue = null
  loggedIn = false
  window.dispatchEvent(logoutEvent)
  await nextTurn()
  assert.equal(authedDrawer.admin, false)
  assert.equal(authedDrawer.open, false)
})

const drawerPath = 'components/ThemeConfigDrawer'
const navbarPath = 'components/GlassNavbar'
const adminPath = 'views/admin/index'
const siteATokenKey = 'jwt_token:' + bases[0]
const siteBTokenKey = 'jwt_token:' + bases[1]
const storageEvent = (key, newValue = null) => window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }))
const syncEvent = index => storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[index], v: 1, t: 123 }))
const twoSites = () => ({
  authorization: true,
  site_configs: [
    { authorization: true, theme_options: { accent_color: 'blue' } },
    { authorization: true, theme_options: { accent_color: 'rose' } }
  ]
})
function deferredResponse() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

test('主题抽屉拒绝缺失授权、非布尔授权、空站点和非法索引，不采信过期令牌或汇总权限', async t => {
  const config = {}
  const { mount, requests, unmount } = frontendFixture(t, config)
  storage.set(siteATokenKey, 'expired')
  const refuse = async apiIndex => {
    const drawer = await mount(drawerPath, { apiIndex })
    assert.equal(drawer.admin, false)
    assert.equal(drawer.getTargetConfig(), null)
    assert.doesNotMatch(await renderComponent(drawerPath, { apiIndex }, drawer), /theme-config-btn/)
    await drawer.showDrawer()
    assert.equal(drawer.open, false)
    await drawer.save()
    assert.equal(drawer.error, drawer.trans.themeConfigLoginRequired)
    assert.equal(drawer.saved, false)
    unmount(drawer)
  }
  await refuse(0)
  Object.assign(config, twoSites())
  for (const slot of [null, {}, { authorization: 'true' }]) {
    config.site_configs[1] = slot
    await refuse(1)
  }
  for (const index of [-1, 0.5, 2, 99]) await refuse(index)
  assert.equal(config.site_configs[0].authorization, true)
  assert.equal(config.authorization, true)
  assert.equal(requests.length, 0)
})

test('保存前已失去权限时立即回滚、不发送请求，另外一站仍有权限', async t => {
  const config = twoSites()
  const { mount, requests } = frontendFixture(t, config)
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  drawer.draft.accent_color = 'amber'
  config.site_configs[1].authorization = false
  await drawer.save()
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, false)
  assert.equal(config.authorization, true)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'rose')
  assert.equal(requests.length, 0)
  const ctx = {}
  await renderComponent(drawerPath, { apiIndex: 1 }, drawer, ctx)
  assert.match(ctx.teleports.body, /role="alert"/)
  assert.ok(ctx.teleports.body.includes(drawer.trans.themeConfigLoginRequired))
})

test('200 HTML、空数据或非严格成功响应都保留草稿并显示失败提示', async t => {
  const config = twoSites()
  const responses = [new Response('<html>login</html>'), ...[null, {}, { success: false }, { success: 1 }].map(data => Response.json(data))]
  const { mount } = frontendFixture(t, config, () => responses.shift())
  const drawer = await mount(drawerPath)
  await drawer.showDrawer()
  drawer.draft.accent_color = 'amber'
  while (responses.length) {
    await drawer.save()
    assert.equal(drawer.open, true)
    assert.equal(drawer.saved, false)
    assert.equal(drawer.error, drawer.trans.saveFailed)
    assert.equal(config.site_configs[0].theme_options.accent_color, 'blue')
    const ctx = {}
    await renderComponent(drawerPath, {}, drawer, ctx)
    assert.match(ctx.teleports.body, /role="alert"/)
    assert.doesNotMatch(ctx.teleports.body, /role="status"/)
  }
})

test('两个已授权站点之间切换也会关闭抽屉，不能把旧草稿提交到新站点', async t => {
  const config = twoSites()
  const { mount, requests, setProps } = frontendFixture(t, config, () => Response.json({ success: true }))
  const drawer = await mount(drawerPath)
  await drawer.showDrawer()
  drawer.draft.accent_color = 'amber'
  await setProps(drawer, { apiIndex: 1 })
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, true)
  await drawer.save()
  assert.equal(requests.length, 0)
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'rose')
  await drawer.save()
  assert.equal(requests[0].url, bases[1] + '/api/theme_options')
  assert.equal(requests[0].body.theme_options.accent_color, 'rose')
})

for (const action of ['切站', '卸载']) {
  for (const status of [200, 401]) {
    test(`保存途中${action}后丢弃旧 ${status}，不写主题、不撤销授权、不提示`, async t => {
      const pending = deferredResponse()
      const config = twoSites()
      const { mount, setProps, unmount } = frontendFixture(t, config, () => pending.promise)
      storage.set(siteATokenKey, 'active')
      await mount('App')
      const drawer = await mount(drawerPath)
      await drawer.showDrawer()
      drawer.draft.accent_color = 'amber'
      const save = drawer.save()
      if (action === '切站') {
        await setProps(drawer, { apiIndex: 1 })
        await setProps(drawer, { apiIndex: 0 })
        await drawer.showDrawer()
      } else {
        unmount(drawer)
      }
      const publish = t.mock.fn()
      window.addEventListener('theme-options-changed', publish)
      window.addEventListener('cfsm-auth-changed', publish)
      pending.resolve(Response.json({ success: true }, { status }))
      await save
      assert.equal(publish.mock.callCount(), 0)
      assert.deepEqual(config, twoSites())
      assert.equal(storage.get(siteATokenKey), 'active')
      assert.equal(drawer.saved, false)
      assert.equal(drawer.loginRequired, false)
      assert.equal(drawer.open, action === '切站')
    })
  }
}

test('登录凭据校验失败与重新登录前的旧 401 都不会撤销当前会话', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount } = frontendFixture(t, config, (url, count, { body }) => {
    if (url.endsWith('/api/theme_options')) return pending.promise
    if (body.password === 'correct') return Response.json({ success: true, token: 'fresh' })
    return new Response(null, { status: 401 })
  })
  const { login, logout } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const { http, getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  storage.set(siteATokenKey, 'active')
  await mount('App')
  const drawer = await mount(drawerPath)
  await drawer.showDrawer()
  const notify = t.mock.fn()
  window.addEventListener('cfsm-auth-changed', notify)
  const version = getAuthVersion()
  assert.equal((await login('admin', 'wrong')).status, 401)
  assert.equal((await http.post('/admin/api', { action: 'passkey_login_verify' })).status, 401)
  assert.equal((await http.post('/other', {}, { isAuthAttempt: true })).status, 401)
  assert.equal(storage.get(siteATokenKey), 'active')
  assert.equal(getAuthVersion(), version)
  assert.equal(drawer.open, true)
  const saving = drawer.save()
  await login('admin', 'correct')
  assert.ok(getAuthVersion() > version)
  const nonce = storage.get('cfsm_auth_sync')
  assert.ok(nonce)
  pending.resolve(new Response(null, { status: 401 }))
  await saving
  assert.equal(storage.get(siteATokenKey), 'fresh')
  assert.equal(drawer.admin, true)
  assert.equal(drawer.loginRequired, false)
  assert.deepEqual(config, twoSites())
  assert.equal(notify.mock.callCount(), 0)
  assert.equal(window.location.assign.mock.callCount(), 0)
  storage.delete(siteATokenKey)
  logout()
  assert.notEqual(storage.get('cfsm_auth_sync'), nonce)
})

test('同标签其他请求的 401 仅撤销目标站，抽屉卸载时根组件仍同步，卸载后移除监听', async t => {
  const config = twoSites()
  const { mount, unmount } = frontendFixture(t, config, () => new Response(null, { status: 401 }))
  const { http, getAuthVersion, notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const root = await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  storage.set(siteATokenKey, 'site-a')
  storage.set(siteBTokenKey, 'expired')
  const before = getAuthVersion(bases[1])
  const events = []
  window.addEventListener('cfsm-auth-changed', e => events.push(e.detail))
  await http.getByIndex('/api/history/all', 1, { autoRedirect: false })
  assert.equal(getAuthVersion(bases[1]), before + 1)
  assert.deepEqual(events, [{ baseUrl: bases[1], authorized: false, authVersion: getAuthVersion(bases[1]) }])
  assert.equal(storage.has(siteBTokenKey), false)
  assert.equal(storage.get(siteATokenKey), 'site-a')
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, false)
  assert.equal(config.site_configs[0].authorization, true)
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(config.authorization, true)
  unmount(drawer)
  await http.getByIndex('/admin/api', 0, { autoRedirect: false })
  assert.equal(storage.has('jwt_token'), false)
  assert.equal(storage.has(siteATokenKey), false)
  assert.equal(config.authorization, false)
  window.dispatchEvent(new CustomEvent('cfsm-auth-changed', { detail: { apiIndex: 1, authorized: true, authVersion: getAuthVersion(bases[1]) } }))
  assert.equal(config.authorization, true)
  assert.equal(config.site_configs[1].authorization, true)
  assert.equal(drawer.admin, false)
  unmount(root)
  notifyAuthChanged(bases[1], false)
  assert.equal(config.authorization, true)
})

test('403 刷新只依据目标站的 Turnstile 开关，正确识别字符串 false', async t => {
  const config = twoSites()
  config.turnstile_enabled = true
  config.site_configs[1].turnstile_enabled = 'false'
  const { mount, reload } = frontendFixture(t, config, () => new Response(null, { status: 403 }))
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  await drawer.save()
  assert.equal(reload.mock.callCount(), 0)
  assert.ok(drawer.error.startsWith(drawer.trans.saveFailed))
  config.turnstile_enabled = false
  config.site_configs[1].turnstile_enabled = 'true'
  await drawer.save()
  assert.equal(reload.mock.callCount(), 1)
})

test('跨标签页只复核目标站，乱序响应、切站和卸载不会回写，Cookie 退出也会回滚', async t => {
  const config = twoSites()
  const pending = []
  const { mount, setProps, unmount, requests } = frontendFixture(t, config, () => {
    const response = deferredResponse()
    pending.push(response)
    return response.promise
  })
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  storage.set('turnstile_token', 'unused')
  storage.set('turnstile_verified', 'unused')
  storageEvent('other')
  storageEvent(siteATokenKey, 'site-a')
  syncEvent(0)
  assert.equal(requests.length, 0)
  storageEvent(siteBTokenKey, 'untrusted')
  syncEvent(1)
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.equal(request.url, bases[1] + '/api/config')
    assert.equal(request.credentials, 'include')
    assert.deepEqual(request.headers, { 'Content-Type': 'application/json' })
    assert.ok(request.signal instanceof AbortSignal)
  }
  pending[1].resolve(Response.json({ authorization: false, theme_options: { accent_color: 'amber' }, turnstile_enabled: 'false' }))
  await nextTurn()
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, false)
  pending[0].resolve(Response.json({ authorization: true, theme_options: { accent_color: 'blue' } }))
  await nextTurn()
  assert.equal(drawer.admin, false)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
  assert.equal(config.site_configs[1].turnstile_enabled, false)
  assert.equal(config.authorization, true)

  storageEvent(null)
  syncEvent(1)
  pending[3].resolve(Response.json({ authorization: true, turnstile_enabled: 'true', theme_options: { accent_color: 'rose' } }))
  await nextTurn()
  assert.equal(drawer.admin, true)
  assert.equal(config.site_configs[1].turnstile_enabled, true)
  pending[2].resolve(new Response(null, { status: 401 }))
  await nextTurn()
  assert.equal(drawer.admin, true)
  // 非撤权通知只触发复核，切站后不能应用旧站的复核结果。
  syncEvent(1)
  await setProps(drawer, { apiIndex: 0 })
  pending[4].resolve(Response.json({ authorization: false }))
  await nextTurn()
  assert.equal(config.site_configs[1].authorization, true)
  storageEvent(siteATokenKey, 'site-b-token')
  assert.equal(requests.at(-1).url, bases[0] + '/api/config')
  pending[5].resolve(Response.json({ authorization: false }))
  await nextTurn()
  assert.equal(config.site_configs[0].authorization, false)
  assert.equal(drawer.admin, false)
  syncEvent(0)
  unmount(drawer)
  pending[6].resolve(Response.json({ authorization: true }))
  await nextTurn()
  syncEvent(0)
  assert.equal(config.site_configs[0].authorization, false)
  assert.equal(requests.length, 7)
})

test('普通列表、渐进加载和单机详情在合并前按来源同步布尔授权，无额外请求，旧版本不回写', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  let auth = [false, true]
  const { mount, requests } = frontendFixture(t, config, (url, count) => count === 6
    ? pending.promise
    : Response.json({ servers: [], sysConfig: { authorization: auth[bases.indexOf(new URL(url).origin)] } }))
  const { fetchServersAll, fetchServersAllWithProgress, fetchServerDetail, logout } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  await mount('App')
  const drawer = await mount(drawerPath)
  const events = []
  window.addEventListener('cfsm-auth-changed', e => events.push(e.detail))
  await fetchServersAll()
  assert.deepEqual(events, bases.map((baseUrl, i) => ({ baseUrl, authorized: auth[i], authVersion: getAuthVersion(baseUrl) })))
  assert.equal(drawer.admin, false)
  auth = [true, false]
  const counts = []
  await fetchServersAllWithProgress(() => counts.push(events.length))
  assert.deepEqual(counts, [3, 4])
  assert.equal(drawer.admin, true)
  assert.deepEqual(config.site_configs.map(site => site.authorization), auth)
  auth = [false, false]
  await fetchServerDetail('node', 0)
  assert.equal(config.authorization, false)
  const old = fetchServerDetail('node', 1)
  logout(bases[1])
  pending.resolve(Response.json({ sysConfig: { authorization: true } }))
  await old
  auth = ['true', null]
  await fetchServersAll()
  assert.equal(config.authorization, false)
  assert.equal(events.length, 5)
  assert.deepEqual(requests.map(r => r.url), [
    ...bases.map(base => base + '/api/servers'), ...bases.map(base => base + '/api/servers'),
    ...bases.map(base => base + '/api/server?id=node'), ...bases.map(base => base + '/api/servers')
  ])
})

test('跨标签页退出后普通和渐进列表都丢弃 B 的私有快照，首页只展示和订阅 A', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount, sockets, requests } = frontendFixture(t, config, async url => {
    const hidden = url.startsWith(bases[1])
    if (hidden) await pending.promise
    const id = hidden ? 'hidden-b' : 'visible-a'
    return Response.json({
      servers: [{ id, name: id }], latestReportUpdates: [{ serverId: id, samples: [{ cpu: 80 }] }],
      stats: { total: 1, online: 1 }, regionStats: { [id]: 1 },
      sysConfig: { authorization: true, show_price: hidden }
    })
  })
  const { fetchServersAll, fetchServersAllWithProgress } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const page = await mount('views/Dashboard')
  const partials = []
  const plain = fetchServersAll()
  const progressive = fetchServersAllWithProgress(data => partials.push(data.servers.map(s => s.id)))
  assert.equal(requests.filter(r => r.url === bases[1] + '/api/servers').length, 3)
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  pending.resolve()
  for (const result of await Promise.all([plain, progressive])) {
    assert.deepEqual(result.servers.map(s => s.id), ['visible-a'])
    assert.deepEqual(result.latestReportUpdates.map(u => u.serverId), ['visible-a'])
    assert.equal(result.stats.total, 1)
    assert.equal(result.stats.online, 1)
    assert.deepEqual(result.regionStats, { 'visible-a': 1 })
    assert.equal(result.sysConfig.show_price, false)
  }
  await nextTurn()
  assert.ok(partials.length > 0 && partials.every(ids => !ids.includes('hidden-b')))
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
  assert.deepEqual(page.servers.map(s => s.id), ['visible-a'])
  assert.doesNotMatch(await renderComponent('views/Dashboard', {}, page), /hidden-b/)
  assert.deepEqual(sockets.map(s => new URL(s.url).host), ['a.example'])
})

test('首页恢复可见时 B 先返回私有节点，等待 A 期间退出 B，最终只渲染和订阅 A', async t => {
  const config = twoSites()
  const pendingA = deferredResponse()
  let refreshing = false
  const { mount, visibility, sockets, requests } = frontendFixture(t, config, url => {
    if (!refreshing) return Response.json({ servers: [{ id: 'old' }], sysConfig: { show_price: false } })
    if (url.startsWith(bases[0])) return pendingA.promise
    return Response.json({
      servers: [{ id: 'hidden-b', name: 'hidden-b' }],
      latestReportUpdates: [{ serverId: 'hidden-b', samples: [{ ts: Date.now(), data: { cpu: 80 } }] }],
      sysConfig: { authorization: true, show_price: false }
    })
  })
  await mount('App')
  const page = await mount('views/Dashboard')
  assert.equal(sockets.length, 2)
  visibility(true)
  assert.ok(sockets.every(socket => socket.closed))
  const notifications = []
  window.addEventListener('cfsm-auth-changed', event => notifications.push(event.detail.baseUrl))
  refreshing = true
  visibility(false)
  await nextTurn()
  assert.deepEqual(notifications, [bases[1]])
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  pendingA.resolve(Response.json({
    servers: [{ id: 'visible-a', name: 'visible-a' }], sysConfig: { authorization: true, show_price: false }
  }))
  await nextTurn()
  assert.deepEqual(notifications, [bases[1], bases[0]])
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
  assert.equal(requests.length, 4)
  assert.deepEqual(page.servers.map(s => s.id), ['visible-a'])
  assert.equal(page.playbackBuffers.has('1:hidden-b'), false)
  const html = await renderComponent('views/Dashboard', {}, page)
  assert.match(html, /visible-a/)
  assert.doesNotMatch(html, /hidden-b/)
  assert.deepEqual(sockets.slice(2).map(socket => new URL(socket.url).host), ['a.example'])
  sockets[2].dispatchEvent(new Event('open'))
  assert.deepEqual(sockets[2].subscription.ids, ['visible-a'])
})

test('渐进列表每次回调及最终返回都重新核对授权，已发出的快照保持独立', async t => {
  const a = deferredResponse()
  const { mount } = frontendFixture(t, twoSites(), async url => {
    const id = url.startsWith(bases[0]) ? 'a' : 'b'
    if (id === 'a') await a.promise
    return Response.json({
      servers: [{ id }], latestReportUpdates: [{ serverId: id, samples: [] }],
      stats: { total: 1 }, regionStats: { [id]: 1 }, sysConfig: { authorization: true, show_tf: false }
    })
  })
  const { fetchServersAllWithProgress } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const snapshots = []
  const result = await fetchServersAllWithProgress(snapshot => {
    snapshots.push(snapshot)
    const baseUrl = snapshots.length === 1 ? bases[1] : bases[0]
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl, action: 'logout' }))
    a.resolve()
  })
  assert.deepEqual(snapshots.map(s => s.servers.map(node => node.id)), [['b'], ['a']])
  assert.deepEqual(snapshots.map(s => s.stats.total), [1, 1])
  assert.deepEqual(snapshots[1].regionStats, { a: 1 })
  assert.deepEqual(snapshots[1].latestReportUpdates.map(u => u.serverId), ['a'])
  assert.deepEqual(result.servers, [])
  assert.deepEqual(result.latestReportUpdates, [])
  assert.equal(result.stats.total, 0)
  assert.deepEqual(result.regionStats, {})
  assert.equal(result.sysConfig.show_tf, true)
})

test('首页首屏已经展示 B 时，退出后的空进度快照立即清空 B，无需等待末站', async t => {
  const a = deferredResponse()
  const c = deferredResponse()
  const config = twoSites()
  config.site_configs.push(null)
  const { mount } = frontendFixture(t, config, url => {
    if (url.startsWith(bases[0])) return a.promise
    if (url.startsWith(bases[1])) return Response.json({
      servers: [{ id: 'hidden-b' }], sysConfig: { authorization: true, show_price: false }
    })
    return c.promise
  })
  const { initConfig } = await vite.ssrLoadModule('/src/frontend/utils/config.js')
  const configure = async sites => {
    document.querySelector = selector => selector === 'meta[name="apiBase"]' ? { content: sites.join(',') } : null
    await initConfig()
  }
  await configure([...bases, 'https://c.example'])
  try {
    await mount('App')
    const page = await mount('views/Dashboard')
    assert.deepEqual(page.servers.map(s => s.id), ['hidden-b'])
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    a.resolve(Response.json({ servers: [], sysConfig: { show_price: false } }))
    await nextTurn()
    assert.deepEqual(page.servers, [])
  } finally {
    c.resolve(Response.json({ servers: [], sysConfig: { show_price: false } }))
    await nextTurn()
    await configure(bases)
  }
})

test('跨标签页退出后迟到的授权详情不显示隐藏节点、不查历史也不打开 WebSocket', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount, sockets, requests, route } = frontendFixture(t, config, url =>
    url.includes('/api/server?') ? pending.promise : Response.json([]))
  await mount('App')
  const page = await mount('views/ServerDetail')
  assert.equal(requests[0].url, bases[1] + '/api/server?id=node')
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  assert.equal(page.loading, false)
  assert.equal(page.loadFailed, true)
  assert.deepEqual(page.server, {})
  assert.equal(requests.length, 1)
  pending.resolve(Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } }))
  await nextTurn()
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
  assert.equal(page.loadFailed, true)
  assert.deepEqual(page.server, {})
  assert.doesNotMatch(await renderComponent('views/ServerDetail', {}, page, { route, appConfig: config }), /hidden-b/)
  assert.equal(requests.length, 1)
  assert.equal(sockets.length, 0)
})

test('首次详情悬挂时隐藏并退出，恢复可见立即重新加载公开节点，旧请求不能干扰新连接', async t => {
  const pending = deferredResponse()
  const config = twoSites()
  const history = [{ timestamp: Date.now(), cpu: 12 }]
  const { mount, visibility, requests, sockets } = frontendFixture(t, config, (url, count) => {
    if (count === 1) return pending.promise
    if (url.includes('/history/')) return Response.json(history)
    return Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } })
  })
  await mount('App')
  const page = await mount('views/ServerDetail')
  assert.equal(page.initInProgress, true)
  visibility(true)
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  assert.equal(requests.length, 1)
  assert.deepEqual(page.server, {})
  assert.equal(page.initInProgress, false)
  assert.equal(page.loadFailed, true)
  visibility(false)
  await nextTurn()
  assert.deepEqual(requests.slice(1).map(r => r.url), [
    bases[1] + '/api/server?id=node', bases[1] + '/api/history/all?id=node&hours=0.167'
  ])
  assert.equal(page.server.name, 'public-b')
  assert.equal(page.loadFailed, false)
  assert.equal(sockets.length, 1)
  pending.resolve(Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } }))
  await nextTurn()
  assert.equal(page.server.name, 'public-b')
  assert.equal(config.site_configs[1].authorization, false)
  assert.deepEqual(page.historyRows, history)
  assert.equal(page.chartsReady, true)
  assert.equal(requests.length, 3)
  assert.equal(sockets.length, 1)
  assert.ok(!sockets[0].closed)
})

for (const [scenario, logout, initial, authorized] of [
  ['首次详情未返回时退出', true, true, false],
  ['公开节点加载 48 小时历史后退出', true, false, false],
  ['公开节点令牌变更', false, false, false],
  ['已授权节点令牌变更', false, false, true]
]) {
  test(`${scenario}，抽屉先发起的配置复核不能取消恢复可见后的新详情`, async t => {
    const old = deferredResponse()
    const verify = deferredResponse()
    const fresh = deferredResponse()
    const realtime = [{ timestamp: Date.now(), cpu: 15 }]
    let refreshing = false
    const { mount, visibility, requests, sockets } = frontendFixture(t, twoSites(), url => {
      if (url.endsWith('/api/config')) return refreshing ? verify.promise : Response.json({ authorization: true })
      if (url.includes('/api/server?')) {
        if (refreshing) return fresh.promise
        if (initial) return old.promise
        return Response.json({ id: 'node', name: 'before', sysConfig: { authorization: authorized } })
      }
      return Response.json(url.endsWith('hours=48') ? [{ timestamp: Date.now(), cpu: 88 }] : realtime)
    })
    const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const drawer = await mount(drawerPath, { apiIndex: 1 })
    const page = await mount('views/ServerDetail')
    if (!initial) {
      if (!authorized) {
        syncEvent(1)
        await nextTurn()
      }
      assert.equal(drawer.admin, true)
      page.setTimeRange(48)
      await nextTurn()
      assert.equal(page.displayedHours, 48)
    }
    visibility(true)
    refreshing = true
    const start = requests.length
    const changes = []
    window.addEventListener('cfsm-auth-changed', event => changes.push(event.detail))
    if (logout) storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    else storageEvent(siteBTokenKey, 'changed')
    visibility(false)
    const urls = [bases[1] + '/api/config', bases[1] + '/api/server?id=node']
    assert.deepEqual(requests.slice(start).map(r => r.url), urls)
    verify.resolve(Response.json({ authorization: false }))
    await nextTurn()
    const denied = { baseUrl: bases[1], authorized: false, authVersion: getAuthVersion(bases[1]) }
    assert.deepEqual(changes, logout ? [] : [denied])
    assert.equal(drawer.admin, false)
    assert.deepEqual(page.historyRows, [])
    if (authorized) assert.equal(page.server, null)
    assert.ok(sockets.every(socket => socket.closed))
    fresh.resolve(Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } }))
    await nextTurn()
    if (initial) {
      old.resolve(Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } }))
      await nextTurn()
    }
    assert.equal(page.loadFailed, false)
    assert.equal(page.initialLoaded, true)
    assert.equal(page.needsVisibilitySync, false)
    assert.equal(page.server.name, 'public-b')
    assert.equal(page.chartsReady, true)
    assert.deepEqual(page.historyRows, realtime)
    assert.deepEqual(requests.slice(start).map(r => r.url), [...urls, bases[1] + '/api/history/all?id=node&hours=0.167'])
    assert.deepEqual(changes, logout ? [denied] : [denied, denied])
    assert.equal(sockets.length, initial ? 1 : 2)
    assert.equal(sockets.filter(socket => !socket.closed).length, 1)
  })
}

test('抽屉晚于详情请求发起的配置复核确认访客，仍会中断旧详情刷新', async t => {
  const pending = deferredResponse()
  const { mount, visibility, sockets, requests } = frontendFixture(t, twoSites(), (url, count) => {
    if (count === 1) return Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } })
    if (url.endsWith('/api/config')) return Response.json({ authorization: false })
    return url.includes('/history/') ? Response.json([]) : pending.promise
  })
  await mount('App')
  await mount(drawerPath, { apiIndex: 1 })
  const page = await mount('views/ServerDetail')
  visibility(true)
  visibility(false)
  assert.equal(page.resyncing, true)
  syncEvent(1)
  await nextTurn()
  assert.deepEqual(requests.slice(2).map(r => r.url), [bases[1] + '/api/server?id=node', bases[1] + '/api/config'])
  assert.equal(page.resyncing, false)
  pending.resolve(Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } }))
  await nextTurn()
  assert.equal(page.server.name, 'public-b')
  assert.equal(sockets.length, 1)
  assert.ok(sockets[0].closed)
})

for (const logout of [true, false]) {
  test(`公开节点首次实时历史加载中${logout ? '跨标签页退出' : '抽屉复核确认访客'}，详情仍正常显示并连接`, async t => {
    const pending = deferredResponse()
    const config = twoSites()
    const { mount, requests, route, sockets } = frontendFixture(t, config, url => {
      if (url.includes('/api/server?')) return Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } })
      if (url.endsWith('/api/config')) return Response.json({ authorization: false })
      return pending.promise
    })
    await mount('App')
    await mount(drawerPath, { apiIndex: 1 })
    const page = await mount('views/ServerDetail')
    assert.equal(requests.at(-1).url, bases[1] + '/api/history/all?id=node&hours=0.167')
    assert.equal(page.historyPending, true)
    assert.equal(page.initialLoaded, false)
    assert.equal(page.chartsReady, true)
    if (logout) storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    else syncEvent(1)
    await nextTurn()
    assert.equal(requests.at(-1).url, bases[1] + '/api/config')
    assert.equal(page.loadFailed, false)
    assert.equal(page.historyPending, true)
    const rows = [{ timestamp: Date.now(), cpu: 37 }]
    pending.resolve(Response.json(rows))
    await nextTurn()
    assert.equal(page.loadFailed, false)
    assert.equal(page.initialLoaded, true)
    assert.deepEqual(page.historyRows, rows)
    const html = await renderComponent('views/ServerDetail', {}, page, { route, appConfig: config })
    assert.match(html, /public-b/)
    assert.match(html, /class="detail-ranges"/)
    assert.doesNotMatch(html, /class="detail-state" role="alert"/)
    assert.equal(requests.length, 3)
    assert.equal(sockets.length, 1)
    assert.ok(!sockets[0].closed)
    sockets[0].dispatchEvent(new Event('open'))
    assert.equal(sockets[0].subscription.scope, 'node')
  })
}

test('访客详情登录后刷新期间同版本撤权，迟到的授权响应不能恢复抽屉权限或重连', async t => {
  const pending = deferredResponse()
  const config = twoSites()
  const { mount, visibility, sockets, requests } = frontendFixture(t, config, (url, count) => {
    if (count === 1) return Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } })
    if (url.endsWith('/api/config')) return Response.json({ authorization: true })
    if (url.includes('/history/')) return Response.json([{ timestamp: Date.now(), cpu: 88 }])
    return pending.promise
  })
  const { getAuthVersion, notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  const page = await mount('views/ServerDetail')
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
  await nextTurn()
  assert.equal(drawer.admin, true)
  page.setTimeRange(48)
  await nextTurn()
  assert.equal(page.displayedHours, 48)
  visibility(true)
  visibility(false)
  assert.equal(requests.at(-1).url, bases[1] + '/api/server?id=node')
  assert.equal(page.resyncing, true)
  const version = getAuthVersion(bases[1])
  const events = []
  window.addEventListener('cfsm-auth-changed', e => events.push(e.detail.authorized))
  notifyAuthChanged(bases[1], false)
  assert.deepEqual(page.historyRows, [])
  assert.equal(drawer.admin, false)
  pending.resolve(Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } }))
  await nextTurn()
  assert.equal(getAuthVersion(bases[1]), version)
  assert.deepEqual(events, [false])
  assert.equal(page.server.name, 'public-b')
  assert.equal(page.isAuthorized(), false)
  assert.equal(drawer.admin, false)
  assert.equal(page.resyncing, false)
  assert.equal(requests.length, 5)
  assert.equal(sockets.length, 1)
  assert.ok(sockets[0].closed)
})

for (const phase of ['恢复可见刷新状态', '首次加载历史']) {
  test(`详情页${phase}期间跨标签页退出，清除旧私有节点和历史，不回放也不重连`, async t => {
    const pending = deferredResponse()
    const config = twoSites()
    const detail = {
      id: 'node', name: 'hidden-b', region: 'US', sysConfig: { authorization: true },
      latestReportUpdates: [{ serverId: 'node', samples: [
        { ts: Date.now(), data: { cpu: 10 } }, { ts: Date.now() + 30000, data: { cpu: 20 } }
      ] }]
    }
    const history = [{ timestamp: Date.now(), cpu: 30, ping_ct: 42 }]
    const duringHistory = phase === '首次加载历史'
    const { mount, requests, sockets, route, visibility } = frontendFixture(t, config, (url, count) => {
      if (count === 1) return Response.json(detail)
      if (!duringHistory && url.includes('/api/history/all')) return Response.json(history)
      return pending.promise
    })
    await mount('App')
    const page = await mount('views/ServerDetail')
    assert.equal(page.server.name, 'hidden-b')
    assert.equal(page.config.authorization, true)
    if (duringHistory) {
      assert.equal(page.historyPending, true)
      assert.match(requests.at(-1).url, /\/api\/history\/all\?/)
    } else {
      assert.equal(sockets.length, 1)
      assert.deepEqual(page.historyRows, history)
      visibility(true)
      assert.equal(sockets[0].closed, true)
      visibility(false)
      assert.equal(requests.at(-1).url, bases[1] + '/api/server?id=node')
    }
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    // 请求仍悬挂时，页面和内存中的私有数据就必须已经清空。
    assert.equal(page.server, null)
    assert.equal(page.summaryServer, null)
    assert.equal(page.config, null)
    assert.deepEqual(page.historyRows, [])
    assert.equal(page.loadFailed, true)
    assert.equal(page.chartsReady, false)
    assert.equal(page.historyPending, false)
    assert.ok(sockets.every(socket => socket.closed))
    const pendingHtml = await renderComponent('views/ServerDetail', {}, page, { route, appConfig: config })
    assert.match(pendingHtml, /role="alert"/)
    assert.doesNotMatch(pendingHtml, /hidden-b/)
    assert.equal(requests.length, duringHistory ? 2 : 3)
    pending.resolve(Response.json(duringHistory ? history : detail))
    await nextTurn()
    assert.equal(page.chartsReady, false)
    assert.equal(page.initialLoaded, false)
    assert.equal(page.loadFailed, true)
    assert.equal(page.server, null)
    assert.equal(page.summaryServer, null)
    assert.equal(page.config, null)
    assert.deepEqual(page.historyRows, [])
    assert.equal(page.historyLoaded, false)
    assert.equal(page.historyPending, false)
    assert.equal(page.latestReportReplayTimers.size, 0)
    assert.equal(sockets.length, duringHistory ? 0 : 1)
    assert.ok(sockets.every(socket => socket.closed))
    const html = await renderComponent('views/ServerDetail', {}, page, { route, appConfig: config })
    assert.match(html, /role="alert"/)
    assert.doesNotMatch(html, /hidden-b/)
  })
}

test('详情页刷新时退出，迟到的公开响应也不能单独恢复已销毁图表的详情', async t => {
  const pending = deferredResponse()
  const { mount, sockets, visibility } = frontendFixture(t, twoSites(), (url, count) => {
    if (count === 1) return Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } })
    if (url.includes('/history/')) return Response.json([])
    return pending.promise
  })
  await mount('App')
  const page = await mount('views/ServerDetail')
  visibility(true)
  visibility(false)
  storageEvent(siteBTokenKey)
  assert.equal(page.server, null)
  pending.resolve(Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } }))
  await nextTurn()
  assert.equal(page.server, null)
  assert.equal(page.loadFailed, true)
  assert.equal(page.chartsReady, false)
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].closed, true)
})

for (const external of [false, true]) {
  test(`详情刷新中${external ? '收到其他请求撤权' : '再次隐藏后收到公开详情'}，同版本撤权后 503 不能恢复旧节点`, async t => {
    const pending = deferredResponse()
    const { mount, visibility, requests, sockets } = frontendFixture(t, twoSites(), (url, count) => {
      if (count === 1) return Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } })
      if (url.includes('/history/')) return Response.json([{ timestamp: Date.now(), cpu: 50 }])
      return count === 3 ? pending.promise : new Response(null, { status: 503 })
    })
    const { notifyAuthChanged, getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const page = await mount('views/ServerDetail')
    const version = getAuthVersion(bases[1])
    visibility(true)
    visibility(false)
    assert.equal(page.resyncing, true)
    if (external) {
      notifyAuthChanged(bases[1], false)
      assert.equal(page.server, null)
      visibility(true)
      pending.resolve(new Response(null, { status: 503 }))
    } else {
      visibility(true)
      pending.resolve(Response.json({ id: 'node', sysConfig: { authorization: false } }))
    }
    await nextTurn()
    assert.equal(getAuthVersion(bases[1]), version)
    assert.equal(page.server, null)
    assert.deepEqual(page.historyRows, [])
    assert.equal(page.chartsReady, false)
    visibility(false)
    await nextTurn()
    assert.equal(requests.length, 4)
    assert.equal(page.loadFailed, true)
    assert.equal(page.server, null)
    assert.equal(sockets.length, 1)
    assert.ok(sockets[0].closed)
  })
}

for (const view of ['ServerDetail', 'Dashboard']) {
  test(`抽屉跨标签页复核确认访客后，${view} 立即清除本站私有数据和连接`, async t => {
    const config = twoSites()
    const { mount, requests, sockets } = frontendFixture(t, config, url => {
      if (url.endsWith('/api/config')) return Response.json({ authorization: false })
      if (url.includes('/history/')) return Response.json([{ timestamp: Date.now(), cpu: 88 }])
      const id = url.startsWith(bases[1]) ? 'hidden-b' : 'visible-a'
      return Response.json({ id, name: id, servers: [{ id }], sysConfig: { authorization: true, show_price: false } })
    })
    await mount('App')
    const drawer = await mount(drawerPath, { apiIndex: 1 })
    const page = await mount('views/' + view)
    if (view === 'ServerDetail') {
      page.setTimeRange(48)
      await nextTurn()
      assert.equal(page.displayedHours, 48)
    }
    const count = requests.length
    const b = sockets.find(socket => socket.url.includes('b.example'))
    assert.ok(!b.closed)
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
    await nextTurn()
    assert.equal(drawer.admin, false)
    assert.deepEqual(requests.slice(count).map(r => r.url), [bases[1] + '/api/config'])
    assert.equal(b.closed, true)
    if (view === 'ServerDetail') {
      assert.equal(page.server, null)
      assert.deepEqual(page.historyRows, [])
      assert.equal(page.currentHours, 0.167)
      assert.equal(page.chartsReady, false)
    } else {
      assert.deepEqual(page.servers.map(server => server.id), ['visible-a'])
      assert.ok(!sockets.find(socket => socket.url.includes('a.example')).closed)
    }
  })
}

test('详情页隐藏期间退出，恢复可见后新返回的公开节点仍可连接', async t => {
  const config = twoSites()
  let authorized = true
  const { mount, sockets, visibility } = frontendFixture(t, config, url => url.includes('/api/server?')
    ? Response.json({ id: 'node', name: authorized ? 'before' : 'public-b', sysConfig: { authorization: authorized } })
    : Response.json([]))
  await mount('App')
  const page = await mount('views/ServerDetail')
  assert.equal(sockets.length, 1)
  visibility(true)
  authorized = false
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  visibility(false)
  await nextTurn()
  assert.equal(page.loadFailed, false)
  assert.equal(page.server.name, 'public-b')
  assert.equal(page.config.authorization, false)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[0].closed, true)
  sockets[1].dispatchEvent(new Event('open'))
  assert.equal(sockets[1].subscription.scope, 'node')
})

test('撤权后重新初始化同一 GPU 的公开详情，四张图表均重建数据集', async t => {
  let authorized = true
  const gpu_info = [{ id: 'gpu-b', name: 'GPU B', info: 50, mem_used: 256, sm_clock: 900, power: 100 }]
  const { mount, visibility } = frontendFixture(t, twoSites(), url => url.includes('/api/server?')
    ? Response.json({ id: 'node', gpu_info, sysConfig: { authorization: authorized } })
    : Response.json([{ timestamp: Date.now(), gpu_info }]))
  await mount('App')
  const page = await mount('views/ServerDetail')
  assert.ok(page.lastGpuSignature.includes('gpu-b'))
  visibility(true)
  authorized = false
  storageEvent(siteBTokenKey)
  assert.equal(page.server, null)
  // 无画布的测试环境只替代图表实例，仍执行真实的初始化、数据集重建和历史回填。
  const keys = ['gpu', 'gpuMem', 'gpuClock', 'gpuPower']
  for (const def of page.CHART_DEFS.filter(def => keys.includes(def.key))) {
    def.ref = () => {
      page.charts[def.key] = { data: { datasets: [] }, update() {}, destroy() {} }
    }
  }
  visibility(false)
  await nextTurn()
  assert.equal(page.chartsReady, true)
  for (const key of keys) {
    const { datasets } = page.charts[key].data
    assert.deepEqual(datasets.map(d => d.gpuId), ['gpu-b'])
    assert.equal(datasets[0].data.length, 1)
  }
})

for (const phase of ['已加载', '请求未返回', '访客跨标签页登录后加载']) {
  test(`公开节点 48 小时历史${phase}时退出，恢复可见只加载实时历史并重连`, async t => {
    const guest = phase === '访客跨标签页登录后加载'
    const pending = phase === '请求未返回' ? deferredResponse() : null
    const restricted = [{ timestamp: Date.now() - 36 * 3600000, cpu: 88, ping_ct: 42 }]
    const realtime = [{ timestamp: Date.now(), cpu: 17 }]
    let authorized = !guest
    const { mount, requests, sockets, visibility } = frontendFixture(t, twoSites(), url => {
      if (url.includes('/api/server?')) return Response.json({
        id: 'node', name: 'public-b', sysConfig: { authorization: authorized }
      })
      if (url.endsWith('hours=48')) return pending ? pending.promise : Response.json(restricted)
      return Response.json(realtime)
    })
    await mount('App')
    const page = await mount('views/ServerDetail')
    if (guest) {
      storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
      const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
      notifyAuthChanged(bases[1], true)
      assert.equal(page.config.authorization, false)
      page.charts.cpu = { data: { datasets: [{ data: [] }] }, update() {}, destroy() {} }
    }
    page.setTimeRange(48)
    await nextTurn()
    assert.equal(page.currentHours, 48)
    assert.equal(page.historyPending, !!pending)
    if (!pending) assert.deepEqual(page.historyRows, restricted)
    if (guest) assert.equal(page.charts.cpu.data.datasets[0].data.length, 1)
    visibility(true)
    authorized = false
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    assert.equal(requests.length, 3)
    assert.equal(page.currentHours, 0.167)
    assert.equal(page.displayedHours, 0.167)
    assert.equal(page.historyPending, false)
    assert.deepEqual(page.historyRows, [])
    if (guest) {
      assert.equal(page.server.name, 'public-b')
      assert.equal(page.historyLoaded, true)
      assert.equal(page.needsHistoryReload, true)
      assert.deepEqual(page.charts.cpu.data.datasets[0].data, [])
    }
    visibility(false)
    await nextTurn()
    assert.deepEqual(requests.slice(3).map(r => r.url), [
      bases[1] + '/api/server?id=node', bases[1] + '/api/history/all?id=node&hours=0.167'
    ])
    assert.equal(page.server.name, 'public-b')
    assert.equal(page.config.authorization, false)
    assert.equal(page.loadFailed, false)
    assert.equal(page.chartsReady, true)
    assert.deepEqual(page.historyRows, realtime)
    assert.equal(page.needsHistoryReload, false)
    if (pending) {
      pending.resolve(Response.json(restricted))
      await nextTurn()
      assert.deepEqual(page.historyRows, realtime)
      assert.equal(page.displayedHours, 0.167)
      assert.equal(page.currentHours, 0.167)
    }
    assert.equal(sockets.length, 2)
    assert.ok(sockets[0].closed && !sockets[1].closed)
    sockets[1].dispatchEvent(new Event('open'))
    assert.equal(sockets[1].subscription.scope, 'node')
  })
}

test('公开详情刷新确认访客权限时，即使没有退出通知也要降级历史', async t => {
  let authorized = true
  const { mount, requests, sockets, visibility } = frontendFixture(t, twoSites(), url => {
    if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: authorized } })
    return Response.json(url.endsWith('hours=48') ? [{ timestamp: Date.now(), cpu: 88 }] : [])
  })
  await mount('App')
  const page = await mount('views/ServerDetail')
  page.setTimeRange(48)
  await nextTurn()
  assert.equal(page.historyRows.length, 1)
  visibility(true)
  authorized = false
  visibility(false)
  await nextTurn()
  assert.equal(page.config.authorization, false)
  assert.equal(page.currentHours, 0.167)
  assert.deepEqual(page.historyRows, [])
  assert.equal(requests.at(-1).url, bases[1] + '/api/history/all?id=node&hours=0.167')
  assert.equal(sockets.length, 2)
  assert.ok(!sockets[1].closed)
})

for (const reason of ['跨标签页退出', '抽屉复核拒绝']) {
  test(`公开节点可见时${reason}清除 48 小时历史，保留时间范围按钮且可切换至 1 小时`, async t => {
    let authorized = true
    const rows = [{ timestamp: Date.now(), cpu: 15 }]
    const config = twoSites()
    const { mount, requests, route, visibility } = frontendFixture(t, config, url => {
      if (url.endsWith('/api/config')) return Response.json({ authorization: authorized })
      if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: false } })
      return Response.json(url.endsWith('hours=48') ? [{ timestamp: Date.now(), cpu: 81 }] : rows)
    })
    await mount('App')
    if (reason === '抽屉复核拒绝') await mount(drawerPath, { apiIndex: 1 })
    const page = await mount('views/ServerDetail')
    syncEvent(1)
    if (reason === '跨标签页退出') {
      const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
      notifyAuthChanged(bases[1], true)
    }
    await nextTurn()
    page.setTimeRange(48)
    await nextTurn()
    assert.equal(page.displayedHours, 48)
    const count = requests.length
    authorized = false
    if (reason === '跨标签页退出') storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    else storageEvent(siteBTokenKey, 'changed')
    await nextTurn()
    assert.deepEqual(requests.slice(count).map(r => r.url), reason === '跨标签页退出' ? [] : [bases[1] + '/api/config'])
    assert.equal(page.loadFailed, false)
    assert.equal(page.currentHours, 0.167)
    assert.deepEqual(page.historyRows, [])
    assert.equal(page.historyLoaded, true)
    assert.match(await renderComponent('views/ServerDetail', {}, page, { route, appConfig: config }), /class="detail-ranges"/)
    page.setTimeRange(1)
    await nextTurn()
    assert.equal(requests.at(-1).url, bases[1] + '/api/history/all?id=node&hours=1')
    assert.deepEqual(page.historyRows, rows)
    const afterSelection = requests.length
    visibility(true)
    visibility(false)
    await nextTurn()
    assert.equal(page.displayedHours, 1)
    assert.deepEqual(requests.slice(afterSelection).map(r => r.url), [bases[1] + '/api/server?id=node'])
  })
}

test('公开节点切换登录会话后，即使仍有权限也不接收旧会话的 48 小时历史', async t => {
  const pending = deferredResponse()
  const { mount } = frontendFixture(t, twoSites(), url => {
    if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: false } })
    return url.endsWith('hours=48') ? pending.promise : Response.json([])
  })
  await mount('App')
  const page = await mount('views/ServerDetail')
  const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  notifyAuthChanged(bases[1], true)
  page.setTimeRange(48)
  assert.equal(page.historyPending, true)
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
  notifyAuthChanged(bases[1], true)
  assert.equal(page.isAuthorized(), true)
  pending.resolve(Response.json([{ timestamp: Date.now(), cpu: 88 }]))
  await nextTurn()
  assert.equal(page.historyPending, false)
  assert.deepEqual(page.historyRows, [])
  assert.equal(page.displayedHours, 0.167)
  assert.equal(page.historyLoaded, true)
  assert.match(await renderComponent('views/ServerDetail', {}, page, { route: page.route }), /class="detail-ranges"/)
})

for (const guest of [false, true]) {
  test(`${guest ? '访客登录后' : '已授权详情'}当前 48 小时请求返回 401，撤权清理后仍提示登录`, async t => {
    const { mount, requests, route } = frontendFixture(t, twoSites(), url => {
      if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: !guest } })
      return url.endsWith('hours=48') ? new Response(null, { status: 401 }) : Response.json([])
    })
    await mount('App')
    const page = await mount('views/ServerDetail')
    if (guest) {
      const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
      syncEvent(1)
      notifyAuthChanged(bases[1], true)
    }
    page.setTimeRange(48)
    await nextTurn()
    assert.equal(requests.length, 3)
    assert.equal(page.showLoginModal, true)
    assert.equal(page.historyPending, false)
    assert.equal(page.currentHours, 0.167)
    if (guest) {
      assert.equal(page.historyLoaded, true)
      assert.equal(page.server.id, 'node')
      assert.match(await renderComponent('views/ServerDetail', {}, page, { route }), /class="detail-ranges"/)
    } else assert.equal(page.server, null)
  })
}

test('48 小时请求的 401 撤权通知后已开始新查询，旧错误不能弹窗或改回时间范围', async t => {
  const { mount, requests } = frontendFixture(t, twoSites(), url => {
    if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: false } })
    return url.endsWith('hours=48') ? new Response(null, { status: 401 }) : Response.json([])
  })
  const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  await mount('App')
  const page = await mount('views/ServerDetail')
  notifyAuthChanged(bases[1], true)
  window.addEventListener('cfsm-auth-changed', () => page.setTimeRange(1), { once: true })
  page.setTimeRange(48)
  await nextTurn()
  assert.equal(requests.at(-1).url, bases[1] + '/api/history/all?id=node&hours=1')
  assert.equal(page.showLoginModal, false)
  assert.equal(page.currentHours, 1)
  assert.equal(page.displayedHours, 1)
})

for (const status of [401, 403]) {
  test(`访客登录后切换会话，旧 48 小时请求的 ${status} 不弹窗也不刷新验证`, async t => {
    const pending = deferredResponse()
    let attempts = 0
    const retryRows = [{ timestamp: Date.now(), cpu: 42 }]
    const config = twoSites()
    config.site_configs[1].turnstile_enabled = true
    const { mount, reload } = frontendFixture(t, config, url => {
      if (url.includes('/api/server?')) return Response.json({ id: 'node', sysConfig: { authorization: false } })
      if (url.endsWith('hours=48') && ++attempts > 1) return Response.json(retryRows)
      return url.endsWith('hours=48') ? pending.promise : Response.json([])
    })
    const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const page = await mount('views/ServerDetail')
    syncEvent(1)
    notifyAuthChanged(bases[1], true)
    page.setTimeRange(48)
    assert.equal(page.historyPending, true)
    syncEvent(1)
    notifyAuthChanged(bases[1], true)
    pending.resolve(new Response(null, { status }))
    await nextTurn()
    assert.equal(page.isAuthorized(), true)
    assert.equal(page.showLoginModal, false)
    assert.equal(reload.mock.callCount(), 0)
    assert.equal(page.historyVerificationFailed, false)
    assert.equal(page.historyPending, false)
    assert.equal(page.currentHours, 0.167)
    assert.equal(page.displayedHours, 0.167)
    assert.equal(page.isRealtimeHistoryRange(), true)
    page.setTimeRange(48)
    assert.equal(attempts, 2)
    await nextTurn()
    assert.equal(page.displayedHours, 48)
    assert.deepEqual(page.historyRows, retryRows)
  })
}

test('访客详情迟到时保留新登录会话的 48 小时历史，不补发实时查询', async t => {
  const pending = deferredResponse()
  const guest = { id: 'node', name: 'public-b', sysConfig: { authorization: false } }
  const history = [{ timestamp: Date.now() - 36 * 3600000, cpu: 88 }]
  const { mount, requests, sockets, visibility } = frontendFixture(t, twoSites(), (url, count) => {
    if (url.includes('/api/server?')) return count === 1 ? Response.json(guest) : pending.promise
    return Response.json(url.endsWith('hours=48') ? history : [])
  })
  const { notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  await mount('App')
  const page = await mount('views/ServerDetail')
  visibility(true)
  visibility(false)
  syncEvent(1)
  notifyAuthChanged(bases[1], true)
  page.setTimeRange(48)
  await nextTurn()
  assert.deepEqual(page.historyRows, history)
  pending.resolve(Response.json(guest))
  await nextTurn()
  assert.equal(page.isAuthorized(), true)
  assert.equal(page.currentHours, 48)
  assert.equal(page.displayedHours, 48)
  assert.deepEqual(page.historyRows, history)
  assert.equal(requests.length, 4)
  assert.equal(sockets.length, 2)
  assert.ok(!sockets[1].closed)
})

for (const confirmation of ['抽屉复核', '直接通知']) {
  test(`已授权详情重新登录并经${confirmation}确认后，旧访客响应不能清除新会话的历史和连接`, async t => {
    const pending = deferredResponse()
    const history = [{ timestamp: Date.now() - 36 * 3600000, cpu: 80 }]
    const config = twoSites()
    let authorized = true
    const { mount, visibility, requests, sockets } = frontendFixture(t, config, (url, count) => {
      if (count === 1) return Response.json({ id: 'node', name: 'hidden-b', sysConfig: { authorization: true } })
      if (url.endsWith('/api/config')) return Response.json({ authorization: authorized })
      if (url.includes('/history/')) return Response.json(url.endsWith('hours=48') ? history : [])
      return pending.promise
    })
    const { getAuthVersion, getLastAuthSeq, getLastAuthorization, notifyAuthChanged } =
      await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const drawer = confirmation === '抽屉复核' ? await mount(drawerPath, { apiIndex: 1 }) : null
    const page = await mount('views/ServerDetail')
    const version = getAuthVersion(bases[1])
    visibility(true)
    visibility(false)
    assert.equal(page.resyncing, true)
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
    assert.equal(getAuthVersion(bases[1]), version + 1)
    assert.equal(getLastAuthSeq(bases[1]), 0)
    assert.equal(page.hasStaleAuthorizedDetail(), true)
    if (drawer) {
      await nextTurn()
      assert.equal(requests.at(-1).url, bases[1] + '/api/config')
      assert.ok(getLastAuthSeq(bases[1]) > 0)
      assert.equal(getLastAuthorization(bases[1]), true)
      assert.equal(page.hasConfirmedCurrentAuth(), true)
      assert.equal(drawer.admin, true)
    } else {
      notifyAuthChanged(bases[1], true)
      assert.equal(page.detailAuthVersion, version + 1)
    }
    page.setTimeRange(48)
    await nextTurn()
    assert.deepEqual(page.historyRows, history)
    assert.equal(page.hasStaleAuthorizedDetail(), false)
    const count = requests.length
    pending.resolve(Response.json({ id: 'node', name: 'public-b', sysConfig: { authorization: false } }))
    await nextTurn()
    assert.equal(requests.length, count)
    assert.equal(page.server.name, 'hidden-b')
    assert.equal(page.config.authorization, true)
    assert.equal(page.loadFailed, false)
    assert.equal(page.displayedHours, 48)
    assert.deepEqual(page.historyRows, history)
    assert.equal(sockets.length, 2)
    assert.ok(sockets[0].closed && !sockets[1].closed)
    authorized = false
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    assert.equal(getLastAuthSeq(bases[1]), 0)
    assert.equal(getLastAuthorization(bases[1]), false)
    assert.equal(page.hasConfirmedCurrentAuth(), false)
    assert.equal(page.server, null)
    assert.deepEqual(page.historyRows, [])
    assert.equal(page.historyLoaded, false)
    assert.ok(sockets[1].closed)
  })
}

test('跨标签页登录期间返回的访客列表和公开详情仍然可用', async t => {
  const pending = deferredResponse()
  const { mount } = frontendFixture(t, twoSites(), async url => {
    if (url.startsWith(bases[0])) return Response.json({ servers: [] })
    await pending.promise
    const node = { id: 'public-b' }
    return Response.json({ ...(url.includes('/api/server?') ? node : { servers: [node] }), sysConfig: { authorization: false } })
  })
  const { fetchServersAll, fetchServersAllWithProgress, fetchServerDetail } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const plain = fetchServersAll()
  const progressive = fetchServersAllWithProgress(() => {})
  const detail = fetchServerDetail('public-b', 1)
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'login' }))
  pending.resolve()
  assert.equal((await plain).servers[0].id, 'public-b')
  assert.equal((await progressive).servers[0].id, 'public-b')
  assert.equal((await detail).id, 'public-b')
})

test('详情路由拒绝越界或混合索引，切换 id 或站点会生成不同组件键', async t => {
  const config = twoSites()
  const { mount, route, requests } = frontendFixture(t, config)
  route.query.apiIndex = '2'
  const page = await mount('views/ServerDetail')
  assert.equal(page.loadFailed, true)
  assert.equal(requests.length, 0)
  for (const invalid of ['2', '-1', '1x', '0.3', '', null, ['0', '1']]) {
    route.query.apiIndex = invalid
    assert.equal(page.apiIndex, -1)
    assert.equal(page.getInjectedRuntimeConfig(), null)
  }
  const html = await renderComponent('views/ServerDetail', {}, page, { appConfig: config, route })
  assert.doesNotMatch(html, /theme-config-btn/)
  const source = readFileSync(new URL('../src/frontend/App.vue', import.meta.url), 'utf8')
  const renderRoute = compile(source.match(/<component :is="Component"[^]*?\/>/)[0])
  route.name = 'Server'
  const key = () => renderRoute({ route, Component: {} }, []).key
  delete route.query.apiIndex
  assert.equal(page.apiIndex, 0)
  const first = key()
  route.params.id = 'other'
  const next = key()
  assert.notEqual(first, next)
  route.query.apiIndex = '1'
  assert.notEqual(next, key())
  assert.equal(page.apiIndex, 1)
  assert.equal(page.getInjectedRuntimeConfig(), config.site_configs[1])
})

test('访客可在首页和详情从独立语言按钮切换七种语言，选择、Escape 和外部点击均收起菜单', async t => {
  const config = { authorization: false }
  const { mount, requests, unmount, events } = frontendFixture(t, config)
  const { LANGUAGES } = await vite.ssrLoadModule('/src/frontend/utils/i18n.js')
  const picker = compile(navbarSource.match(/<div ref="langPicker"[^]*?<\/div>\s*<\/div>/)[0])
  const listeners = () => [getEventListeners(document, 'click'), getEventListeners(document, 'focusin'), getEventListeners(events, 'keydown')]
  assert.equal(LANGUAGES.length, 7)
  try {
    for (const mode of ['dashboard', 'detail']) {
      const before = listeners()
      const navbar = await mount(navbarPath, { mode })
      assert.deepEqual(listeners().map(group => group.length), before.map(group => group.length + 1))
      const items = LANGUAGES.map(lang => ({ ...lang, focus() { document.activeElement = this } }))
      const trigger = { focus: t.mock.fn(() => { document.activeElement = trigger }) }
      navbar.langTrigger = trigger
      navbar.langPicker = {
        querySelector: () => items.find(item => item.code === navbar.currentLang),
        querySelectorAll: () => items,
        contains: target => items.includes(target) || target === trigger
      }
      const render = () => renderComponent(navbarPath, { mode }, navbar, { appConfig: config })
      const html = await render()
      assert.match(html, /navbar-lang-btn"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/)
      assert.doesNotMatch(html, /theme-config-btn|<select\b|role="menu"/)
      const keydown = (node, key) => {
        const event = Object.assign(new Event('keydown', { cancelable: true }), { key })
        const handlers = [node.props.onKeydown].flat()
        for (const handler of handlers) handler(event)
        assert.equal(event.defaultPrevented, true)
      }
      keydown(picker(navbar, []).children[0], 'ArrowDown')
      await nextTurn()
      const active = items.findIndex(item => item.code === navbar.currentLang)
      assert.equal(document.activeElement, items[active])
      const popup = picker(navbar, []).children[1]
      keydown(popup, 'ArrowDown')
      assert.equal(document.activeElement, items[(active + 1) % items.length])
      keydown(popup, 'ArrowUp')
      assert.equal(document.activeElement, items[active])
      items[0].focus()
      keydown(popup, 'ArrowUp')
      assert.equal(document.activeElement, items.at(-1))
      keydown(popup, 'ArrowDown')
      assert.equal(document.activeElement, items[0])
      const menu = await render()
      assert.match(menu, /aria-expanded="true"/)
      assert.match(menu, /role="menu"/)
      assert.doesNotMatch(menu, /<select\b/)
      assert.equal(menu.match(/role="menuitemradio"/g).length, 7)
      assert.equal(menu.match(/aria-checked="true"/g).length, 1)
      for (const lang of LANGUAGES) assert.ok(menu.includes(lang.nativeLabel))
      const code = mode === 'dashboard' ? 'zh' : 'en'
      const switching = popup.children[0].children.find(item => item.props.lang === code).props.onClick()
      assert.equal(navbar.langSwitching, true)
      await navbar.selectLanguage('es')
      await switching
      assert.equal(navbar.currentLang, code)
      assert.equal(storage.get('language_preference'), code)
      assert.equal(navbar.langMenuOpen, false)
      await nextTurn()
      assert.equal(document.activeElement, trigger)
      assert.equal(trigger.focus.mock.callCount(), 1)
      navbar.toggleLangMenu()
      await nextTurn()
      window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
      await nextTurn()
      assert.equal(navbar.langMenuOpen, false)
      assert.equal(document.activeElement, trigger)
      assert.equal(trigger.focus.mock.callCount(), 2)
      await navbar.openLangMenu()
      const focusStates = []
      trigger.focus.mock.mockImplementation(() => {
        focusStates.push(navbar.langSwitching)
        if (!navbar.langSwitching) document.activeElement = trigger
      })
      const pending = navbar.selectLanguage(code === 'en' ? 'zh' : 'en')
      assert.equal(navbar.langSwitching, true)
      window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
      assert.equal(navbar.langMenuOpen, false)
      await pending
      assert.deepEqual(focusStates, [false])
      assert.equal(document.activeElement, trigger)
      assert.equal(trigger.focus.mock.callCount(), 3)
      navbar.toggleLangMenu()
      document.dispatchEvent(new Event('click'))
      assert.equal(navbar.langMenuOpen, false)
      unmount(navbar)
      assert.deepEqual(listeners(), before)
    }
    assert.equal(requests.length, 0)
  } finally {
    await setLanguage('en')
  }
})

test('跨标签页复核未完成时收到同站 401，旧配置不能重新打开权限', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount } = frontendFixture(t, config, url => url.endsWith('/api/config')
    ? pending.promise : new Response(null, { status: 401 }))
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  syncEvent(1)
  await drawer.save()
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, false)
  pending.resolve(Response.json({ authorization: true, theme_options: { accent_color: 'blue' } }))
  await nextTurn()
  assert.equal(drawer.admin, false)
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'rose')
  assert.equal(config.site_configs[0].authorization, true)
})

test('登录后后台只显示服务器、设置和数据库管理三个标签及面板', async t => {
  const { mount } = frontendFixture(t, {}, () => Response.json({ turnstile_enabled: false, turnstile_login_enabled: false }))
  document.querySelector = () => null
  const path = 'views/admin/index'
  const admin = await mount(path)
  admin.isLoggedIn = true

  try {
    for (const lang of ['en', 'zh']) {
      assert.equal(await setLanguage(lang), true)
      const html = await renderComponent(path, {}, admin, { route: { path: '/admin' } })
      const tabs = html.match(/<div class="tabs">([^]*?)<\/div>/)?.[1]
      assert.ok(tabs)
      const buttons = [...tabs.matchAll(/<button\b([^>]*)>([^]*?)<\/button>/g)]
      assert.deepEqual(buttons.map(m => m[2].trim()), [admin.trans.servers, admin.trans.settings, admin.trans.dbManagement])
      for (const [, attrs] of buttons) assert.match(attrs, /class="[^"]*\btab-btn\b/)
      assert.doesNotMatch(tabs, /themeStore|主题商店|Theme Store|donation|捐赠支持|Support/)
      assert.deepEqual([...html.matchAll(/id="tab-([^"]+)"/g)].map(m => m[1]), ['servers', 'settings', 'database'])
    }
  } finally {
    await setLanguage('en')
  }

  for (const panel of ['ThemeStorePanel.vue', 'DonationPanel.vue']) {
    assert.equal(existsSync(new URL('../src/frontend/views/admin/components/' + panel, import.meta.url)), false, panel)
  }
})

test('后台单台、批量、安装命令均默认 30 秒，显式配置优先', async t => {
  const { mount } = frontendFixture(t, {}, () => Response.json({ turnstile_enabled: false, turnstile_login_enabled: false }))
  document.querySelector = () => null
  const admin = await mount('views/admin/index')
  assert.equal(admin.editForm.report_interval, 30)
  assert.equal(admin.batchEditForm.report_interval, 30)
  assert.equal(admin.reportInterval, 30)
  const copy = await mount('views/admin/components/CopyCommandModal', { trans: {} })
  assert.equal(copy.props.reportInterval, 30)
  for (const report_interval of [60, 120, 180, 30, null, undefined]) {
    const server = { id: 'node', report_interval }
    admin.servers = [server]
    admin.openEditModal(server)
    admin.copyCmd(server.id)
    assert.equal(admin.editForm.report_interval, report_interval ?? 30)
    assert.equal(admin.reportInterval, report_interval ?? 30)
  }
  for (const [report_interval, expected] of [[90, 30], ['90', 30], ['120', 120], [60.5, 30], [0, 30]]) {
    const server = { id: 'node', report_interval }
    admin.servers = [server]
    admin.openEditModal(server)
    admin.copyCmd(server.id)
    assert.equal(admin.editForm.report_interval, expected)
    assert.equal(admin.reportInterval, expected)
  }
})

test('已有的 4 和 11 分钟设置按序补入下拉菜单并选中，切换后移除旧选项', async t => {
  const { mount } = frontendFixture(t, {}, () => Response.json({}))
  const settings = reactive({ tg_notify: '4' })
  const { default: trans } = await vite.ssrLoadModule('/src/frontend/locales/en.js')
  const props = { trans, passwordVisible: {}, settings }
  const path = 'views/admin/components/SettingsPanel'
  const panel = await mount(path, props)
  const presets = [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 15, 20, 30]
  for (const value of ['4', '11', '5', '0', '31', '1.5', 'invalid']) {
    settings.tg_notify = value
    const extra = ['4', '11'].includes(value)
    const expected = extra ? [...presets, Number(value)].sort((a, b) => a - b) : presets
    assert.deepEqual(panel.offlineNotifyOptions.map(item => item.value), expected.map(String))
    if (extra) {
      const html = await renderComponent(path, props, panel)
      assert.match(html, new RegExp('<option value="' + value + '" selected'))
    }
  }
})

test('后台离线通知选项包含 1/2/3 分钟，站点和节点设置一致且保留已有分钟数', async t => {
  const { mount } = frontendFixture(t, {}, () => Response.json({ turnstile_enabled: false, turnstile_login_enabled: false }))
  document.querySelector = () => null
  const admin = await mount('views/admin/index')
  const settings = { tg_notify: '1', tg_bot_token: 'test' }
  const panel = await mount('views/admin/components/SettingsPanel', { trans: {}, passwordVisible: {}, settings })
  assert.deepEqual(panel.offlineNotifyOptions.map(item => item.value),
    ['0', '1', '2', '3', '5', '6', '7', '8', '9', '10', '15', '20', '30'])
  const modal = await mount('views/admin/components/EditServerModal', { trans: {}, editForm: {}, settings })
  assert.equal(modal.hasNodeNotificationOptions, true)
  for (const normalize of [admin.normalizeTgNotifySetting, modal.normalizeTgNotifySetting]) {
    for (let i = 1; i <= 30; i++) {
      assert.equal(normalize(i), String(i))
      assert.equal(normalize(String(i)), String(i))
    }
    for (const value of [true, 'true']) assert.equal(normalize(value), '5')
    for (const value of [0, '0', false, 'false', null, '', -1, 1.2, 31]) assert.equal(normalize(value), '0')
  }
})

test('多站各自订阅、限时，隐藏价格不查汇率，未登录隐藏设置抽屉且导航栏切换即时生效', async t => {
  const { mount, unmount, requests, sockets, visibility } = frontendFixture(t, {
    site_configs: [{ frontend_ws_timeout_minutes: 0 }, { frontend_ws_timeout_minutes: '2' }],
    frontend_ws_timeout_minutes: 5, display_mode: 'table'
  }, url => Response.json({
    servers: [{ id: new URL(url).hostname }], sysConfig: { show_price: false, display_mode: 'table' }
  }))
  const page = await mount('views/Dashboard')
  assert.equal(page.currentView, 'table')
  assert.equal(sockets.length, 2)
  const timer = t.mock.method(globalThis, 'setTimeout')
  for (const socket of sockets) {
    const previous = timer.mock.callCount()
    socket.dispatchEvent(new Event('open'))
    assert.deepEqual(socket.subscription, { type: 'subscribe', scope: 'all', ids: [new URL(socket.url).hostname] })
    assert.equal(timer.mock.callCount() - previous, socket.url.includes('a.example') ? 0 : 1)
  }
  assert.equal(timer.mock.calls[0].arguments[1], 120000)
  timer.mock.restore()
  const drawer = await mount('components/ThemeConfigDrawer')
  assert.equal(drawer.admin, false)
  await drawer.showDrawer()
  assert.equal(drawer.open, false)
  assert.equal(page.sysConfig.show_price, false)
  assert.equal(requests.length, 2)
  // 从首页模板取得真实 props 和事件监听器，再触发导航栏模板中的按钮。
  page.sysConfig.show_price = true
  const binding = compile(dashboardSource.match(/<GlassNavbar\b[^]*?\/>/)[0])
  let props
  const parent = createSSRApp({ render() { props = binding(page, []).props; return null } })
  parent.component('GlassNavbar', {})
  await renderToString(parent)
  const navbar = await mount(navbarPath, props)
  const renderTools = compile(navbarSource.match(/<div v-if="mode === 'dashboard'"[^]*?<\/button>\s*<\/div>\s*<button[^]*?<\/div>/)[0])
  const tools = renderTools({ ...navbar, ...navbar.props }, [])
  const [views, currency] = tools.children
  views.children[0].children[1].props.onClick()
  currency.props.onClick()
  assert.equal(page.currentView, 'compact')
  assert.equal(page.financeCurrency, 'USD')
  assert.equal(storage.get('monitor_preferred_view'), 'compact')
  assert.equal(storage.get('cfsm_finance_currency_v1'), 'USD')
  visibility(true)
  assert.ok(sockets.every(socket => socket.closed))
  assert.deepEqual(requests.map(r => r.url), bases.map(base => base + '/api/servers'))
  unmount(navbar)
  unmount(page)
  const restored = await mount('views/Dashboard')
  assert.equal(restored.currentView, 'compact')
  assert.equal(restored.financeCurrency, 'USD')
})

test('详情抽屉只读写选中站点，站点零同步全局配置', async t => {
  const config = { theme_options: { accent_color: 'blue' }, site_configs: [
    { authorization: true, theme_options: { accent_color: 'blue' } },
    { authorization: true, theme_options: { accent_color: 'rose', plugin: { version: 2 } } }
  ] }
  const { mount, requests } = frontendFixture(t, config, () => Response.json({ success: true }))
  storage.set('jwt_token', 'test')
  for (const apiIndex of [1, 0]) {
    const drawer = await mount('components/ThemeConfigDrawer', { apiIndex })
    await drawer.showDrawer()
    assert.equal(drawer.draft.accent_color, apiIndex ? 'rose' : 'blue')
    drawer.reset()
    drawer.draft.accent_color = 'amber'
    await drawer.save()
    const request = requests.at(-1)
    assert.equal(request.url, bases[apiIndex] + '/api/theme_options')
    assert.equal(request.method, 'POST')
    assert.deepEqual(request.body.theme_options, config.site_configs[apiIndex].theme_options)
    assert.equal(request.body.theme_options.accent_color, 'amber')
    assert.equal(config.theme_options.accent_color, apiIndex ? 'blue' : 'amber')
    assert.deepEqual(config.site_configs[1].theme_options.plugin, { version: 2 })
  }
  assert.equal(requests.length, 2)
})

test('详情首次 503 后恢复可见只重试一次，WS 不写回历史，后续可见只补当前状态', async t => {
  const ts = Date.now() - 60000
  const { mount, requests, sockets, visibility } = frontendFixture(t, { site_configs: [{}, {}] }, (url, count) => {
    if (count === 1) return new Response(null, { status: 503 })
    if (url.includes('/history/')) return Response.json([{ timestamp: ts, ping_ct: 10, loss_ct: null }])
    return Response.json({ id: 'node', last_updated: ts })
  })
  const page = await mount('views/ServerDetail')
  assert.equal(page.loadFailed, true)
  assert.equal(sockets.length, 0)
  visibility(true)
  visibility(false)
  visibility(false)
  await nextTurn()
  assert.equal(page.loadFailed, false)
  assert.equal(page.historyLoaded, true)
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].url, 'wss://b.example/api/ws?subscribe=node')
  assert.equal(page.hasLossData, true)
  assert.equal(page.formatLoss(page.lossLines[0].avgLoss), page.trans.timeout)
  page.handleLiveMessage({ type: 'batchUpdate', updates: [
    { serverId: 'node', samples: [{ ts: Date.now(), data: { ping_ct: 100, loss_ct: 30 } }] }
  ] })
  assert.equal(page.server.ping_ct, 100)
  assert.equal(page.historyRows.length, 1)
  assert.equal(page.pingLines[0].avg, 10)
  assert.equal(page.lossLines[0].avgLoss, null)
  assert.equal(page.lossLines[0].lossTimeoutCount, 1)
  visibility(true)
  assert.equal(sockets[0].closed, true)
  visibility(false)
  await nextTurn()
  assert.equal(sockets.length, 2)
  const status = bases[1] + '/api/server?id=node'
  assert.deepEqual(requests.map(r => r.url), [status, status, bases[1] + '/api/history/all?id=node&hours=0.167', status])
})

test('历史和保存连续 403 共享 Turnstile 刷新保护，冷却期间明确报错', async t => {
  let time = Date.now()
  t.mock.method(Date, 'now', () => time)
  const { mount, reload } = frontendFixture(t, { turnstile_enabled: true, site_configs: [
    {}, { authorization: true, turnstile_enabled: 'true' }
  ] }, url =>
    url.includes('/api/server?') ? Response.json({ id: 'node' }) : new Response(null, { status: 403 }))
  storage.set('turnstile_token', 'expired')
  storage.set('turnstile_verified', 'expired')
  const page = await mount('views/ServerDetail')
  assert.equal(reload.mock.callCount(), 1)
  assert.equal(storage.has('turnstile_token'), false)
  assert.equal(storage.has('turnstile_verified'), false)
  storage.set('jwt_token', 'test')
  const drawer = await mount('components/ThemeConfigDrawer', { apiIndex: 1 })
  await drawer.showDrawer()
  time += 14999
  await drawer.save()
  assert.equal(drawer.error, drawer.trans.verificationFailed + ' ' + drawer.trans.refreshToRetry)
  page.setTimeRange(1)
  await nextTurn()
  assert.equal(page.historyVerificationFailed, true)
  assert.equal(reload.mock.callCount(), 1)
  time += 1
  await drawer.save()
  assert.equal(reload.mock.callCount(), 2)
})

const startupConfig = async (hash, sites = bases) => {
  window.location.hash = hash
  document.querySelector = selector => selector === 'meta[name="apiBase"]' ? { content: sites.join(',') } : null
  const { initApp } = await vite.ssrLoadModule('/src/frontend/main.js')
  return initApp()
}

test('启动配置读取失败时单站、多站和后台入口均拒绝过期 JWT，站点零与聚合对象相互独立', async t => {
  const { mount, requests, unmount } = frontendFixture(t, null, () => new Response(null, { status: 503 }))
  storage.set(siteATokenKey, 'expired')
  for (const [hash, sites] of [['#/', bases.slice(0, 1)], ['#/', bases], ['#/admin', bases], ['#/admin?apiIndex=1', bases]]) {
    const config = await startupConfig(hash, sites)
    const apiIndex = hash.endsWith('=1') ? 1 : 0
    assert.equal(config.authorization, false)
    if (hash === '#/' && sites.length === 2) assert.deepEqual(config.site_configs, [null, null])
    if (hash.includes('admin')) {
      assert.notEqual(config.site_configs[apiIndex], config)
      assert.equal(config.site_configs[apiIndex].authorization, false)
      assert.equal(config.site_configs[apiIndex].config_unavailable, true)
      assert.equal(config.site_configs[1 - apiIndex], null)
      assert.equal(requests.at(-1).url, bases[apiIndex] + '/api/config')
    }
    const drawer = await mount(drawerPath, { apiIndex }, config)
    assert.equal(drawer.admin, false)
    await drawer.showDrawer()
    await drawer.save()
    assert.equal(drawer.open, false)
    assert.equal(drawer.saved, false)
    unmount(drawer)
  }
  assert.equal(requests.length, 5)
  assert.ok(requests.every(request => request.url.endsWith('/api/config')))
})

const adminConfig = (authorized, accent) => ({
  authorization: authorized, theme_options: { accent_color: accent },
  turnstile_enabled: 'false', turnstile_login_enabled: false, last_agent_version: 'v1.0'
})

for (const [entryIndex, authenticated] of [[0, false], [0, true], [1, false], [1, true]]) {
  test(`${entryIndex ? '直接进入' : '从站点零进入'}后台站点 1（${authenticated ? '已有 Cookie' : '密码登录'}）只同步该站配置，不沿用站点零主题`, async t => {
    let loggedIn = authenticated
    const { mount, requests } = frontendFixture(t, null, (url, count, { body }) => {
      if (url.endsWith('/api/config')) return Response.json(url.startsWith(bases[0])
        ? adminConfig(false, 'blue') : adminConfig(loggedIn, loggedIn ? 'rose' : 'amber'))
      if (body.action === 'login') {
        loggedIn = true
        return Response.json({ success: true, token: 'site-b' })
      }
      return Response.json({ success: true, servers: [], settings: {} })
    })
    const config = await startupConfig('#/admin?apiIndex=' + entryIndex)
    const startupAccent = entryIndex === 0 ? 'blue' : authenticated ? 'rose' : 'amber'
    assert.notEqual(config.site_configs[entryIndex], config)
    assert.equal(config.site_configs[entryIndex].theme_options.accent_color, startupAccent)
    assert.equal(config.site_configs[1 - entryIndex], null)
    const site0 = structuredClone(config.site_configs[0])
    await mount('App', {}, config)
    const admin = await mount(adminPath, {}, config)
    assert.equal(admin.selectedApiIndex, 1)
    assert.equal(admin.isLoggedIn, authenticated)
    if (!authenticated) {
      assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
      assert.equal(requests.length, 2)
      admin.loginForm.username = 'admin'
      admin.loginForm.password = 'correct'
      await admin.handleLogin()
      assert.equal(storage.get(siteBTokenKey), 'site-b')
      assert.equal(storage.has('jwt_token'), false)
      assert.equal(storage.has(siteATokenKey), false)
      assert.equal(JSON.parse(storage.get('cfsm_auth_sync')).baseUrl, bases[1])
      assert.ok(storage.get('cfsm_auth_sync'))
    }
    assert.equal(admin.isLoggedIn, true)
    assert.deepEqual(config.site_configs[0], site0)
    if (entryIndex === 0) assert.equal(config.site_configs[0].authorization, false)
    else assert.equal(config.site_configs[0], null)
    assert.equal(config.authorization, true)
    assert.equal(config.site_configs[1].authorization, true)
    assert.equal(config.site_configs[1].turnstile_enabled, false)
    assert.equal(config.site_configs[1].theme_options.accent_color, 'rose')
    assert.equal(config.theme_options.accent_color, startupAccent)
    assert.doesNotThrow(() => JSON.stringify(config))
    assert.equal(requests[0].url, bases[entryIndex] + '/api/config')
    assert.ok(requests.slice(1).every(request => request.url.startsWith(bases[1])))
    assert.equal(requests.filter(request => request.url.endsWith('/api/config')).length, authenticated ? 2 : 3)
    const drawer = await mount(drawerPath, { apiIndex: 1 }, config)
    await drawer.showDrawer()
    assert.equal(drawer.draft.accent_color, 'rose')
    const before = storage.get('cfsm_auth_sync')
    config.site_configs[0] ??= adminConfig(false, 'blue')
    config.site_configs[0].authorization = true
    await admin.logout()
    assert.equal(requests.at(-1).url, bases[1] + '/admin/api')
    assert.equal(requests.at(-1).body.action, 'logout')
    assert.equal(config.site_configs[1].authorization, false)
    assert.equal(config.site_configs[0].authorization, true)
    assert.equal(config.authorization, true)
    assert.equal(drawer.open, false)
    assert.equal(storage.has('jwt_token'), false)
    assert.equal(storage.has(siteATokenKey), false)
    assert.equal(storage.has(siteBTokenKey), false)
    assert.ok(storage.get('cfsm_auth_sync'))
    assert.notEqual(storage.get('cfsm_auth_sync'), before)
    assert.equal(window.location.href, '/')
  })
}

test('后台切站使用当前站点授权，登录页和已登录页都重新读取配置，旧登录与退出不能跨站写入', async t => {
  const config = twoSites()
  const password = deferredResponse()
  const logout = deferredResponse()
  const { mount, route, router, requests } = frontendFixture(t, config, (url, count, { body }) => {
    if (url.endsWith('/api/config')) return Response.json(url.startsWith(bases[0])
      ? adminConfig(true, 'blue') : adminConfig(false, 'amber'))
    if (body.action === 'login') return password.promise
    if (body.action === 'logout') return logout.promise
    return Response.json({ success: true, servers: [], settings: {} })
  })
  await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.checkLoginStatus(), false)
  assert.equal(config.authorization, true)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
  const loggingIn = admin.handleLogin()
  assert.equal(requests.at(-1).url, bases[1] + '/admin/api')
  await admin.handleApiIndexChange(0)
  assert.equal(router.replace.mock.callCount(), 1)
  assert.equal(route.query.apiIndex, '0')
  assert.equal(admin.isLoggedIn, true)
  password.resolve(Response.json({ success: true, token: 'stale-login' }))
  await loggingIn
  assert.equal(storage.has('jwt_token'), false)
  assert.equal(storage.has(siteATokenKey), false)
  assert.equal(storage.has(siteBTokenKey), false)
  assert.equal(config.site_configs[1].authorization, false)
  const loggingOut = admin.logout()
  assert.equal(requests.at(-1).url, bases[0] + '/admin/api')
  route.query.apiIndex = '1'
  await nextTurn()
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.selectedApiIndex, 1)
  assert.equal(requests.at(-1).url, bases[1] + '/api/config')
  storage.set(siteATokenKey, 'new-session')
  logout.resolve(new Response(null, { status: 401 }))
  await loggingOut
  assert.equal(storage.get(siteATokenKey), 'new-session')
  assert.equal(window.location.href, undefined)
  assert.equal(config.site_configs[0].authorization, true)
  assert.equal(config.site_configs[1].authorization, false)
})

test('列表和详情的授权标志都不能填充空配置槽，读取完整配置后才允许保留第三方字段保存', async t => {
  const config = twoSites()
  config.site_configs[1] = null
  const { mount, requests } = frontendFixture(t, config, url => {
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(true, 'rose'), theme_options: { accent_color: 'rose', extension: { profile: 'private' } }
    })
    if (url.endsWith('/api/theme_options')) return Response.json({ success: true })
    return Response.json({ servers: [], sysConfig: { authorization: true } })
  })
  const { fetchServersAll, fetchServersAllWithProgress, fetchServerDetail } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  for (const load of [fetchServersAll, () => fetchServersAllWithProgress(() => {}), () => fetchServerDetail('node', 1)]) {
    await load()
    assert.equal(config.site_configs[1], null)
    assert.equal(drawer.admin, false)
    assert.doesNotMatch(await renderComponent(navbarPath, { apiIndex: 1 }, null, { appConfig: config }), /theme-config-btn/)
    await drawer.showDrawer()
    await drawer.save()
    assert.equal(drawer.open, false)
    assert.equal(drawer.saved, false)
  }
  assert.equal(requests.length, 5)
  assert.ok(requests.every(r => r.method === 'GET'))
  syncEvent(1)
  await nextTurn()
  assert.equal(drawer.admin, true)
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'rose')
  await drawer.save()
  assert.deepEqual(requests.at(-1).body.theme_options.extension, { profile: 'private' })
})

for (const endpoint of ['列表', '渐进列表', '详情']) {
  test(`保存 401 推进目标站版本，迟到的${endpoint}响应不能恢复授权或清除提示`, async t => {
    const config = twoSites()
    const pending = deferredResponse()
    const { mount } = frontendFixture(t, config, url => {
      if (url.endsWith('/api/theme_options')) return new Response(null, { status: 401 })
      if (url.startsWith(bases[0])) return Response.json({ sysConfig: { authorization: true } })
      return pending.promise
    })
    const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    const { fetchServersAll, fetchServersAllWithProgress, fetchServerDetail } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
    await mount('App')
    const drawer = await mount(drawerPath, { apiIndex: 1 })
    const before = bases.map(base => getAuthVersion(base))
    const oldResponse = endpoint === '详情' ? fetchServerDetail('node', 1)
      : endpoint === '列表' ? fetchServersAll() : fetchServersAllWithProgress(() => {})
    const events = []
    window.addEventListener('cfsm-auth-changed', e => {
      if (e.detail.baseUrl === bases[1]) events.push(e.detail)
    })
    await drawer.showDrawer()
    await drawer.save()
    assert.equal(drawer.loginRequired, true)
    assert.equal(getAuthVersion(bases[0]), before[0])
    assert.equal(getAuthVersion(bases[1]), before[1] + 1)
    pending.resolve(Response.json({ sysConfig: { authorization: true } }))
    await oldResponse
    assert.deepEqual(events, [{ baseUrl: bases[1], authorized: false, authVersion: before[1] + 1 }])
    window.dispatchEvent(new CustomEvent('cfsm-auth-changed', {
      detail: { baseUrl: bases[1], authorized: true, authVersion: before[1] }
    }))
    assert.equal(config.site_configs[0].authorization, true)
    assert.equal(config.site_configs[1].authorization, false)
    assert.equal(drawer.admin, false)
    assert.equal(drawer.open, false)
    assert.equal(drawer.loginRequired, true)
    const ctx = {}
    await renderComponent(drawerPath, { apiIndex: 1 }, drawer, ctx)
    assert.equal(ctx.teleports.body.match(/role="alert"/g).length, 1)
  })
}

test('跨标签页复核先发后到，不能把已保存的主题覆盖回旧值', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount, requests } = frontendFixture(t, config, url => url.endsWith('/api/config')
    ? pending.promise : Response.json({ success: true }))
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  syncEvent(1)
  drawer.draft.accent_color = 'amber'
  await drawer.save()
  assert.equal(drawer.saved, true)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
  pending.resolve(Response.json(adminConfig(true, 'rose')))
  await nextTurn()
  assert.deepEqual(requests.map(r => r.url), [bases[1] + '/api/config', bases[1] + '/api/theme_options'])
  assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'amber')
})

test('多站重排后 HTTP、WebSocket 与存储事件仍按地址绑定 JWT，只有同源单站使用旧键', async t => {
  const { requests, sockets } = frontendFixture(t, {}, (url, count, { body }) =>
    Response.json(body?.action === 'login' ? { success: true, token: 'token-a' } : {}))
  const { initConfig } = await vite.ssrLoadModule('/src/frontend/utils/config.js')
  const { http, authStorageChange, getJwtToken } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const { createLiveSocket, login } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const configure = async sites => {
    document.querySelector = selector => selector === 'meta[name="apiBase"]' ? { content: sites.join(',') } : null
    await initConfig()
  }
  const origin = window.location.origin
  storage.set('jwt_token', 'legacy')
  try {
    await configure([bases[0] + '///', bases[1]])
    await login('admin', 'password', '', 0)
    assert.equal(requests[0].headers.Authorization, undefined)
    assert.equal(storage.get(siteATokenKey), 'token-a')
    assert.equal(storage.get('jwt_token'), 'legacy')
    await configure([bases[1], bases[0]])
    await http.getAll('/api/config')
    assert.deepEqual(requests.slice(1).map(r => [r.url, r.headers.Authorization]), [
      [bases[1] + '/api/config', undefined], [bases[0] + '/api/config', 'Bearer token-a']
    ])
    const connections = [0, 1].map(index => createLiveSocket('all', {}, index))
    assert.deepEqual(sockets.map(({ url }) => [new URL(url).host, new URL(url).searchParams.get('token')]),
      [['b.example', null], ['a.example', 'token-a']])
    connections.forEach(socket => socket.close())
    assert.equal(authStorageChange({ key: 'jwt_token' }), undefined)
    assert.deepEqual(authStorageChange({ key: siteATokenKey }), { baseUrl: bases[0], revoked: true })
    await configure([bases[1]])
    assert.equal(getJwtToken(bases[1]), '')
    assert.equal(authStorageChange({ key: 'jwt_token' }), undefined)
    await configure([origin, bases[0]])
    assert.equal(getJwtToken(origin), '')
    await configure([])
    assert.equal(getJwtToken(origin), 'legacy')
    assert.deepEqual(authStorageChange({ key: 'jwt_token' }), { baseUrl: origin, revoked: true })
    await http.get('/api/config')
    assert.equal(requests.at(-1).headers.Authorization, 'Bearer legacy')
  } finally {
    await configure(bases)
  }
})

test('JWT、HTTP、WebSocket 和跨标签页版本仅作用于对应站点，清空存储才同时失效', async t => {
  const config = twoSites()
  const { mount, requests, sockets } = frontendFixture(t, config, (url, count, { body }) =>
    body?.action === 'login' ? Response.json({ success: true, token: 'site-b' }) : Response.json({}))
  const { http, getAuthVersion, getJwtToken } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const { createLiveSocket, login, logout } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  storage.set(siteATokenKey, 'site-a')
  const tokens = () => bases.map(base => getJwtToken(base))
  const versions = () => bases.map(base => getAuthVersion(base))
  const initial = versions()
  assert.deepEqual(tokens(), ['site-a', ''])
  await login('b', 'password', '', 1)
  assert.equal(requests[0].headers.Authorization, undefined)
  assert.deepEqual(tokens(), ['site-a', 'site-b'])
  assert.deepEqual(versions(), [initial[0], initial[1] + 1])
  const sync = JSON.parse(storage.get('cfsm_auth_sync'))
  assert.equal(sync.baseUrl, bases[1])
  assert.equal(sync.action, 'login')
  assert.equal(sync.v, initial[1] + 1)
  assert.ok(sync.t > 0)
  await http.getAll('/api/servers')
  assert.deepEqual(requests.slice(1).map(r => r.headers.Authorization), ['Bearer site-a', 'Bearer site-b'])
  const connections = [0, 1].map(index => createLiveSocket('all', {}, index))
  assert.deepEqual(sockets.map(socket => new URL(socket.url).searchParams.get('token')), ['site-a', 'site-b'])
  connections.forEach(socket => socket.close())
  logout(bases[1])
  assert.deepEqual(tokens(), ['site-a', ''])
  const cookieSocket = createLiveSocket('all', {}, 1)
  assert.equal(new URL(sockets.at(-1).url).searchParams.has('token'), false)
  cookieSocket.close()
  assert.equal(JSON.parse(storage.get('cfsm_auth_sync')).baseUrl, bases[1])
  assert.equal(JSON.parse(storage.get('cfsm_auth_sync')).action, 'logout')
  const [a, b] = versions()
  syncEvent(1)
  assert.deepEqual(versions(), [a, b + 1])
  storageEvent(siteATokenKey)
  assert.deepEqual(versions(), [a + 1, b + 1])
  assert.deepEqual(config.site_configs.map(site => site.authorization), [false, true])
  storageEvent(null)
  assert.deepEqual(versions(), [a + 2, b + 2])
  assert.deepEqual(config.site_configs.map(site => site.authorization), [false, false])
  assert.equal(config.authorization, false)
})

test('站点 A 令牌不能覆盖 B 的拒绝结果，退出 B 的 Cookie 会话也不能清理 A 的令牌', async t => {
  const config = twoSites()
  let authorized = false
  const { mount, requests } = frontendFixture(t, config, url => url.endsWith('/api/config')
    ? Response.json(adminConfig(authorized, 'rose')) : Response.json({ settings: {}, servers: [] }))
  await mount('App')
  storage.set(siteATokenKey, 'site-a')
  const admin = await mount(adminPath)
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.checkLoginStatus(1), false)
  assert.deepEqual(requests.map(r => r.url), [bases[1] + '/api/config'])
  storage.set(siteBTokenKey, 'stale-site-b')
  assert.equal(admin.checkLoginStatus(1), false)
  storage.delete(siteBTokenKey)
  authorized = true
  await admin.initAdmin()
  assert.equal(admin.isLoggedIn, true)
  assert.equal(admin.siteSettingsLoaded, true)
  await admin.logout()
  assert.equal(storage.get(siteATokenKey), 'site-a')
  assert.equal(config.site_configs[0].authorization, true)
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(JSON.parse(storage.get('cfsm_auth_sync')).baseUrl, bases[1])
  assert.ok(requests.every(r => r.url.startsWith(bases[1]) && !r.headers.Authorization && r.credentials === 'include'))
})

test('多站首页空配置槽不会继承首站四分钟的 WebSocket 超时，继续只补连已超时的站点', async t => {
  const { mount, sockets, visibility } = frontendFixture(t, {
    site_configs: [{ frontend_ws_timeout_minutes: 4 }, null], frontend_ws_timeout_minutes: 4
  }, url => Response.json({ servers: [{ id: new URL(url).hostname }], sysConfig: { show_price: false } }))
  const page = await mount('views/Dashboard')
  assert.equal(sockets.length, 2)
  const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
  for (const socket of sockets) {
    const before = timer.mock.callCount()
    socket.dispatchEvent(new Event('open'))
    assert.equal(timer.mock.callCount() - before, new URL(socket.url).hostname === 'a.example' ? 1 : 0)
  }
  assert.deepEqual(timer.mock.calls.map(call => call.arguments[1]), [240000])
  const [a, b] = sockets
  timer.mock.calls[0].arguments[0]()
  assert.equal(page.showLiveTimeoutModal, true)
  assert.equal(a.closed, true)
  assert.ok(!b.closed)
  const update = { serverId: 'b.example', samples: [{ ts: Date.now(), data: { cpu: 42 } }] }
  b.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'batchUpdate', updates: [update] }) }))
  assert.equal(page.playbackBuffers.get('1:b.example').samples[0].data.cpu, 42)
  page.continueLiveConnection()
  assert.equal(page.showLiveTimeoutModal, false)
  assert.equal(sockets.length, 3)
  assert.equal(sockets[2].url, a.url)
  assert.ok(!b.closed)
  sockets[2].dispatchEvent(new Event('open'))
  timer.mock.calls[1].arguments[0]()
  assert.equal(page.showLiveTimeoutModal, true)
  assert.ok(!b.closed)
  page.closeLiveConnection()
  assert.ok(sockets.every(socket => socket.closed))
  visibility(true)
  visibility(false)
  await nextTurn()
  assert.equal(sockets.length, 3)
  timer.mock.restore()
})

const adminSettings = name => ({
  settings: { site_title: name, username: name, password_configured: true, theme_options: { owner: name } },
  api_secret: 'secret-' + name
})

test('后台手动刷新时列表 503 也要执行配置撤权，复用登录验证且不再查询版本或写入', async t => {
  const config = twoSites()
  let revoked = false
  const { mount, requests } = frontendFixture(t, config, url => {
    if (!revoked) return Response.json(url.endsWith('/api/config') ? adminConfig(true, 'rose') : { ...adminSettings('B'), servers: [] })
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(false, 'amber'), version: 'v2', last_workers_version: 'v3', last_agent_version: ''
    })
    return new Response(null, { status: 503 })
  })
  const { getLastAuthSeq, getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const { VERSION, LAST_WORKERS_VERSION, LAST_AGENT_VERSION } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const root = await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.apiSecret, 'secret-B')
  assert.equal(admin.canMutateSite, true)
  const before = getLastAuthSeq(bases[1])
  const changes = []
  window.addEventListener('cfsm-auth-changed', event => changes.push(event.detail))
  revoked = true
  const start = requests.length
  await admin.refreshServers()
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.canMutateSite, false)
  assert.equal(admin.apiSecret, '')
  assert.equal(admin.loginConfigReady, true)
  assert.ok(getLastAuthSeq(bases[1]) > before)
  assert.deepEqual(changes, [{ baseUrl: bases[1], authorized: false, authVersion: getAuthVersion(bases[1]) }])
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
  assert.equal(root.activeOptions.accent_color, 'amber')
  assert.deepEqual([VERSION.value, LAST_WORKERS_VERSION.value, LAST_AGENT_VERSION.value], ['v2', 'v3', ''])
  admin.newServerName = 'blocked'
  await admin.addServer()
  assert.deepEqual(requests.slice(start).map(r => r.body?.action || r.url), ['list', bases[1] + '/api/config'])
})

test('后台手动刷新配置 503 保留有效会话，迟到的旧拒绝也不能覆盖新配置', async t => {
  const pending = deferredResponse()
  const config = twoSites()
  let reads = 0
  const { mount } = frontendFixture(t, config, url => {
    if (url.startsWith('https://api.github.com/')) return Response.json({ tag_name: 'v1' })
    if (!url.endsWith('/api/config')) return Response.json({ ...adminSettings('B'), servers: [] })
    reads++
    if (reads === 2) return new Response(null, { status: 503 })
    if (reads === 3) return pending.promise
    return Response.json({ ...adminConfig(true, reads === 1 ? 'rose' : 'blue'), last_agent_version: 'v' + reads })
  })
  const { getLastAuthSeq } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const root = await mount('App')
  const admin = await mount(adminPath)
  const before = getLastAuthSeq(bases[1])
  await admin.refreshServers()
  assert.equal(admin.isLoggedIn, true)
  assert.equal(admin.canMutateSite, true)
  assert.equal(admin.apiSecret, 'secret-B')
  assert.equal(config.site_configs[1].authorization, true)
  assert.equal(getLastAuthSeq(bases[1]), before)
  const older = admin.refreshServers()
  await admin.refreshServers()
  pending.resolve(Response.json(adminConfig(false, 'amber')))
  await older
  assert.equal(admin.canMutateSite, true)
  assert.equal(admin.latestAgentVersion, 'v4')
  assert.equal(root.activeOptions.accent_color, 'blue')
  assert.ok(getLastAuthSeq(bases[1]) > before)
})

test('手动刷新配置返回 401 时原地撤权并重新读取本站验证，不触发跳转或版本查询', async t => {
  let reads = 0
  const { mount, requests, reload } = frontendFixture(t, twoSites(), url => {
    if (!url.endsWith('/api/config')) return Response.json({ ...adminSettings('B'), servers: [] })
    if (++reads === 2) return new Response(null, { status: 401 })
    return Response.json(adminConfig(reads === 1, 'rose'))
  })
  await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.canMutateSite, true)
  await admin.refreshServers()
  await nextTurn()
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.canMutateSite, false)
  assert.equal(admin.apiSecret, '')
  assert.equal(admin.loginConfigReady, true)
  assert.equal(reads, 3)
  assert.ok(requests.every(r => r.url.startsWith(bases[1])))
  assert.equal(window.location.assign.mock.callCount(), 0)
  assert.equal(reload.mock.callCount(), 0)
})

test('仅 Cookie 会话的 401 广播退出，另一标签页按站点撤销后台权限并清空密钥', async t => {
  const config = twoSites()
  const { mount } = frontendFixture(t, config, url => {
    if (url.endsWith('/expired')) return new Response(null, { status: 401 })
    return Response.json(url.endsWith('/api/config') ? adminConfig(true, 'rose') : { ...adminSettings('B'), servers: [] })
  })
  const { http, authStorageChange } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const { STORAGE } = await vite.ssrLoadModule('/src/frontend/utils/constants.js')
  assert.equal(storage.has(siteBTokenKey), false)
  const result = await http.getByIndex('/expired', 1, { autoRedirect: false })
  assert.equal(result.status, 401)
  const notice = storage.get(STORAGE.AUTH_SYNC)
  assert.ok(notice)
  const { baseUrl, action, v } = JSON.parse(notice)
  assert.deepEqual([baseUrl, action, v], [bases[1], 'logout', result.authVersion])
  assert.deepEqual(authStorageChange({ key: STORAGE.AUTH_SYNC, newValue: notice }), { baseUrl: bases[1], revoked: true })
  // 接收端只接收 storage 事件，不接收发送端的同页撤权通知。
  await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.apiSecret, 'secret-B')
  assert.equal(admin.canMutateSite, true)
  storageEvent(STORAGE.AUTH_SYNC, notice)
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.canMutateSite, false)
  assert.equal(admin.apiSecret, '')
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
})

for (const receiver of ['主题抽屉', '后台']) {
  test(`双标签页 Cookie 会话收到 401 只广播一次，${receiver}复核 401 仅本地撤权`, async t => {
    const config = twoSites()
    let expired = false
    const { mount, requests } = frontendFixture(t, config, url => {
      if (expired) return new Response(null, { status: 401 })
      return Response.json(url.endsWith('/api/config') ? adminConfig(true, 'rose') : { ...adminSettings('B'), servers: [] })
    })
    // 两个标签页共享 localStorage，各自持有独立的认证版本和本地事件。
    const sender = await vite.ssrLoadModule('/src/frontend/utils/http.js?sender')
    const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const tab = receiver === '后台' ? await mount(adminPath) : await mount(drawerPath, { apiIndex: 1 })
    if (receiver === '后台') assert.equal(tab.apiSecret, 'secret-B')
    else await tab.showDrawer()
    const version = getAuthVersion(bases[1])
    const writes = t.mock.method(localStorage, 'setItem')
    const broadcasts = () => writes.mock.calls.filter(call => call.arguments[0] === 'cfsm_auth_sync')
    const senderEvents = new EventTarget()
    const dispatch = t.mock.method(window, 'dispatchEvent', event => senderEvents.dispatchEvent(event))
    expired = true
    assert.equal(storage.has(siteBTokenKey), false)
    const result = await sender.http.getByIndex('/expired', 1, { autoRedirect: false })
    dispatch.mock.restore()
    assert.equal(result.status, 401)
    assert.equal(broadcasts().length, 1)
    assert.equal(getAuthVersion(bases[1]), version)
    const local = []
    window.addEventListener('cfsm-auth-changed', event => local.push(event.detail))
    const start = requests.length
    storageEvent('cfsm_auth_sync', storage.get('cfsm_auth_sync'))
    await nextTurn()
    assert.deepEqual(requests.slice(start).map(r => r.url), [bases[1] + '/api/config'])
    assert.equal(broadcasts().length, 1)
    assert.equal(getAuthVersion(bases[1]), version + 2)
    assert.deepEqual(local, [{ baseUrl: bases[1], authorized: false, authVersion: version + 2 }])
    assert.deepEqual(config.site_configs.map(site => site.authorization), [true, false])
    if (receiver === '后台') {
      assert.equal(tab.apiSecret, '')
      assert.equal(tab.canMutateSite, false)
      assert.equal(tab.isLoggedIn, false)
    } else {
      assert.equal(tab.admin, false)
      assert.equal(tab.open, false)
    }
  })
}

for (const action of ['add', 'export_servers', 'import_servers']) {
  test(`后台站点 B 的真实 ${action} 请求收到 401，保留哈希路由并原地加载 B 的登录验证`, async t => {
    const { mount, requests, route, reload } = frontendFixture(t, twoSites(), (url, count, { body }) => {
      if (body?.action === action) return new Response(null, { status: 401 })
      if (url.endsWith('/api/config')) return Response.json(count === 1 ? adminConfig(true, 'rose') : {
        ...adminConfig(false, 'rose'), turnstile_login_enabled: true, turnstile_site_key: 'login-b'
      })
      return Response.json({ ...adminSettings('B'), servers: [] })
    })
    route.name = 'Admin'
    window.location.hash = '#/admin?apiIndex=1'
    window.turnstile = { render: t.mock.fn(() => 'widget-b'), remove: t.mock.fn() }
    await mount('App')
    const admin = await mount(adminPath)
    assert.equal(admin.apiSecret, 'secret-B')
    if (action === 'add') {
      admin.newServerName = 'new-b'
      await admin.addServer()
    } else {
      const panel = await mount('views/admin/components/DatabasePanel', { trans: {}, selectedApiIndex: 1 })
      if (action === 'export_servers') await panel.handleExport()
      else await panel.handleFileSelect({ target: { files: [{ text: async () => '[{"id":"new-b"}]' }] } })
    }
    await nextTurn()
    assert.equal(requests.at(-2).method, 'POST')
    assert.equal(requests.at(-2).url, bases[1] + '/admin/api')
    assert.equal(requests.at(-2).body.action, action)
    assert.equal(window.location.assign.mock.callCount(), 0)
    assert.equal(reload.mock.callCount(), 0)
    assert.equal(window.location.hash, '#/admin?apiIndex=1')
    assert.equal(route.query.apiIndex, '1')
    assert.equal(admin.selectedApiIndex, 1)
    assert.equal(admin.isLoggedIn, false)
    assert.equal(admin.canMutateSite, false)
    assert.equal(admin.apiSecret, '')
    assert.equal(requests.at(-1).url, bases[1] + '/api/config')
    assert.equal(admin.loginConfigReady, true)
    assert.equal(admin.turnstileSiteKey, 'login-b')
    assert.equal(window.turnstile.render.mock.callCount(), 1)
  })
}

test('后台从 B 切到 A 立即锁定旧表单，异站通知不打断，同站通知后必须复核并读到 A 的设置才允许提交', async t => {
  const config = twoSites()
  const first = deferredResponse()
  const latest = deferredResponse()
  const settings = deferredResponse()
  let configReads = 0
  const { mount, requests, route } = frontendFixture(t, config, (url, count, { body }) => {
    const siteA = url.startsWith(bases[0])
    if (url.endsWith('/api/config')) {
      if (!siteA) return Response.json(adminConfig(true, 'rose'))
      return (++configReads === 1 ? first : latest).promise
    }
    if (body.action === 'get_settings') return siteA && !requests.some(r => r.body?.action === 'save_settings')
      ? settings.promise : Response.json(adminSettings(siteA ? 'A' : 'B'))
    return Response.json({ success: true, servers: [{ id: siteA ? 'server-a' : 'server-b' }] })
  })
  await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.siteSettingsLoaded, true)
  assert.equal(admin.settings.site_title, 'B')
  assert.equal(admin.servers[0].id, 'server-b')
  const oldSettings = admin.settings
  route.query.apiIndex = '0'
  assert.equal(admin.siteSettingsLoaded, false)
  assert.equal(admin.adminSiteLoading, true)
  assert.equal(admin.settings.site_title, '')
  assert.equal(admin.apiSecret, '')
  assert.deepEqual(admin.servers, [])
  const assertLocked = async () => {
    const before = requests.length
    assert.equal(admin.canMutateSite, false)
    // 即使异步输入把完整有效的旧设置传回来，也必须拒绝所有写操作。
    admin.settings = oldSettings
    admin.newServerName = 'old'
    for (const mutate of ['saveSettings', 'addServer', 'saveEdit', 'saveBatchEdit', 'confirmDelete', 'batchDelete',
      'handleUpgradeDatabase', 'handleClearHistory', 'sendTestNotification', 'queryD1Usage']) await admin[mutate]()
    assert.equal(requests.length, before)
  }
  await assertLocked()
  syncEvent(1)
  assert.equal(configReads, 1)
  syncEvent(0)
  first.resolve(Response.json(adminConfig(false, 'amber')))
  await nextTurn()
  assert.equal(configReads, 2)
  assert.equal(admin.adminSiteLoading, true)
  await assertLocked()
  latest.resolve(Response.json(adminConfig(true, 'blue')))
  await nextTurn()
  assert.equal(admin.adminSiteLoading, true)
  assert.equal(admin.siteSettingsLoaded, false)
  await assertLocked()
  settings.resolve(Response.json(adminSettings('A')))
  await nextTurn()
  assert.equal(admin.adminSiteLoading, false)
  assert.equal(admin.siteSettingsLoaded, true)
  assert.equal(admin.settings.site_title, 'A')
  assert.equal(admin.apiSecret, 'secret-A')
  assert.equal(admin.servers[0].id, 'server-a')
  await admin.saveSettings()
  const writes = requests.filter(request => request.body?.action === 'save_settings')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].url, bases[0] + '/admin/api')
  assert.equal(writes[0].body.settings.site_title, 'A')
  assert.deepEqual(writes[0].body.settings.appearance_options.theme_options, { owner: 'A' })
  assert.equal(admin.siteSettingsLoaded, true)
})

test('后台切站后设置读取失败保持禁写，重试成功才恢复', async t => {
  let failed = true
  const { mount, requests } = frontendFixture(t, twoSites(), (url, count, { body }) => {
    if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'blue'))
    if (body.action === 'get_settings' && url.startsWith(bases[0]) && failed) return new Response(null, { status: 503 })
    return Response.json({ ...adminSettings('current'), servers: [] })
  })
  const admin = await mount(adminPath)
  assert.equal(admin.siteSettingsLoaded, true)
  admin.selectedApiIndex = 0
  assert.equal(admin.siteSettingsLoaded, false)
  await admin.handleAdminApiIndexChange()
  assert.equal(admin.adminSiteLoading, false)
  assert.equal(admin.siteSettingsLoaded, false)
  const before = requests.length
  admin.newServerName = 'blocked'
  await admin.addServer()
  assert.equal(requests.length, before)
  failed = false
  await admin.initAdmin()
  assert.equal(admin.canMutateSite, true)
})

for (const leave of ['切站', '卸载']) {
  test(`后台${leave}后旧站 get_settings 和 list 的 401 不清令牌、不跳转、不撤权`, async t => {
    const config = twoSites()
    const settings = deferredResponse()
    const list = deferredResponse()
    const { mount, unmount, requests, route, reload } = frontendFixture(t, config, (url, count, { body }) => {
      if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'blue'))
      if (url.startsWith(bases[1])) return body.action === 'get_settings' ? settings.promise : list.promise
      return Response.json({ ...adminSettings('A'), servers: [{ id: 'a' }] })
    })
    const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    storage.set(siteATokenKey, 'current-a')
    storage.set(siteBTokenKey, 'current-b')
    await mount('App')
    const admin = await mount(adminPath)
    assert.deepEqual(requests.slice(1).map(r => r.body.action), ['get_settings', 'list'])
    const before = bases.map(base => getAuthVersion(base))
    if (leave === '切站') {
      route.query.apiIndex = '0'
      await nextTurn()
      assert.equal(admin.settings.site_title, 'A')
      assert.equal(admin.canMutateSite, true)
    } else {
      unmount(admin)
    }
    settings.resolve(new Response(null, { status: 401 }))
    list.resolve(new Response(null, { status: 401 }))
    await nextTurn()
    assert.equal(storage.get(siteATokenKey), 'current-a')
    assert.equal(storage.get(siteBTokenKey), 'current-b')
    assert.deepEqual(bases.map(base => getAuthVersion(base)), before)
    assert.equal(window.location.assign.mock.callCount(), 0)
    assert.equal(reload.mock.callCount(), 0)
    assert.deepEqual(config.site_configs.map(site => site.authorization), [true, true])
    if (leave === '切站') {
      assert.equal(admin.settings.site_title, 'A')
      assert.equal(admin.servers[0].id, 'a')
    }
  })
}

for (const loginFirst of [true, false]) {
  test(`后台提前提交密码，${loginFirst ? '403 先返回时主动加载验证' : '配置先返回时继续初始化验证'}，Turnstile 可用`, async t => {
    const initial = deferredResponse()
    const login = deferredResponse()
    const data = {
      ...adminConfig(false, 'rose'), turnstile_login_enabled: true, turnstile_site_key: 'key-b'
    }
    const { mount, requests } = frontendFixture(t, twoSites(), (url, count, { body }) => {
      if (count === 1) return initial.promise
      if (body?.action === 'login') return login.promise
      return Response.json(data)
    })
    const render = t.mock.fn(() => 'widget-b')
    window.turnstile = { render, reset: t.mock.fn(), remove: t.mock.fn() }
    const admin = await mount(adminPath)
    const submitted = admin.handleLogin()
    assert.equal(requests[1].body.action, 'login')
    if (!loginFirst) {
      initial.resolve(Response.json(data))
      await nextTurn()
      assert.equal(render.mock.callCount(), 1)
    }
    login.resolve(new Response(null, { status: 403 }))
    await submitted
    assert.equal(requests.filter(r => r.url.endsWith('/api/config')).length, loginFirst ? 2 : 1)
    assert.equal(render.mock.callCount(), 1)
    if (loginFirst) {
      render.mock.calls[0].arguments[1].callback('already-verified')
      initial.resolve(Response.json(data))
      await nextTurn()
      assert.equal(render.mock.callCount(), 1)
      assert.equal(window.turnstile.remove.mock.callCount(), 0)
      assert.equal(admin.turnstileToken, 'already-verified')
    }
    assert.ok(requests.every(r => r.url.startsWith(bases[1])))
    assert.equal(admin.loginLoading, false)
    assert.equal(admin.isLoggedIn, false)
    assert.equal(admin.loginConfigReady, true)
    assert.equal(admin.turnstileSiteKey, 'key-b')
    assert.equal(admin.turnstileLoginEnabled, true)
    assert.match(admin.loginError, /verification/)
    const [target, options] = render.mock.calls.at(-1).arguments
    assert.equal(target, '#admin-turnstile-container')
    assert.equal(options.sitekey, 'key-b')
    options.callback('challenge-response')
    assert.equal(admin.turnstileToken, 'challenge-response')
  })
}

test('无效后台 apiIndex 从启动到登录都不访问首站或改写路由，省略和空字符串才默认首站', async t => {
  const { mount, requests, route, router, unmount } = frontendFixture(t, null, () => Response.json(adminConfig(false, 'blue')))
  storage.set(siteATokenKey, 'site-a')
  for (const invalid of ['99', '-1', 'abc', '1bad', '1?other', '0.3', '2', ['0', '1']]) {
    route.query.apiIndex = invalid
    const query = Array.isArray(invalid) ? 'apiIndex=0&apiIndex=1' : 'apiIndex=' + invalid
    const config = await startupConfig('#/admin?' + query)
    const admin = await mount(adminPath, {}, config)
    assert.equal(admin.selectedApiIndex, -1)
    assert.equal(admin.selectedApiBase, '')
    assert.equal(admin.isLoggedIn, false)
    assert.match(admin.loginError, /apiIndex/)
    await admin.handleLogin()
    await admin.handlePasskeyLogin()
    await admin.logout()
    await admin.saveSettings()
    await admin.handleApiIndexChange(invalid)
    assert.deepEqual(route.query.apiIndex, invalid)
    assert.equal(requests.length, 0)
    assert.equal(router.replace.mock.callCount(), 0)
    unmount(admin)
  }
  for (const value of [undefined, '']) {
    route.query.apiIndex = value
    const admin = await mount(adminPath, {}, twoSites())
    assert.equal(admin.selectedApiIndex, 0)
    assert.equal(requests.at(-1).url, bases[0] + '/api/config')
    const count = requests.length
    route.query.apiIndex = '99'
    await nextTurn()
    assert.equal(admin.selectedApiIndex, -1)
    assert.equal(admin.isLoggedIn, false)
    assert.equal(requests.length, count)
    assert.equal(router.replace.mock.callCount(), 0)
    unmount(admin)
  }
})

test('无效配置禁止编辑，后续列表授权也不能恢复残缺配置', async t => {
  const config = twoSites()
  const site = config.site_configs[1]
  const invalid = [{ success: false }, { success: false, authorization: true }, {}, { authorization: 'true' }]
  const { mount, requests, unmount } = frontendFixture(t, config, url => url.endsWith('/api/config')
    ? Response.json(invalid.shift()) : Response.json({ servers: [], sysConfig: { authorization: true } }))
  const { fetchServersAll } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  while (invalid.length) {
    syncEvent(1)
    await nextTurn()
    await fetchServersAll()
    assert.equal(site.config_unavailable, true)
    assert.equal(site.authorization, false)
    assert.equal(site.theme_options.accent_color, 'rose')
    assert.equal(drawer.admin, false)
    await drawer.showDrawer()
    await drawer.save()
    assert.equal(drawer.open, false)
  }
  unmount(drawer)
  for (const target of [config, { authorization: true, config_unavailable: true }]) {
    site.authorization = true
    const blocked = await mount(drawerPath, { apiIndex: target === config ? 1 : 0 }, target)
    assert.equal(blocked.admin, false)
    await blocked.showDrawer()
    assert.equal(blocked.open, false)
    await blocked.save()
    assert.equal(blocked.saved, false)
    unmount(blocked)
  }
  assert.ok(requests.every(r => r.method === 'GET'))
})

test('空槽的完整配置复核不会被列表的授权标志取消', async t => {
  const config = twoSites()
  config.site_configs[1] = null
  const pending = deferredResponse()
  const { mount, requests } = frontendFixture(t, config, url => url.endsWith('/api/config')
    ? pending.promise : Response.json({ servers: [], sysConfig: { authorization: true } }))
  const { fetchServersAll } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  syncEvent(1)
  await fetchServersAll()
  assert.equal(config.site_configs[1], null)
  assert.equal(drawer.admin, false)
  pending.resolve(Response.json(adminConfig(true, 'amber')))
  await nextTurn()
  assert.equal(drawer.admin, true)
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'amber')
  assert.equal(requests.length, 3)
})

test('非当前站点收到退出或令牌删除通知会立即撤权，普通通知不能直接授予权限', async t => {
  const config = twoSites()
  const { mount, requests } = frontendFixture(t, config)
  const { logout } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 0 })
  await drawer.showDrawer()
  logout(bases[1])
  const cookieLogout = storage.get('cfsm_auth_sync')
  assert.equal(JSON.parse(cookieLogout).action, 'logout')
  for (const [key, value] of [
    ['cfsm_auth_sync', cookieLogout],
    ['cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], loggedIn: false })],
    [siteBTokenKey, null]
  ]) {
    config.site_configs[1].authorization = true
    storageEvent(key, value)
    assert.equal(config.site_configs[1].authorization, false)
    assert.equal(config.authorization, true)
    assert.equal(drawer.open, true)
    syncEvent(1)
    assert.equal(config.site_configs[1].authorization, false)
  }
  assert.equal((await mount(drawerPath, { apiIndex: 1 })).admin, false)
  assert.equal(requests.length, 0)
})

for (const revoked of [false, true]) {
  test(`保存请求早于跨标签页${revoked ? '退出，迟到的成功响应失效' : '复核，成功后旧复核不能覆盖主题'}`, async t => {
    const post = deferredResponse()
    const read = deferredResponse()
    const config = twoSites()
    const { mount, requests } = frontendFixture(t, config, url =>
      url.endsWith('/api/config') ? read.promise : post.promise)
    await mount('App')
    const drawer = await mount(drawerPath, { apiIndex: 1 })
    await drawer.showDrawer()
    drawer.draft.accent_color = 'amber'
    const save = drawer.save()
    if (revoked) storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    else syncEvent(1)
    assert.equal(drawer.open, !revoked)
    assert.deepEqual(requests.map(r => r.url), [bases[1] + '/api/theme_options', bases[1] + '/api/config'])
    post.resolve(Response.json({ success: true }))
    await save
    assert.equal(drawer.open, false)
    assert.equal(drawer.saved, !revoked)
    assert.equal(config.site_configs[1].theme_options.accent_color, revoked ? 'rose' : 'amber')
    read.resolve(Response.json(adminConfig(!revoked, 'rose')))
    await nextTurn()
    assert.equal(config.site_configs[1].theme_options.accent_color, revoked ? 'rose' : 'amber')
    assert.equal(drawer.admin, !revoked)
  })
}

test('同一认证版本下列表、渐进列表和详情共用站内顺序，旧授权不能覆盖新撤权', async t => {
  const config = twoSites()
  const pending = []
  const { mount } = frontendFixture(t, config, url => {
    if (url.startsWith(bases[0])) return Response.json({ sysConfig: { authorization: true } })
    pending.push(deferredResponse())
    return pending.at(-1).promise
  })
  const { fetchServerDetail, fetchServersAll, fetchServersAllWithProgress } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
  const version = getAuthVersion(bases[1])
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  const events = []
  window.addEventListener('cfsm-auth-changed', event => {
    if (event.detail.baseUrl === bases[1]) events.push(event.detail.authorized)
  })
  const detail = () => fetchServerDetail('node', 1)
  const progress = () => fetchServersAllWithProgress(() => {})
  for (const [older, newer] of [[detail, detail], [fetchServersAll, detail], [detail, progress], [progress, fetchServersAll]]) {
    const stale = older()
    const fresh = newer()
    pending[1].resolve(Response.json({ sysConfig: { authorization: false } }))
    await fresh
    pending[0].resolve(Response.json({ sysConfig: { authorization: true } }))
    await stale
    assert.equal(drawer.admin, false)
    assert.equal(config.site_configs[0].authorization, true)
    assert.equal(config.site_configs[1].authorization, false)
    assert.deepEqual(events, [false])
    assert.equal(getAuthVersion(bases[1]), version)
    pending.length = events.length = 0
  }
})

for (const reason of ['切站', '撤权']) {
  test(`后台${reason}后旧剪贴板回调不能恢复复制状态，旧计时器也不能清除新会话的提示`, async t => {
    const { mount, route } = frontendFixture(t, twoSites(), url => {
      if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'blue'))
      return Response.json({ ...adminSettings(url.startsWith(bases[0]) ? 'A' : 'B'), servers: [{ id: 'node' }] })
    })
    window.location.protocol = 'https:'
    let pending
    const writeText = t.mock.fn(() => pending?.promise)
    navigator.clipboard = { writeText }
    t.after(() => { delete navigator.clipboard })
    await mount('App')
    const admin = await mount(adminPath)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const copyAll = () => {
      admin.copyCmd('node')
      admin.openDeleteModal('node')
      return Promise.all([
        admin.copyServerNote({ id: 'node', note: 'note' }),
        admin.copyServerSpec({ key: 'cpu', text: 'CPU' }),
        admin.copyCustomCmd(), admin.copyAutoDiscoveryCmd(), admin.copyUninstallCmd()
      ])
    }
    const checkCopied = copied => {
      assert.equal(admin.copiedNoteServerId, copied ? 'node' : null)
      assert.equal(admin.copiedSpecKey, copied ? 'cpu' : null)
      for (const field of ['copiedCmd', 'autoDiscoveryCopied', 'uninstallCopied']) assert.equal(admin[field], copied, field)
    }
    await copyAll()
    checkCopied(true)
    t.mock.timers.tick(500)
    pending = deferredResponse()
    const previous = copyAll()
    assert.equal(writeText.mock.callCount(), 10)
    if (reason === '切站') route.query.apiIndex = '0'
    else storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    checkCopied(false)
    pending.resolve()
    await previous
    checkCopied(false)
    await nextTurn()
    if (reason === '撤权') {
      assert.equal(admin.isLoggedIn, false)
      await admin.initAdmin()
    }
    assert.equal(admin.canMutateSite, true)
    pending = null
    await copyAll()
    checkCopied(true)
    t.mock.timers.tick(1000)
    checkCopied(true)
    t.mock.timers.tick(500)
    checkCopied(false)
  })

  test(`后台${reason}清空安装、自动发现、卸载和批量编辑表单，不混用旧参数与新密钥`, async t => {
    const { mount, route } = frontendFixture(t, twoSites(), url => {
      if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'blue'))
      const data = adminSettings(url.startsWith(bases[0]) ? 'A' : 'B')
      data.settings.wss_report_enabled = true
      return Response.json({ ...data, servers: [] })
    })
    await mount('App')
    const admin = await mount(adminPath)
    const defaults = {
      copyServerId: '', currentServerName: '', targetOs: 'linux', installMode: 'current-user', installGhProxy: '',
      installVersion: '', installInstance: '', pingSource: '', collectInterval: 0, reportInterval: 30,
      wssReportInterval: 2, connectionMode: 'auto', pingMode: 'tcp', customCt: '', customCu: '', customCm: '',
      customBd: '', node1: '', node2: '', node3: '', node4: '', explicitEmptyNodes: {}, networkInterface: '',
      resetDay: 1, rxCorrection: '', txCorrection: '', autoUpdate: false, copiedCmd: false,
      autoDiscoveryTargetOs: 'linux', autoDiscoveryInstallMode: 'current-user', autoDiscoveryName: '',
      autoDiscoveryInstance: '', autoDiscoveryVersion: '', autoDiscoveryAutoUpdate: false,
      autoDiscoveryGhProxy: '', autoDiscoveryCopied: false, deleteServerId: '', deleteTargetOs: 'linux',
      deleteVersion: 'go', deleteInstallMode: 'current-user', deleteGhProxy: '', deleteInstance: '',
      deleteAllInstances: false, uninstallCopied: false, copiedServerId: null, copiedNoteServerId: null,
      copiedSpecKey: null, autoUpdatePendingEnable: false, changeAdminPassword: false, dbOperation: '',
      showCopyModal: false, showAutoDiscoveryModal: false, showDeleteModal: false, showBatchEditModal: false
    }
    for (const [key, value] of Object.entries(defaults)) {
      admin[key] = value === false ? true : typeof value === 'number' ? 60 : 'old-b'
    }
    admin.explicitEmptyNodes = { custom_ct: true }
    admin.autoDiscoveryGhProxy = 'https://proxy-b.example'
    admin.autoDiscoveryName = 'host-b'
    admin.autoDiscoveryInstance = 'instance-b'
    const fields = Object.keys(admin.batchEditForm)
    for (const key of fields) admin.batchEditEnabled[key] = true
    assert.match(admin.getAutoDiscoveryInstallCommand(), /proxy-b\.example/)
    assert.equal(admin.apiSecret, 'secret-B')
    if (reason === '切站') route.query.apiIndex = '0'
    else storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    assert.equal(admin.apiSecret, '')
    for (const [key, value] of Object.entries(defaults)) assert.deepEqual(admin[key], value, key)
    assert.deepEqual(admin.batchEditEnabled, Object.fromEntries(fields.map(field => [field, false])))
    await nextTurn()
    if (reason === '切站') {
      assert.equal(admin.apiSecret, 'secret-A')
      const command = admin.getAutoDiscoveryInstallCommand()
      assert.match(command, /secret-A/)
      assert.doesNotMatch(command, /old-b|secret-B|proxy-b|instance-b|host-b/)
    } else {
      assert.equal(admin.isLoggedIn, false)
      assert.equal(admin.apiSecret, '')
    }
  })
}

test('后台切站会重置密码可见性和所有操作状态，旧请求结束不影响新站仍在进行的操作', async t => {
  const config = twoSites()
  const pending = [[], []]
  let failRefresh = false
  const { mount, route, requests } = frontendFixture(t, config, (url, count, { body }) => {
    const index = url.startsWith(bases[0]) ? 0 : 1
    const name = index === 0 ? 'A' : 'B'
    if (url.endsWith('/api/config')) return Response.json(adminConfig(true, index ? 'rose' : 'blue'))
    if (body.action === 'get_settings') return Response.json(adminSettings(name))
    if (body.action === 'list' && !body.refresh) return Response.json({ servers: [{ id: name, name }] })
    if (failRefresh) return new Response(null, { status: 503 })
    const response = deferredResponse()
    pending[index].push({ response, action: body.action ?? new URL(url).pathname })
    return response.promise
  })
  storage.set(siteBTokenKey, 'keep-b')
  await mount('App')
  const admin = await mount(adminPath)
  const assertFlags = expected => {
    for (const flag of ['saving', 'batchEditing', 'dbLoading', 'testNotificationLoading', 'd1UsageLoading', 'cacheRefreshing']) {
      assert.equal(admin[flag], expected, flag)
    }
  }
  const startActions = () => {
    admin.selectedServers = [admin.servers[0].id]
    admin.openBatchEditModal()
    admin.batchEditEnabled.is_hidden = true
    return Promise.all([
      admin.saveSettings(), admin.refreshServersCache(), admin.saveBatchEdit(),
      admin.queryD1Usage(), admin.sendTestNotification(), admin.handleClearHistory(), admin.handleUpgradeDatabase()
    ])
  }
  admin.togglePassword('jwtSecret')
  admin.togglePassword('login')
  assert.equal(admin.passwordVisible.jwtSecret, true)
  const previous = startActions()
  assertFlags(true)
  assert.deepEqual(pending[1].map(item => item.action), [
    'save_settings', 'list', 'edit', 'd1_usage', 'send_test_notification', '/clearHistory', '/updateDatabase'
  ])
  route.query.apiIndex = '0'
  assertFlags(false)
  assert.ok(Object.values(admin.passwordVisible).every(value => !value))
  await nextTurn()
  assert.equal(admin.settings.site_title, 'A')
  const current = startActions()
  assertFlags(true)
  assert.equal(pending[0].length, 7)
  for (const { response, action } of pending[1]) {
    response.resolve(action.startsWith('/') ? new Response(null, { status: 401 })
      : Response.json({ success: true, servers: [{ id: 'stale' }], message: 'stale' }))
  }
  await previous
  assertFlags(true)
  assert.equal(storage.get(siteBTokenKey), 'keep-b')
  assert.equal(admin.saveResult, null)
  assert.equal(admin.alertMessage, null)
  assert.equal(admin.dbResult, null)
  assert.equal(admin.d1UsageResult, null)
  assert.equal(admin.servers[0].id, 'A')
  for (const { response } of pending[0]) response.resolve(Response.json({ success: true, servers: [{ id: 'A' }] }))
  await current
  assertFlags(false)
  assert.equal(admin.saveResult.success, true)
  assert.deepEqual(requests.filter(r => r.body?.action === 'save_settings').map(r => [r.url, r.body.settings.site_title]),
    [[bases[1] + '/admin/api', 'B'], [bases[0] + '/admin/api', 'A']])
  failRefresh = true
  assert.equal(await admin.loadServers({ refresh: true }), false)
  await admin.refreshServersCache()
  assert.equal(admin.alertMessage, admin.trans.operationFailed)
  assert.equal(admin.cacheRefreshing, false)
})

test('提前登录的 403 复核尚在请求时初始 503 不能取消验证，切站销毁控件并隔离旧回调', async t => {
  const initial = deferredResponse()
  const retry = deferredResponse()
  const challenge = name => Response.json({
    ...adminConfig(false, 'rose'), turnstile_login_enabled: true, turnstile_site_key: 'key-' + name
  })
  const { mount, requests, unmount } = frontendFixture(t, twoSites(), (url, count, { body }) => {
    if (count === 1) return initial.promise
    if (body?.action === 'login') return new Response(null, { status: 403 })
    return url.startsWith(bases[1]) ? retry.promise : challenge('a')
  })
  const render = t.mock.fn((selector, options) => options.sitekey)
  const remove = t.mock.fn()
  window.turnstile = { render, remove, reset: t.mock.fn() }
  const admin = await mount(adminPath)
  const submitted = admin.handleLogin()
  await nextTurn()
  assert.equal(requests.length, 3)
  assert.equal(requests.at(-1).url, bases[1] + '/api/config')
  initial.resolve(new Response(null, { status: 503 }))
  await nextTurn()
  assert.equal(admin.loginConfigReady, false)
  retry.resolve(challenge('b'))
  await submitted
  assert.equal(admin.loginConfigReady, true)
  assert.equal(render.mock.callCount(), 1)
  const old = render.mock.calls[0].arguments[1]
  assert.equal(old.sitekey, 'key-b')
  const switching = admin.handleApiIndexChange(0)
  assert.deepEqual(remove.mock.calls[0].arguments, ['key-b'])
  old.callback('late-b')
  assert.equal(admin.turnstileToken, '')
  await switching
  const current = render.mock.calls[1].arguments[1]
  assert.equal(current.sitekey, 'key-a')
  current.callback('token-a')
  old.callback('token-b')
  old['error-callback']()
  old['expired-callback']()
  assert.equal(admin.turnstileToken, 'token-a')
  assert.equal(storage.get('turnstile_token'), 'token-a')
  unmount(admin)
  assert.deepEqual(remove.mock.calls.at(-1).arguments, ['key-a'])
  current.callback('late-a')
  assert.equal(storage.get('turnstile_token'), 'token-a')
})

test('非法 WebSocket 站点索引返回断开的句柄，手动重连也不会访问首站', async t => {
  const { sockets } = frontendFixture(t, twoSites())
  const { createLiveSocket } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  for (const index of [99, -1, 0.5, '0', null, NaN]) {
    const onStatus = t.mock.fn()
    const socket = createLiveSocket('all', { onStatus }, index)
    assert.deepEqual(onStatus.mock.calls[0].arguments, [{ connected: false, reason: 'invalid apiIndex' }])
    socket.reconnect()
    socket.close()
    assert.equal(socket.isConnected, false)
  }
  assert.equal(sockets.length, 0)
})

test('后台启动只访问指定站点，首站全局 Turnstile 不会拦截站点 B 或抢先渲染登录验证', async t => {
  const { mount, requests, route, unmount } = frontendFixture(t, null, url => Response.json(url.startsWith(bases[0])
    ? { ...adminConfig(false, 'blue'), turnstile_enabled: true, turnstile_site_key: 'key-a' }
    : adminConfig(false, 'rose')))
  document.getElementById = () => null
  const render = t.mock.fn((selector, options) => options.errorCallback?.())
  window.turnstile = { render }
  const config = await startupConfig('#/admin?apiIndex=1')
  assert.equal(config.site_configs[0], null)
  assert.equal(config.site_configs[1].turnstile_enabled, false)
  const admin = await mount(adminPath, {}, config)
  assert.equal(admin.selectedApiIndex, 1)
  assert.equal(admin.loginConfigReady, true)
  assert.equal(admin.turnstileEnabled, false)
  assert.deepEqual(requests.map(r => r.url), Array(2).fill(bases[1] + '/api/config'))
  unmount(admin)
  const first = await startupConfig('#/admin?apiIndex=0')
  assert.equal(first.site_configs[0].turnstile_enabled, true)
  assert.equal(first.site_configs[1], null)
  assert.equal(render.mock.callCount(), 0)
  window.location.search = '?apiIndex=1'
  delete route.query.apiIndex
  const fromSearch = await startupConfig('#/admin')
  assert.equal(requests.at(-1).url, bases[1] + '/api/config')
  assert.equal(fromSearch.site_configs[0], null)
  const fromSearchAdmin = await mount(adminPath, {}, fromSearch)
  assert.equal(fromSearchAdmin.selectedApiIndex, 1)
  assert.equal(requests.at(-1).url, bases[1] + '/api/config')
  assert.equal(render.mock.callCount(), 0)
})

test('详情页卸载后迟到的 401 不清除任一站凭据、不撤权也不跳转', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount, unmount, requests, route, reload } = frontendFixture(t, config, () => pending.promise)
  storage.set(siteATokenKey, 'token-a')
  storage.set(siteBTokenKey, 'token-b')
  await mount('App')
  const page = await mount('views/ServerDetail')
  assert.equal(requests[0].url, bases[1] + '/api/server?id=node')
  unmount(page)
  route.query.apiIndex = '0'
  pending.resolve(new Response(null, { status: 401 }))
  await nextTurn()
  assert.equal(window.location.assign.mock.callCount(), 0)
  assert.equal(reload.mock.callCount(), 0)
  assert.equal(storage.get(siteATokenKey), 'token-a')
  assert.equal(storage.get(siteBTokenKey), 'token-b')
  assert.deepEqual(config.site_configs.map(site => site.authorization), [true, true])
  assert.equal(requests.length, 1)
})

for (const missing of [false, true]) test(`详情页${missing ? '空配置槽' : '已有配置'}的 Cookie 会话可读 48 小时历史，撤权后旧详情和令牌均无效`, async t => {
  const config = twoSites()
  if (missing) config.site_configs[1] = null
  else config.site_configs[1].authorization = false
  const { mount, requests } = frontendFixture(t, config, url => url.includes('/api/server?')
    ? Response.json({ id: 'node', sysConfig: { authorization: true } }) : Response.json([]))
  await mount('App')
  const page = await mount('views/ServerDetail')
  if (missing) assert.equal(config.site_configs[1], null)
  else assert.equal(config.site_configs[1].authorization, true)
  assert.equal(storage.has(siteBTokenKey), false)
  page.setTimeRange(48)
  await nextTurn()
  assert.equal(page.showLoginModal, false)
  assert.equal(page.currentHours, 48)
  assert.equal(requests.at(-1).url, bases[1] + '/api/history/all?id=node&hours=48')
  assert.equal(requests.at(-1).headers.Authorization, undefined)
  assert.equal(requests.at(-1).credentials, 'include')
  const count = requests.length
  storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
  storage.set(siteBTokenKey, 'stale')
  page.setTimeRange(1)
  page.setTimeRange(48)
  assert.equal(page.showLoginModal, true)
  assert.equal(requests.length, count + 1)
})

test('从 B 详情返回首页或切换详情站点会恢复目标站主题和壁纸', async t => {
  const config = twoSites()
  const a = config.site_configs[0].theme_options
  const b = config.site_configs[1].theme_options
  a.bg_desktop_urls = 'https://a.example/a.jpg'
  b.bg_desktop_urls = 'https://b.example/b.jpg'
  config.theme_options = b
  config.custom_bg = 'https://b.example/legacy.jpg'
  config.site_configs[0].custom_bg = 'https://a.example/legacy.jpg'
  const { mount, route, unmount } = frontendFixture(t, config, url => {
    if (url.includes('/api/history/')) return Response.json([])
    if (url.endsWith('/api/theme_options')) return Response.json({ success: true })
    return Response.json({ id: 'node', servers: [], sysConfig: { show_price: false } })
  })
  route.name = 'Server'
  const root = await mount('App')
  const wallpaper = await mount('components/WallpaperLayer')
  const show = (accent, url) => {
    assert.equal(root.activeOptions.accent_color, accent)
    assert.equal(wallpaper.source, url)
  }
  const detail = await mount('views/ServerDetail')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  drawer.draft.accent_color = 'amber'
  await drawer.save()
  show('amber', b.bg_desktop_urls)
  unmount(drawer)
  unmount(detail)
  route.name = 'Dashboard'
  delete route.query.apiIndex
  const dashboard = await mount('views/Dashboard')
  show('blue', a.bg_desktop_urls)
  assert.equal(dashboard.dashboardThemeOptions.accent_color, 'blue')
  unmount(dashboard)
  route.name = 'Server'
  route.query.apiIndex = '1'
  const back = await mount('views/ServerDetail')
  show('amber', b.bg_desktop_urls)
  unmount(back)
  route.query.apiIndex = '0'
  await mount('views/ServerDetail')
  show('blue', a.bg_desktop_urls)
  window.dispatchEvent(new CustomEvent('theme-options-changed', { detail: {} }))
  assert.equal(wallpaper.source, config.site_configs[0].custom_bg)
})

test('启动时 HTTP 200 的失败配置或缺失授权也不可用于恢复编辑权限', async t => {
  const { mount, unmount } = frontendFixture(t, null, url => Response.json(url.startsWith(bases[0])
    ? { success: false, authorization: true } : { theme_options: { accent_color: 'rose' } }))
  const single = await startupConfig('#/', [bases[0]])
  assert.equal(single.config_unavailable, true)
  assert.equal(single.authorization, false)
  const multi = await startupConfig('#/')
  assert.deepEqual(multi.site_configs, [null, null])
  assert.equal(multi.authorization, false)
  for (const index of [0, 1]) {
    const config = await startupConfig('#/admin?apiIndex=' + index)
    assert.equal(config.site_configs[index].config_unavailable, true)
    assert.equal(config.site_configs[index].authorization, false)
    const drawer = await mount(drawerPath, { apiIndex: index }, config)
    assert.equal(drawer.admin, false)
    unmount(drawer)
  }
})

test('活动站令牌被删除时立即回滚，切站后迟到的复核也不能恢复原站权限', async t => {
  const config = twoSites()
  const pending = deferredResponse()
  const { mount, setProps, requests } = frontendFixture(t, config, () => pending.promise)
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  await drawer.showDrawer()
  storageEvent(siteBTokenKey)
  assert.equal(drawer.open, false)
  assert.equal(drawer.admin, false)
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(requests[0].url, bases[1] + '/api/config')
  await setProps(drawer, { apiIndex: 0 })
  pending.resolve(Response.json(adminConfig(true, 'amber')))
  await nextTurn()
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(config.site_configs[1].theme_options.accent_color, 'rose')
  assert.equal(drawer.admin, true)
})

for (const reason of ['Cookie 退出', '移除令牌', '清空存储', '同标签页 401']) {
  test(`后台收到当前站点的${reason}后立即清除密钥、锁定写入并重新加载登录验证`, async t => {
    const config = twoSites()
    const stale = deferredResponse()
    const verification = deferredResponse()
    let signedOut = false
    const { mount, unmount, requests, events } = frontendFixture(t, config, (url, count, { body }) => {
      if (url.endsWith('/api/config')) return signedOut ? verification.promise : Response.json(adminConfig(true, 'rose'))
      if (url.endsWith('/expired')) return new Response(null, { status: 401 })
      if (body.action === 'get_settings') return signedOut ? stale.promise : Response.json(adminSettings('B'))
      return Response.json({ servers: [{ id: 'b' }] })
    })
    const { http, notifyAuthChanged } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    window.turnstile = { render: t.mock.fn(() => 'b-widget'), remove: t.mock.fn() }
    await mount('App')
    const listeners = () => ['storage', 'cfsm-auth-changed'].map(key => getEventListeners(events, key))
    const before = listeners()
    const admin = await mount(adminPath)
    assert.equal(admin.apiSecret, 'secret-B')
    assert.equal(admin.canMutateSite, true)
    notifyAuthChanged(bases[0], false)
    storageEvent(siteATokenKey)
    assert.equal(admin.isLoggedIn, true)
    assert.equal(admin.canMutateSite, true)
    signedOut = true
    const settings = admin.loadSettings()
    if (reason === 'Cookie 退出') storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
    if (reason === '移除令牌') storageEvent(siteBTokenKey)
    if (reason === '清空存储') storageEvent(null)
    if (reason === '同标签页 401') await http.getByIndex('/expired', 1, { autoRedirect: false })
    assert.equal(admin.isLoggedIn, false)
    assert.equal(admin.checkLoginStatus(), false)
    assert.equal(admin.canMutateSite, false)
    assert.equal(admin.adminSiteLoading, false)
    assert.equal(admin.apiSecret, '')
    assert.deepEqual(admin.servers, [])
    assert.equal(requests.at(-1).url, bases[1] + '/api/config')
    admin.newServerName = 'blocked'
    await admin.addServer()
    await admin.saveSettings()
    assert.ok(requests.every(r => !r.body || ['get_settings', 'list'].includes(r.body.action)))
    stale.resolve(Response.json(adminSettings('stale')))
    await settings
    assert.equal(admin.apiSecret, '')
    assert.equal(admin.siteSettingsLoaded, false)
    verification.resolve(Response.json({
      ...adminConfig(false, 'rose'), turnstile_login_enabled: true, turnstile_site_key: 'b-key'
    }))
    await nextTurn()
    assert.equal(admin.loginConfigReady, true)
    assert.equal(admin.turnstileSiteKey, 'b-key')
    assert.equal(window.turnstile.render.mock.callCount(), 1)
    unmount(admin)
    assert.deepEqual(listeners(), before)
  })
}

for (const status of [200, 401, 403]) {
  test(`首页卸载后列表迟到的 ${status} 不影响后台授权、凭据或路由`, async t => {
    const config = twoSites()
    config.site_configs[0].authorization = false
    const pending = deferredResponse()
    const { mount, unmount, requests, reload } = frontendFixture(t, config, async url => {
      if (url.endsWith('/api/config')) return Response.json(adminConfig(false, 'rose'))
      await pending.promise
      return status === 200 ? Response.json({ servers: [], sysConfig: { authorization: true } })
        : new Response(null, { status })
    })
    const { fetchServersAll } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
    const { getAuthVersion } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    storage.set(siteATokenKey, 'token-a')
    storage.set(siteBTokenKey, 'token-b')
    await mount('App')
    const dashboard = await mount('views/Dashboard')
    assert.deepEqual(requests.map(r => r.url), bases.map(base => base + '/api/servers'))
    const progressive = dashboard.refreshPromise
    let active = true
    const plain = fetchServersAll({ isCurrent: () => active })
    active = false
    unmount(dashboard)
    const admin = await mount(adminPath)
    assert.equal(admin.isLoggedIn, false)
    storage.set('turnstile_verified', 'verified')
    storage.set('turnstile_token', 'challenge')
    const versions = bases.map(base => getAuthVersion(base))
    const events = []
    window.addEventListener('cfsm-auth-changed', event => events.push(event.detail))
    pending.resolve()
    await Promise.all([plain, progressive])
    assert.deepEqual(events, [])
    assert.deepEqual(bases.map(base => getAuthVersion(base)), versions)
    assert.deepEqual(config.site_configs.map(site => site.authorization), [false, false])
    assert.equal(admin.isLoggedIn, false)
    assert.equal(storage.get(siteATokenKey), 'token-a')
    assert.equal(storage.get(siteBTokenKey), 'token-b')
    assert.equal(storage.get('turnstile_token'), 'challenge')
    assert.equal(storage.get('turnstile_verified'), 'verified')
    assert.equal(window.location.assign.mock.callCount(), 0)
    assert.equal(reload.mock.callCount(), 0)
  })
}

for (const slot of ['已加载', '空槽', '不可用']) {
  test(`同版本详情授权优先于晚到的旧配置，${slot}站点保留授权且可编辑完整主题`, async t => {
    const config = twoSites()
    if (slot === '空槽') config.site_configs[1] = null
    if (slot === '不可用') config.site_configs[1] = { authorization: false, config_unavailable: true }
    const pending = deferredResponse()
    const { mount } = frontendFixture(t, config, url => url.endsWith('/api/config') ? pending.promise
      : Response.json({ id: 'node', sysConfig: { authorization: true } }))
    const { fetchServerDetail } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
    const { getAuthVersion, getLastAuthSeq } = await vite.ssrLoadModule('/src/frontend/utils/http.js')
    await mount('App')
    const drawer = await mount(drawerPath, { apiIndex: 1 })
    await drawer.showDrawer()
    syncEvent(1)
    const version = getAuthVersion(bases[1])
    await fetchServerDetail('node', 1)
    const seq = getLastAuthSeq(bases[1])
    assert.equal(drawer.admin, slot === '已加载')
    pending.resolve(Response.json({
      ...adminConfig(false, 'amber'), turnstile_enabled: true,
      theme_options: { accent_color: 'amber', extension: { keep: 1 } }
    }))
    await nextTurn()
    assert.equal(getAuthVersion(bases[1]), version)
    assert.equal(getLastAuthSeq(bases[1]), seq)
    assert.equal(config.site_configs[1].authorization, true)
    assert.equal(drawer.admin, true)
    assert.equal(drawer.loginRequired, false)
    if (slot === '已加载') {
      assert.equal(drawer.open, true)
      assert.equal(drawer.draft.accent_color, 'rose')
    } else {
      assert.equal(config.site_configs[1].config_unavailable, false)
      assert.equal(config.site_configs[1].turnstile_enabled, true)
      assert.deepEqual(config.site_configs[1].theme_options.extension, { keep: 1 })
      await drawer.showDrawer()
      assert.equal(drawer.draft.accent_color, 'amber')
    }
  })
}

test('新配置撤权后旧详情不能恢复权限，空槽补齐配置也不能覆盖更新的拒绝结论', async t => {
  const config = twoSites()
  const detail = deferredResponse()
  const read = deferredResponse()
  let first = true
  const { mount } = frontendFixture(t, config, url => {
    if (url.endsWith('/api/config')) return first ? Response.json(adminConfig(false, 'blue')) : read.promise
    return first ? detail.promise : Response.json({ sysConfig: { authorization: false } })
  })
  const { fetchServerDetail } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  await mount('App')
  const drawer = await mount(drawerPath, { apiIndex: 1 })
  const older = fetchServerDetail('node', 1)
  await drawer.handleStorage({ key: siteBTokenKey, newValue: 'ping' })
  detail.resolve(Response.json({ sysConfig: { authorization: true } }))
  await older
  assert.equal(drawer.admin, false)
  assert.equal(config.site_configs[1].authorization, false)
  first = false
  config.site_configs[1] = null
  syncEvent(1)
  await fetchServerDetail('node', 1)
  read.resolve(Response.json(adminConfig(true, 'amber')))
  await nextTurn()
  assert.equal(config.site_configs[1].theme_options.accent_color, 'amber')
  assert.equal(config.site_configs[1].authorization, false)
  assert.equal(drawer.admin, false)
})

test('从 B 的详情进入后台并切换站点，强调色和壁纸跟随当前站点', async t => {
  const config = twoSites()
  const { mount, unmount, route } = frontendFixture(t, config, url => {
    if (url.includes('/api/server?')) return Response.json({ id: 'node' })
    if (url.includes('/api/history/')) return Response.json([])
    const index = url.startsWith(bases[0]) ? 0 : 1
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(true, index ? 'rose' : 'blue'), custom_bg: bases[index] + '/wall.jpg'
    })
    return Response.json({ ...adminSettings(index ? 'B' : 'A'), servers: [] })
  })
  route.name = 'Server'
  const root = await mount('App')
  const wallpaper = await mount('components/WallpaperLayer')
  const detail = await mount('views/ServerDetail')
  assert.equal(root.activeOptions.accent_color, 'rose')
  unmount(detail)
  route.name = 'Admin'
  route.query.apiIndex = '0'
  const admin = await mount(adminPath)
  const checkTheme = index => {
    assert.equal(root.activeOptions.accent_color, index ? 'rose' : 'blue')
    assert.equal(wallpaper.source, bases[index] + '/wall.jpg')
    assert.equal(admin.selectedApiIndex, index)
  }
  checkTheme(0)
  for (const index of [1, 0]) {
    admin.selectedApiIndex = index
    await admin.handleAdminApiIndexChange()
    checkTheme(index)
  }
})

for (const [cached, verificationStatus] of [[false, 401], [true, 401], [true, 200]]) {
  test(`后台从 B 切至配置 401 的 A（${cached ? '已有缓存' : '空槽'}，登录复核 ${verificationStatus}），登录页清空强调色、壁纸和页脚`, async t => {
    let reads = 0
    const { mount, route, provided } = frontendFixture(t, null, url => {
      if (url.startsWith(bases[0])) {
        if (++reads === 1 || verificationStatus === 401) return new Response(null, { status: 401 })
        return Response.json(adminConfig(false, 'blue'))
      }
      if (url.endsWith('/api/config')) return Response.json({
        ...adminConfig(true, 'rose'),
        theme_options: { accent_color: 'rose', bg_desktop_urls: '/wall-b.jpg', custom_footer_text: 'Footer B' }
      })
      return Response.json({ ...adminSettings('B'), servers: [] })
    })
    const { DEFAULT_GLASS_THEME_OPTIONS } = await vite.ssrLoadModule('/src/frontend/utils/themeOptions.js')
    route.name = 'Admin'
    const config = await startupConfig('#/admin?apiIndex=1')
    if (cached) config.site_configs[0] = {
      ...adminConfig(true, 'blue'), custom_bg: '/old-a.jpg',
      theme_options: { accent_color: 'blue', custom_footer_text: 'Old Footer A' }
    }
    const root = await mount('App', {}, config)
    const wallpaper = await mount('components/WallpaperLayer', {}, config)
    const admin = await mount(adminPath, {}, config)
    assert.equal(admin.isLoggedIn, true)
    assert.equal(root.activeOptions.accent_color, 'rose')
    assert.equal(wallpaper.source, '/wall-b.jpg')
    assert.equal(root.activeOptions.custom_footer_text, 'Footer B')
    await admin.handleApiIndexChange(0)
    await nextTurn()
    assert.equal(admin.selectedApiIndex, 0)
    assert.equal(admin.isLoggedIn, false)
    assert.equal(admin.apiSecret, '')
    assert.equal(admin.loginConfigReady, verificationStatus === 200)
    if (cached) assert.equal(config.site_configs[0].config_unavailable, true)
    else assert.equal(config.site_configs[0], null)
    assert.equal(config.site_configs[1].authorization, true)
    assert.equal(root.activeOptions.accent_color, DEFAULT_GLASS_THEME_OPTIONS.accent_color)
    assert.equal(wallpaper.source, '')
    assert.equal(root.activeOptions.custom_footer_text, '')
    const html = await renderComponent(adminPath, {}, admin, {
      appConfig: config, activeThemeOptions: provided(root).activeThemeOptions
    })
    assert.match(html, /id="login-overlay"/)
    assert.doesNotMatch(html, /Footer B|Old Footer A/)
  })
}

test('离开后重新进入 A，旧配置 401 不会使新配置失效或清掉当前主题', async t => {
  const config = twoSites()
  const old = deferredResponse()
  let firstA = true
  const { mount } = frontendFixture(t, config, url => {
    const siteA = url.startsWith(bases[0])
    if (siteA && firstA) {
      firstA = false
      return old.promise
    }
    if (url.endsWith('/api/config')) return Response.json(adminConfig(true, siteA ? 'blue' : 'rose'))
    return Response.json({ ...adminSettings(siteA ? 'A' : 'B'), servers: [] })
  })
  const root = await mount('App')
  const admin = await mount(adminPath)
  const previous = admin.handleApiIndexChange(0)
  await admin.handleApiIndexChange(1)
  await admin.handleApiIndexChange(0)
  old.resolve(new Response(null, { status: 401 }))
  await previous
  assert.equal(config.site_configs[0].config_unavailable, false)
  assert.equal(root.activeOptions.accent_color, 'blue')
  assert.equal(admin.canMutateSite, true)
  assert.equal(admin.apiSecret, 'secret-A')
})

test('当前站后台写入 401 后有效的本站主题仍用于登录页', async t => {
  const config = twoSites()
  const { mount, route, provided } = frontendFixture(t, config, (url, count, { body }) => {
    if (body?.action === 'add') return new Response(null, { status: 401 })
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(count === 1, 'rose'),
      theme_options: { accent_color: 'rose', bg_desktop_urls: '/wall-b.jpg', custom_footer_text: 'Footer B' }
    })
    return Response.json({ ...adminSettings('B'), servers: [] })
  })
  route.name = 'Admin'
  const root = await mount('App')
  const wallpaper = await mount('components/WallpaperLayer')
  const admin = await mount(adminPath)
  admin.newServerName = 'node'
  await admin.addServer()
  await nextTurn()
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.loginConfigReady, true)
  assert.equal(config.site_configs[1].config_unavailable, false)
  assert.equal(root.activeOptions.accent_color, 'rose')
  assert.equal(wallpaper.source, '/wall-b.jpg')
  const html = await renderComponent(adminPath, {}, admin, {
    appConfig: config, activeThemeOptions: provided(root).activeThemeOptions
  })
  assert.match(html, /id="login-overlay"/)
  assert.match(html, /Footer B/)
})

test('直达后台 B 后切至配置 503 的 A，新挂载的登录页脚不显示 B 的备注', async t => {
  const { mount, route, provided } = frontendFixture(t, null, url => {
    if (url.startsWith(bases[0])) return new Response(null, { status: 503 })
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(true, 'rose'), theme_options: { custom_footer_text: 'Footer B' }
    })
    return Response.json({ ...adminSettings('B'), servers: [] })
  })
  route.name = 'Admin'
  const config = await startupConfig('#/admin?apiIndex=1')
  const root = await mount('App', {}, config)
  const admin = await mount(adminPath, {}, config)
  const context = { appConfig: config, activeThemeOptions: provided(root).activeThemeOptions }
  assert.match(await renderComponent('components/Footer', {}, null, context), /Footer B/)
  await admin.handleApiIndexChange(0)
  assert.equal(config.theme_options.custom_footer_text, 'Footer B')
  assert.equal(context.activeThemeOptions.value.custom_footer_text, '')
  const html = await renderComponent(adminPath, {}, admin, context)
  assert.match(html, /id="login-overlay"/)
  assert.doesNotMatch(html, /Footer B/)
})

for (const cached of [false, true]) {
  test(`后台从 B 切换至配置 503 的 A（${cached ? '已有缓存' : '空槽'}），登录页恢复默认强调色并清除壁纸`, async t => {
    const config = twoSites()
    config.site_configs[0] = cached ? { ...adminConfig(true, 'blue'), custom_bg: '/old-a.jpg' } : null
    const { mount, route } = frontendFixture(t, config, url => {
      if (url.startsWith(bases[0])) return new Response(null, { status: 503 })
      if (url.endsWith('/api/config')) return Response.json({
        ...adminConfig(true, 'rose'), theme_options: { accent_color: 'rose', bg_desktop_urls: '/wall-b.jpg' }
      })
      return Response.json({ ...adminSettings('B'), servers: [] })
    })
    const { DEFAULT_GLASS_THEME_OPTIONS } = await vite.ssrLoadModule('/src/frontend/utils/themeOptions.js')
    route.name = 'Admin'
    const root = await mount('App')
    const wallpaper = await mount('components/WallpaperLayer')
    const admin = await mount(adminPath)
    assert.equal(root.activeOptions.accent_color, 'rose')
    assert.equal(wallpaper.source, '/wall-b.jpg')
    await admin.handleApiIndexChange(0)
    assert.equal(admin.selectedApiIndex, 0)
    assert.equal(admin.isLoggedIn, false)
    assert.equal(root.activeOptions.accent_color, DEFAULT_GLASS_THEME_OPTIONS.accent_color)
    assert.equal(wallpaper.source, '')
  })
}

test('直达后台 B 后返回首页按需加载 A 的完整配置，仅首次请求、同步主题和抽屉权限', async t => {
  const pending = deferredResponse()
  const { mount, unmount, requests, route } = frontendFixture(t, null, url => {
    if (url.endsWith('/api/config')) return url.startsWith(bases[0]) ? pending.promise : Response.json(adminConfig(true, 'rose'))
    if (url.endsWith('/api/servers')) return Response.json({ servers: [], sysConfig: { show_price: false, authorization: true } })
    return Response.json({ ...adminSettings('B'), servers: [] })
  })
  route.name = 'Admin'
  const config = await startupConfig('#/admin?apiIndex=1')
  const root = await mount('App', {}, config)
  const wallpaper = await mount('components/WallpaperLayer', {}, config)
  const admin = await mount(adminPath, {}, config)
  assert.equal(config.site_configs[0], null)
  assert.ok(requests.every(r => r.url.startsWith(bases[1])))
  const siteB = structuredClone(config.site_configs[1])
  unmount(admin)
  route.name = 'Dashboard'
  delete route.query.apiIndex
  const drawer = await mount(drawerPath, {}, config)
  const dashboard = await mount('views/Dashboard', {}, config)
  const reads = () => requests.filter(r => r.url === bases[0] + '/api/config')
  assert.equal(reads().length, 1)
  assert.equal(reads()[0].credentials, 'include')
  assert.equal(drawer.admin, false)
  const options = { accent_color: 'blue', bg_desktop_urls: bases[0] + '/wall.jpg', extension: { owner: 'A' } }
  pending.resolve(Response.json({
    ...adminConfig(true, 'blue'), site_title: 'Site A', frontend_ws_timeout_minutes: '4', theme_options: options
  }))
  await nextTurn()
  assert.equal(config.site_configs[0].authorization, true)
  assert.deepEqual(config.site_configs[0].theme_options, options)
  assert.deepEqual(config.site_configs[1], siteB)
  assert.equal(root.activeOptions.accent_color, 'blue')
  assert.equal(wallpaper.source, options.bg_desktop_urls)
  assert.equal(dashboard.sysConfig.site_title, 'Site A')
  assert.equal(dashboard.sysConfig.frontend_ws_timeout_minutes, 4)
  assert.deepEqual(dashboard.sysConfig.theme_options, options)
  assert.equal(drawer.admin, true)
  assert.match(await renderComponent(drawerPath, {}, drawer), /theme-config-btn/)
  await drawer.showDrawer()
  assert.equal(drawer.draft.accent_color, 'blue')
  drawer.cancel()
  unmount(dashboard)
  await mount('views/Dashboard', {}, config)
  assert.equal(reads().length, 1)
  assert.equal(requests.filter(r => r.url.endsWith('/api/servers')).length, 4)
})

for (const first of ['首页请求', '跨标签页复核']) {
  test(`从后台 B 返回首页补齐 A 时跨标签页登录，${first}先返回也能同步配置且不覆盖预览`, async t => {
    const initial = deferredResponse()
    const login = deferredResponse()
    let reads = 0
    const { mount, unmount, route, sockets } = frontendFixture(t, null, url => {
      if (url === bases[0] + '/api/config') return (++reads === 1 ? initial : login).promise
      if (url === bases[1] + '/api/config') return Response.json(adminConfig(true, 'rose'))
      if (url.endsWith('/api/servers')) return Response.json({
        servers: [{ id: 'node' }], sysConfig: { show_price: false, authorization: true }
      })
      return Response.json({ ...adminSettings('B'), servers: [] })
    })
    route.name = 'Admin'
    const config = await startupConfig('#/admin?apiIndex=1')
    const root = await mount('App', {}, config)
    const wallpaper = await mount('components/WallpaperLayer', {}, config)
    const admin = await mount(adminPath, {}, config)
    assert.equal(config.site_configs[0], null)
    assert.equal(root.activeOptions.accent_color, 'rose')
    unmount(admin)
    route.name = 'Dashboard'
    delete route.query.apiIndex
    const drawer = await mount(drawerPath, {}, config)
    const page = await mount('views/Dashboard', {}, config)
    assert.equal(reads, 1)
    assert.equal(drawer.admin, false)
    storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[0], action: 'login' }))
    assert.equal(reads, 2)
    const stale = () => initial.resolve(Response.json(adminConfig(false, 'amber')))
    if (first === '首页请求') {
      stale()
      await nextTurn()
      assert.equal(config.site_configs[0], null)
      assert.equal(drawer.admin, false)
    }
    const options = { accent_color: 'blue', bg_desktop_urls: '/wall-a.jpg', extension: { owner: 'A' } }
    login.resolve(Response.json({
      ...adminConfig(true, 'blue'), site_title: 'Site A', theme_options: options, frontend_ws_timeout_minutes: '4'
    }))
    await nextTurn()
    assert.equal(drawer.admin, true)
    assert.equal(config.site_configs[0].authorization, true)
    assert.equal(root.activeOptions.accent_color, 'blue')
    assert.equal(wallpaper.source, '/wall-a.jpg')
    assert.equal(page.sysConfig.site_title, 'Site A')
    assert.deepEqual(page.sysConfig.theme_options, options)
    assert.equal(page.sysConfig.frontend_ws_timeout_minutes, 4)
    await drawer.showDrawer()
    drawer.draft.accent_color = 'emerald'
    drawer.draft.bg_desktop_urls = '/preview.jpg'
    if (first === '跨标签页复核') stale()
    await nextTurn()
    assert.equal(reads, 2)
    assert.equal(drawer.open, true)
    assert.equal(page.sysConfig.theme_options.accent_color, 'emerald')
    assert.equal(root.activeOptions.accent_color, 'emerald')
    assert.equal(wallpaper.source, '/preview.jpg')
    assert.equal(page.sysConfig.frontend_ws_timeout_minutes, 4)
    assert.deepEqual(config.site_configs[0].theme_options, options)
    assert.equal(config.site_configs[1].theme_options.accent_color, 'rose')
    const active = sockets.filter(socket => !socket.closed)
    assert.equal(active.length, 2)
    const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
    active.find(socket => new URL(socket.url).hostname === 'a.example').dispatchEvent(new Event('open'))
    assert.deepEqual(timer.mock.calls.map(call => call.arguments[1]), [240000])
    timer.mock.restore()
  })
}

test('首页卸载后抽屉才补齐首站配置，不向当前页面发布主题', async t => {
  const config = twoSites()
  config.site_configs[0] = null
  const initial = deferredResponse()
  const login = deferredResponse()
  const { mount, unmount } = frontendFixture(t, config, (url, count) =>
    url.endsWith('/api/config') ? (count === 1 ? initial : login).promise : Response.json({ servers: [], sysConfig: { show_price: false } }))
  await mount('App')
  await mount(drawerPath)
  const page = await mount('views/Dashboard')
  syncEvent(0)
  initial.resolve(Response.json(adminConfig(false, 'amber')))
  await nextTurn()
  unmount(page)
  const changes = t.mock.fn()
  window.addEventListener('theme-options-changed', changes)
  login.resolve(Response.json({ ...adminConfig(true, 'blue'), site_title: 'Site A' }))
  await nextTurn()
  assert.equal(config.site_configs[0].site_title, 'Site A')
  assert.notEqual(page.sysConfig.site_title, 'Site A')
  assert.equal(changes.mock.callCount(), 0)
})

for (const leave of ['卸载', '退出']) {
  test(`首页补齐首站配置期间${leave}，旧响应不能恢复授权或发布旧主题`, async t => {
    const config = twoSites()
    config.site_configs[0] = null
    const pending = deferredResponse()
    const { mount, unmount } = frontendFixture(t, config, url => url.endsWith('/api/config')
      ? pending.promise : Response.json({ servers: [], sysConfig: { show_price: false } }))
    await mount('App')
    const page = await mount('views/Dashboard')
    const changes = []
    window.addEventListener('theme-options-changed', event => changes.push(event.detail.accent_color))
    if (leave === '卸载') unmount(page)
    else storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[0], action: 'logout' }))
    pending.resolve(Response.json(adminConfig(true, 'amber')))
    await nextTurn()
    assert.equal(config.site_configs[0], null)
    assert.ok(!changes.includes('amber'))
    if (leave === '卸载') assert.deepEqual(changes, [])
  })
}

for (const status of [200, 401]) {
  test(`同站新增服务器后，较早的缓存刷新 ${status} 不覆盖列表或提示、不清理凭据`, async t => {
    const config = twoSites()
    const refresh = deferredResponse()
    let added = false
    const { mount, requests } = frontendFixture(t, config, (url, count, { body }) => {
      if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'blue'))
      if (body.action === 'get_settings') return Response.json(adminSettings('B'))
      if (body.refresh) return refresh.promise
      if (body.action === 'add') {
        added = true
        return Response.json({ success: true })
      }
      return Response.json({ servers: added ? [{ id: 'new', server_group: 'new-group' }] : [] })
    })
    storage.set(siteBTokenKey, 'token-b')
    await mount('App')
    const admin = await mount(adminPath)
    const previous = admin.refreshServersCache()
    assert.equal(requests.at(-1).body.refresh, true)
    admin.newServerName = 'new'
    await admin.addServer()
    await nextTurn()
    assert.equal(requests.at(-1).body.action, 'list')
    assert.equal(admin.servers[0].id, 'new')
    const message = admin.alertMessage
    refresh.resolve(status === 200 ? Response.json({ servers: [{ id: 'old' }] }) : new Response(null, { status }))
    await previous
    assert.deepEqual(admin.servers.map(s => s.id), ['new'])
    assert.deepEqual(admin.groups, ['new-group'])
    assert.equal(admin.alertMessage, message)
    assert.notEqual(admin.alertMessage, admin.trans.cacheCleared)
    assert.equal(admin.cacheRefreshing, false)
    assert.equal(admin.canMutateSite, true)
    assert.equal(storage.get(siteBTokenKey), 'token-b')
    assert.equal(window.location.assign.mock.callCount(), 0)
  })
}

test('B 的排序请求迟到不会清掉 A 正在拖动的服务器', async t => {
  const previous = deferredResponse()
  const { mount, requests, route } = frontendFixture(t, twoSites(), (url, count, { body }) => {
    const name = url.startsWith(bases[0]) ? 'A' : 'B'
    if (url.endsWith('/api/config')) return Response.json(adminConfig(true, 'rose'))
    if (body.action === 'save_order' && name === 'B') return previous.promise
    return Response.json({ ...adminSettings(name), servers: [{ id: name + '1' }, { id: name + '2' }] })
  })
  const admin = await mount(adminPath)
  document.querySelectorAll = () => admin.servers.map(s => ({ dataset: { serverId: s.id } }))
  admin.handleDragStart({}, 'B1')
  const drop = admin.handleDrop({}, 'B2')
  route.query.apiIndex = '0'
  await nextTurn()
  admin.handleDragStart({}, 'A2')
  previous.resolve(Response.json({ success: true }))
  await drop
  await admin.handleDrop({}, 'A1')
  const writes = requests.filter(r => r.body?.action === 'save_order')
  assert.deepEqual(writes.map(r => [r.url, r.body.orders]), [
    [bases[1] + '/admin/api', ['B2', 'B1']], [bases[0] + '/admin/api', ['A2', 'A1']]
  ])
})

test('GitHub 版本请求悬挂不阻塞后台写入，切站后返回的版本也不覆盖当前站', async t => {
  const release = deferredResponse()
  const { mount, route, requests } = frontendFixture(t, twoSites(), (url, count, { body }) => {
    if (url.startsWith('https://api.github.com/')) return release.promise
    if (url.endsWith('/api/config')) return Response.json({
      ...adminConfig(true, 'blue'), last_agent_version: url.startsWith(bases[0]) ? 'v2.0' : undefined
    })
    if (body.action === 'get_settings') return Response.json(adminSettings('admin'))
    return Response.json({ servers: [], success: true })
  })
  const admin = await mount(adminPath)
  assert.ok(requests.some(r => r.url.startsWith('https://api.github.com/')))
  assert.equal(admin.siteSettingsLoaded, true)
  assert.equal(admin.adminSiteLoading, false)
  assert.equal(admin.canMutateSite, true)
  admin.newServerName = 'usable'
  await admin.addServer()
  assert.equal(requests.filter(r => r.body?.action === 'add').length, 1)
  route.query.apiIndex = '0'
  await nextTurn()
  assert.equal(admin.latestAgentVersion, 'v2.0')
  release.resolve(Response.json({ tag_name: 'v1.0' }))
  await nextTurn()
  assert.equal(admin.latestAgentVersion, 'v2.0')
})

async function resumeTimedOutDashboard(t) {
  const sites = [...bases, 'https://c.example']
  const pending = sites.map(deferredResponse)
  const { initConfig } = await vite.ssrLoadModule('/src/frontend/utils/config.js')
  const configure = async urls => {
    document.querySelector = selector => selector === 'meta[name="apiBase"]' ? { content: urls.join(',') } : null
    await initConfig()
  }
  t.after(() => configure(bases))
  const list = (servers, latestReportUpdates = []) => Response.json({
    servers, latestReportUpdates, sysConfig: { authorization: true, show_price: false }
  })
  const { mount, requests, sockets, visibility } = frontendFixture(t, {
    site_configs: [{ frontend_ws_timeout_minutes: 4 }, {}, {}]
  }, (url, count) => {
    const index = sites.indexOf(new URL(url).origin)
    return count <= sites.length ? list([{ id: 'old-' + 'abc'[index] }]) : pending[index].promise
  })
  await configure(sites)
  await mount('App')
  const page = await mount('views/Dashboard')
  const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
  for (const socket of sockets) socket.dispatchEvent(new Event('open'))
  timer.mock.calls[0].arguments[0]()
  timer.mock.restore()
  assert.equal(page.showLiveTimeoutModal, true)
  visibility(true)
  visibility(false)
  assert.equal(requests.length, 6)
  const arrive = async (index, servers, updates) => {
    pending[index].resolve(list(servers, updates))
    await nextTurn()
  }
  return { page, arrive, requests, sockets, visibility }
}

test('首页提前重连后，中间和最终快照均保留实时更新且缓存样本只回放一次', async t => {
  const { page, sockets, arrive } = await resumeTimedOutDashboard(t)
  const ts = Date.now()
  const sample = (serverId, cpu) => ({ serverId, samples: [{ ts, data: { cpu } }] })
  await arrive(1, [{ id: 'b', cpu: 10 }], [sample('b', 11)])
  const b = () => page.servers.find(server => server.id === 'b')
  const live = sockets[3]
  live.dispatchEvent(new Event('open'))
  live.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'batchUpdate', updates: [sample('b', 80)] })
  }))
  page.runDashboardTick()
  assert.equal(b().cpu, 80)
  await arrive(2, [{ id: 'c', cpu: 20 }], [sample('c', 21)])
  assert.equal(b().cpu, 80)
  page.runDashboardTick()
  assert.equal(b().cpu, 80)
  assert.equal(page.servers.find(server => server.id === 'c').cpu, 21)
  await arrive(0, [{ id: 'a', cpu: 30 }], [sample('a', 31)])
  assert.equal(b().cpu, 80)
  assert.equal(page.playbackBuffers.has('1:b'), false)
  page.runDashboardTick()
  assert.equal(b().cpu, 80)
  assert.equal(page.servers.find(server => server.id === 'a').cpu, 31)
  assert.equal(sockets.length, 5)
  assert.ok(!live.closed)
})

test('首页所有站点尚未返回时点继续，只按本轮返回的节点逐站订阅，空列表移除旧卡片', async t => {
  const { page, sockets, arrive } = await resumeTimedOutDashboard(t)
  page.continueLiveConnection()
  assert.equal(sockets.length, 3)
  await arrive(1, [{ id: 'new-b' }])
  assert.equal(sockets.length, 4)
  sockets[3].dispatchEvent(new Event('open'))
  assert.equal(sockets[3].url, sockets[1].url)
  assert.deepEqual(sockets[3].subscription.ids, ['new-b'])
  assert.deepEqual(page.servers.map(s => s.id).sort(), ['new-b', 'old-a', 'old-c'])
  await arrive(2, [])
  assert.equal(sockets.length, 4)
  assert.deepEqual(page.servers.map(s => s.id).sort(), ['new-b', 'old-a'])
  await arrive(0, [{ id: 'new-a' }])
  assert.equal(sockets.length, 5)
  sockets[4].dispatchEvent(new Event('open'))
  assert.deepEqual(sockets[4].subscription.ids, ['new-a'])
  assert.ok(!sockets[3].closed)
})

test('首页等待慢站时再次隐藏和显示，已返回站点立即重连并复用本轮 HTTP 请求', async t => {
  const { sockets, requests, visibility, arrive } = await resumeTimedOutDashboard(t)
  await arrive(1, [{ id: 'new-b' }])
  assert.equal(sockets.length, 4)
  visibility(true)
  assert.ok(sockets[3].closed)
  visibility(false)
  await nextTurn()
  assert.equal(sockets.length, 5)
  sockets[4].dispatchEvent(new Event('open'))
  assert.equal(sockets[4].url, sockets[1].url)
  assert.deepEqual(sockets[4].subscription.ids, ['new-b'])
  await arrive(2, [])
  await arrive(0, [{ id: 'new-a' }])
  assert.equal(requests.length, 6)
  assert.equal(sockets.length, 5)
  assert.ok(!sockets[4].closed)
})

for (const revoke of [false, true]) {
  test(`首站超时后恢复可见，B 先返回立即订阅新节点，${revoke ? '退出 B 后点继续只订阅 A' : '等待 A 时保留旧卡片且不重复连接 B'}`, async t => {
    const pendingA = deferredResponse()
    const config = twoSites()
    config.site_configs[0].frontend_ws_timeout_minutes = 4
    const list = (id, authorization) => Response.json({
      servers: [{ id, name: id }], sysConfig: { authorization, show_price: false }
    })
    const { mount, sockets, visibility, requests } = frontendFixture(t, config, (url, count) => {
      if (url.startsWith(bases[0])) return count <= 2 ? list('old-a', false) : pendingA.promise
      return list(count <= 2 ? 'old-b' : 'hidden-b', true)
    })
    await mount('App')
    const page = await mount('views/Dashboard')
    const [a, b] = sockets
    const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
    a.dispatchEvent(new Event('open'))
    b.dispatchEvent(new Event('open'))
    timer.mock.calls[0].arguments[0]()
    timer.mock.restore()
    assert.equal(page.showLiveTimeoutModal, true)
    assert.ok(a.closed && !b.closed)
    visibility(true)
    assert.equal(b.closed, true)
    visibility(false)
    await nextTurn()
    const active = () => sockets.filter(socket => !socket.closed)
    assert.equal(requests.length, 4)
    assert.equal(page.showLiveTimeoutModal, true)
    assert.ok(page.servers.some(server => server.id === 'old-a'))
    assert.deepEqual(active().map(socket => socket.url), [b.url])
    const recovered = sockets[2]
    recovered.dispatchEvent(new Event('open'))
    assert.deepEqual(recovered.subscription.ids, ['hidden-b'])
    if (revoke) {
      const updates = [{ serverId: 'hidden-b', samples: [{ ts: Date.now(), data: { cpu: 42 } }] }]
      recovered.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'batchUpdate', updates }) }))
      assert.ok(page.playbackBuffers.has('1:hidden-b'))
      storageEvent('cfsm_auth_sync', JSON.stringify({ baseUrl: bases[1], action: 'logout' }))
      assert.ok(recovered.closed)
      assert.equal(active().length, 0)
      assert.equal(page.playbackBuffers.has('1:hidden-b'), false)
      page.continueLiveConnection()
      assert.equal(page.showLiveTimeoutModal, false)
      assert.ok(active().every(socket => socket.url === a.url))
    }
    pendingA.resolve(list('public-a', false))
    await nextTurn()
    assert.equal(sockets.filter(socket => socket.url === b.url).length, 2)
    assert.deepEqual(active().map(socket => socket.url), [revoke ? a.url : b.url])
    if (revoke) {
      assert.deepEqual(page.servers.map(server => server.id), ['public-a'])
      active()[0].dispatchEvent(new Event('open'))
      assert.deepEqual(active()[0].subscription.ids, ['public-a'])
    } else {
      assert.equal(page.showLiveTimeoutModal, true)
      assert.equal(sockets.length, 3)
      assert.equal(active()[0], recovered)
      assert.ok(page.servers.some(server => server.id === 'public-a'))
    }
  })
}

test('首站超时弹窗保留期间隐藏再显示，仅自动重连未超时的站点', async t => {
  const { mount, visibility, sockets } = frontendFixture(t, {
    site_configs: [{ frontend_ws_timeout_minutes: 4 }, null]
  }, url => Response.json({ servers: [{ id: new URL(url).hostname }], sysConfig: { show_price: false } }))
  const page = await mount('views/Dashboard')
  const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
  const [a, b] = sockets
  a.dispatchEvent(new Event('open'))
  b.dispatchEvent(new Event('open'))
  assert.equal(timer.mock.callCount(), 1)
  timer.mock.calls[0].arguments[0]()
  timer.mock.restore()
  assert.equal(page.showLiveTimeoutModal, true)
  assert.ok(a.closed && !b.closed)
  visibility(true)
  assert.equal(b.closed, true)
  visibility(false)
  await nextTurn()
  assert.equal(page.showLiveTimeoutModal, true)
  assert.equal(sockets.length, 3)
  const recovered = sockets[2]
  assert.equal(recovered.url, b.url)
  recovered.dispatchEvent(new Event('open'))
  assert.ok(!recovered.closed)
  page.continueLiveConnection()
  assert.equal(page.showLiveTimeoutModal, false)
  assert.deepEqual(sockets.slice(2).map(socket => socket.url), [b.url, a.url])
  assert.ok(!recovered.closed)
  page.closeLiveConnection()
  assert.ok(sockets.every(socket => socket.closed))
})

test('已打开的后台主动复核收到拒绝时清除密钥，复用本次配置显示登录表单', async t => {
  const { mount, requests } = frontendFixture(t, twoSites(), (url, count) => {
    if (url.endsWith('/api/config')) return Response.json(adminConfig(count === 1, 'blue'))
    return Response.json({ ...adminSettings('B'), servers: [{ id: 'private' }] })
  })
  await mount('App')
  const admin = await mount(adminPath)
  assert.equal(admin.apiSecret, 'secret-B')
  assert.equal(admin.canMutateSite, true)
  await admin.initAdmin()
  assert.equal(admin.isLoggedIn, false)
  assert.equal(admin.apiSecret, '')
  assert.deepEqual(admin.servers, [])
  assert.equal(admin.canMutateSite, false)
  assert.equal(admin.adminSiteLoading, false)
  assert.equal(admin.loginConfigReady, true)
  assert.equal(requests.filter(r => r.url.endsWith('/api/config')).length, 2)
})

test('配置 API 地址时空列表跳转哈希后台，开启价格后恢复可见不重复加载汇率', async t => {
  const { mount, requests, visibility } = frontendFixture(t, {}, url =>
    url.endsWith('/api/servers')
      ? Response.json({ servers: [], sysConfig: { show_price: true } })
      : Response.json({ rates: { USD: 0.14 } }))
  document.querySelector = () => ({ content: bases.join(',') })
  const { initConfig } = await vite.ssrLoadModule('/src/frontend/utils/config.js')
  await initConfig()
  const page = await mount('views/Dashboard')
  assert.equal(page.adminHref, '/#/admin')
  assert.equal(page.servers.length, 0)
  assert.equal(page.exchangeRateSource, 'network')
  storage.clear()
  visibility(true)
  visibility(false)
  await nextTurn()
  assert.equal(requests.filter(r => r.url.endsWith('/api/servers')).length, 4)
  assert.equal(requests.filter(r => !r.url.endsWith('/api/servers')).length, 1)
})
