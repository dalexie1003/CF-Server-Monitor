import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) || null,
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

test('延迟色块按同一时段的丢包率着色，最新值和摘要只用最新一对读数', async t => {
  const vite = await createServer({
    configFile: false, logLevel: 'error', optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false }
  })
  t.after(() => vite.close())
  const { useServerCardData, getPingColor } = await vite.ssrLoadModule('/src/frontend/composables/useServerCardData.js')
  const green = 'var(--accent-green)'
  const yellow = 'var(--accent-yellow)'
  const red = 'var(--accent-red)'
  const neutral = 'rgba(255, 255, 255, 0.08)'
  const samples = [
    [0, 0, green], [199.99, undefined, green], ['199', '0', green],
    [200, 0, yellow], [999, undefined, yellow], [10, 0.01, yellow], [300, '4.99', yellow],
    [10, 5, red], [500, 100, red], [null, 0, red], [null, undefined, red],
    [undefined, undefined, neutral], [null, null, neutral], [false, 100, neutral], [300, false, neutral],
    [12, 0, green]
  ]
  const history = {
    ping: samples.map(([ct], i) => ({ ts: i + 1, ct })),
    loss: samples.map(([, ct], i) => ({ ts: i + 1, ct })).reverse()
  }
  for (const [ping, loss, color] of samples) {
    assert.equal(getPingColor(ping, loss), color, `ping=${ping}, loss=${loss}`)
    const card = useServerCardData({
      server: { ...(color === neutral ? {} : history), ping_ct: ping, loss_ct: loss },
      sysConfig: { show_three_net_details: true }
    })
    assert.equal(card.latencySummary.value.color, color === neutral ? 'var(--text-muted)' : color)
    if (color === neutral) continue
    const row = card.threeNetDetails.value[0]
    assert.equal(getPingColor(row.latestPing, row.latestLoss), color)
    assert.deepEqual(row.points.map(point => point.pingColor), samples.map(([, , expected]) => expected))
  }
})

test('server card distinguishes no samples from a failed probe', async () => {
  const vite = await createServer({
    configFile: false,
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true }
  })

  try {
    const { useServerCardData } = await vite.ssrLoadModule('/src/frontend/composables/useServerCardData.js')
    const { setLanguage } = await vite.ssrLoadModule('/src/frontend/utils/i18n.js')
    const makeCard = server => useServerCardData({
      server: {
        id: 'server-1',
        name: 'Test server',
        ping: [],
        loss: [],
        ...server
      },
      sysConfig: {
        show_three_net_details: true,
        latency_window: { points: 3, hours: 1 }
      }
    })

    const noSample = makeCard({ ping_ct: null, loss_ct: null })
    assert.equal(noSample.threeNetDetails.value[0].latestPing, null)
    assert.equal(noSample.formatPingValue(null, null), 'No samples')
    assert.equal(noSample.formatLossValue(null), 'No samples')
    assert.equal(noSample.getPingColor(null, null), 'rgba(255, 255, 255, 0.08)')

    const failedProbe = makeCard({ ping_ct: null, loss_ct: 100 })
    assert.equal(failedProbe.formatPingValue(null, 100), 'TIMEOUT')
    assert.equal(failedProbe.formatLossValue(100), '100%')
    assert.equal(failedProbe.getPingColor(null, 100), 'var(--accent-red)')

    const zeroLoss = makeCard({ ping_ct: 42, loss_ct: 0 })
    assert.equal(zeroLoss.formatPingValue(42, 0), '42ms')
    assert.equal(zeroLoss.formatLossValue(0), '0%')
    assert.equal(zeroLoss.getLossColor(0), 'var(--accent-green)')

    const emptyBucket = makeCard({
      ping_ct: 42,
      loss_ct: 0,
      ping: [{ ts: 1, ct: null }],
      loss: [{ ts: 1, ct: null }]
    })
    assert.match(emptyBucket.threeNetDetails.value[0].points[0].pingTooltip, /No samples/)
    assert.doesNotMatch(emptyBucket.threeNetDetails.value[0].points[0].pingTooltip, /Offline/)
    assert.equal(emptyBucket.threeNetDetails.value[0].points[0].pingColor, 'rgba(255, 255, 255, 0.08)')

    for (const [lang, text] of [['zh', '无样本'], ['zh-TW', '無樣本'], ['ja', 'サンプルなし']]) {
      assert.equal(await setLanguage(lang), true)
      assert.equal(noSample.formatPingValue(null, null), text)
      assert.equal(noSample.formatLossValue(null), text)
    }
    await setLanguage('en')
  } finally {
    await vite.close()
  }
})
