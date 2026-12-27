import assert from 'node:assert/strict'
import test from 'node:test'

import { createServer } from 'vite'

class FakeWebSocket {
  static instances = []

  constructor(url) {
    this.url = url
    this.listeners = new Map()
    this.sent = []
    this.closeCalls = []
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(handler)
  }

  emit(type, event = {}) {
    for (const handler of this.listeners.get(type) || []) handler(event)
  }

  send(message) {
    this.sent.push(message)
  }

  close(code, reason = '') {
    this.closeCalls.push({ code, reason })
    this.emit('close', { code, reason })
  }
}

test('frontend WebSocket closes at its lifetime limit without reconnecting', async () => {
  const vite = await createServer({
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true }
  })
  const { createLiveSocket, normalizeLiveSocketTimeoutMinutes } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const originalWindow = globalThis.window
  const originalLocalStorage = globalThis.localStorage
  const originalWebSocket = globalThis.WebSocket
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout

  globalThis.window = {
    location: {
      origin: 'https://example.com',
      protocol: 'https:',
      host: 'example.com'
    }
  }
  globalThis.localStorage = { getItem: () => '' }
  globalThis.WebSocket = FakeWebSocket
  const timers = []
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearTimeout = timer => {
    if (timer) timer.cleared = true
  }
  FakeWebSocket.instances = []

  let liveSocket = null
  let unlimitedSocket = null
  try {
    assert.equal(vite.config.server.port, 5180, '本地 Vite 开发端口')
    const statuses = []
    const timeouts = []
    liveSocket = createLiveSocket('all', {
      timeoutMinutes: 1,
      onStatus: status => statuses.push(status),
      onTimeout: timeout => timeouts.push(timeout)
    }, 0, ['server-1'])

    const socket = FakeWebSocket.instances[0]
    socket.emit('open')
    assert.equal(timers.length, 1)
    assert.equal(timers[0].delay, 60 * 1000)
    timers[0].callback()

    assert.deepEqual(socket.closeCalls, [{
      code: 1000,
      reason: 'connection lifetime exceeded'
    }])
    assert.equal(FakeWebSocket.instances.length, 1)
    assert.equal(liveSocket.isConnected, false)
    assert.deepEqual(timeouts, [{ durationMs: 60 * 1000 }])
    assert.deepEqual(statuses.at(-1), {
      connected: false,
      reason: 'connection lifetime exceeded'
    })

    unlimitedSocket = createLiveSocket('all')
    const unlimitedWebSocket = FakeWebSocket.instances[1]
    unlimitedWebSocket.emit('open')
    assert.equal(timers.length, 1)
    assert.deepEqual(unlimitedWebSocket.closeCalls, [])
    assert.equal(normalizeLiveSocketTimeoutMinutes(0), 0)
    assert.equal(normalizeLiveSocketTimeoutMinutes(20), 20)
    assert.equal(normalizeLiveSocketTimeoutMinutes(-1), 0)
    assert.equal(normalizeLiveSocketTimeoutMinutes(1441), 0)
  } finally {
    liveSocket?.close()
    unlimitedSocket?.close()
    globalThis.window = originalWindow
    globalThis.localStorage = originalLocalStorage
    globalThis.WebSocket = originalWebSocket
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
    await vite.close()
  }
})

test('指数退避期间手动关闭会撤销唯一计时器，过期回调不能重开连接', async () => {
  const vite = await createServer({
    configFile: false, logLevel: 'silent', optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false }
  })
  const { createLiveSocket } = await vite.ssrLoadModule('/src/frontend/utils/api.js')
  const { TIME } = await vite.ssrLoadModule('/src/frontend/utils/constants.js')
  const { window, WebSocket, setTimeout, clearTimeout } = globalThis
  const timers = []
  FakeWebSocket.instances = []
  globalThis.window = { location: new URL('https://example.com/') }
  globalThis.WebSocket = FakeWebSocket
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearTimeout = timer => { timer.cleared = true }
  let client
  try {
    client = createLiveSocket('all')
    FakeWebSocket.instances[0].emit('close')
    assert.deepEqual(timers.map(t => t.delay), [TIME.RECONNECT_INITIAL_DELAY_MS])
    timers[0].callback()
    assert.equal(FakeWebSocket.instances.length, 2)
    FakeWebSocket.instances[1].emit('close')
    assert.equal(timers.length, 2)
    assert.equal(timers[1].delay, 2 * TIME.RECONNECT_INITIAL_DELAY_MS)
    client.close()
    assert.equal(timers[1].cleared, true)
    // 即使清除前已进入任务队列，旧回调仍不能绕过手动关闭。
    for (const timer of timers) timer.callback()
    assert.equal(FakeWebSocket.instances.length, 2)
    assert.equal(timers.length, 2)
    client.reconnect()
    assert.equal(FakeWebSocket.instances.length, 3)
    FakeWebSocket.instances[2].emit('close')
    assert.equal(timers[2].delay, TIME.RECONNECT_INITIAL_DELAY_MS)
    timers[1].callback()
    assert.equal(FakeWebSocket.instances.length, 3)
    client.close()
    assert.equal(timers[2].cleared, true)
    timers[2].callback()
    assert.equal(FakeWebSocket.instances.length, 3)
  } finally {
    client?.close()
    Object.assign(globalThis, { window, WebSocket, setTimeout, clearTimeout })
    await vite.close()
  }
})
