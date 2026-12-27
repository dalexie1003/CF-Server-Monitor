import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createRenderer, ssrContextKey } from 'vue'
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
    plugins: [vue()],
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
  for (const [value, expected] of [[null, neutral], [false, neutral], [-1, neutral], ['bad', neutral], [0, green],
    [79.99, green], [80, yellow], [179.99, yellow], [180, red]]) {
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
  const apps = [], requests = [], sockets = []
  const session = new Map()
  const globals = ['window', 'document', 'requestAnimationFrame', 'fetch', 'WebSocket', 'sessionStorage']
  const descriptors = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  t.after(() => {
    for (const app of apps.reverse()) app.unmount()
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
    location: { ...window.location, reload }, innerWidth: 1200, __APP_API_BASES__: bases,
    setTimeout, clearTimeout, getComputedStyle: () => ({ getPropertyValue: () => '' })
  }
  globalThis.document = Object.assign(new EventTarget(), {
    hidden: false, body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }
  })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value)
  } })
  globalThis.requestAnimationFrame = callback => callback()
  globalThis.fetch = async (url, options) => {
    requests.push({ url, method: options.method, body: options.body && JSON.parse(options.body) })
    return respond(url, requests.length)
  }
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) { super(); this.url = url; sockets.push(this) }
    send(payload) { this.subscription = JSON.parse(payload) }
    close() { this.closed = true }
  }
  const { createApp } = createRenderer({ createComment: () => ({}), insert() {}, remove() {} })
  const mount = async (path, props) => {
    const { default: component } = await vite.ssrLoadModule('/src/frontend/' + path + '.vue')
    const app = createApp({ ...component, render: () => null }, props)
    app.provide(ssrContextKey, {})
    app.provide(routeLocationKey, { params: { id: 'node' }, query: { apiIndex: '1' } })
    app.provide(routerKey, {})
    app.provide('appConfig', config)
    const state = app.mount({}).$.setupState
    apps.push(app)
    await nextTurn()
    return state
  }
  const visibility = hidden => {
    document.hidden = hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }
  return { mount, requests, sockets, reload, visibility }
}

test('多站各自订阅、限时，隐藏价格不查汇率，访客偏好保存后即时生效', async t => {
  const { mount, requests, sockets, visibility } = frontendFixture(t, {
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
  await drawer.showDrawer()
  drawer.draft.desktop_default_view = 'compact'
  drawer.draft.default_currency = 'USD'
  await drawer.save()
  assert.equal(page.currentView, 'compact')
  assert.equal(page.financeCurrency, 'USD')
  visibility(true)
  assert.ok(sockets.every(socket => socket.closed))
  assert.deepEqual(requests.map(r => r.url), bases.map(base => base + '/api/servers'))
})

test('详情抽屉只读写选中站点，站点零同步全局配置', async t => {
  const config = { theme_options: { accent_color: 'blue' }, site_configs: [
    { theme_options: { accent_color: 'blue' } },
    { theme_options: { accent_color: 'rose', plugin: { version: 2 } } }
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
  const { mount, reload } = frontendFixture(t, { turnstile_enabled: true, site_configs: [{}, {}] }, url =>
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
