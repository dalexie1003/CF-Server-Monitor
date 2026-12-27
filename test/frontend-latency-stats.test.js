import test from 'node:test'
import assert from 'node:assert/strict'
import { PING_LINE_DEFS, computeLatencySummary } from '../src/frontend/utils/latencyStats.js'

const empty = { lines: [], hasPingData: false, hasLossData: false }

test('八条探针按图表顺序映射字段、配置名和默认标签', () => {
  const keys = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4']
  const labels = ['CT', 'CU', 'CM', 'BGP', 'Node 1', 'Node 2', 'Node 3', 'Node 4']
  assert.deepEqual(PING_LINE_DEFS.map(def => def.key), keys)
  PING_LINE_DEFS.forEach((def, index) => {
    const key = keys[index]
    assert.equal(def.datasetIndex, index)
    assert.equal(def.field, 'ping_' + key)
    assert.equal(def.lossField, 'loss_' + key)
    assert.equal(def.configNameKey, (index < 4 ? 'custom_' : '') + key + '_name')
    assert.equal(def.defaultLabel, labels[index])
    assert.equal(def.className, 'ping-' + key.replace('_', '-'))
  })
})

test('多线路独立统计，均值保留一位小数，极值保留精度，实时值不重复参与统计', () => {
  const rows = [
    { ping_ct: 12.37, loss_ct: 0, ping_node_2: 20, loss_node_2: 1 },
    { ping_ct: '10.125', loss_ct: '1', ping_node_2: null, loss_node_2: 3.4 },
    { ping_ct: null, loss_ct: 1, ping_node_2: '40', loss_node_2: null }
  ]
  assert.deepEqual(computeLatencySummary(rows, { ping_ct: 88, loss_ct: 99 }), {
    lines: [
      {
        key: 'ct', field: 'ping_ct', lossField: 'loss_ct', label: 'CT',
        avg: 11.2, min: 10.125, max: 12.37, avgLoss: 0.7, latestPing: 88,
        rawAvg: (12.37 + 10.125) / 2, rawAvgLoss: 2 / 3,
        sampleCount: 2, timeoutCount: 1, lossTimeoutCount: 0, hasPingSamples: true, hasLossSamples: true
      },
      {
        key: 'node_2', field: 'ping_node_2', lossField: 'loss_node_2', label: 'Node 2',
        avg: 30, min: 20, max: 40, avgLoss: 2.2, latestPing: 40,
        rawAvg: 30, rawAvgLoss: 2.2,
        sampleCount: 2, timeoutCount: 1, lossTimeoutCount: 1, hasPingSamples: true, hasLossSamples: true
      }
    ],
    hasPingData: true,
    hasLossData: true
  })
})

test('均值展示保留一位小数，同时提供未舍入的着色值', () => {
  const { lines } = computeLatencySummary([
    { ping_ct: 200, loss_ct: 0, loss_cu: 5 },
    { ping_ct: 200, loss_ct: 0, loss_cu: 5 },
    { ping_ct: 199.9, loss_ct: 0.1, loss_cu: 4.9 }
  ])
  assert.deepEqual(lines.map(({ avg, avgLoss, rawAvg, rawAvgLoss }) => [avg, avgLoss, rawAvg, rawAvgLoss]), [
    [200, 0, 599.9 / 3, 0.1 / 3],
    [null, 5, null, 14.9 / 3]
  ])
})

test('数值和字符串零均参与延迟、丢包率计算', () => {
  const { lines: [line] } = computeLatencySummary([
    { ping_cu: 9, loss_cu: '6' }, { ping_cu: 0, loss_cu: '0' }, { ping_cu: '0', loss_cu: 0 }
  ])
  assert.deepEqual([line.avg, line.min, line.max, line.avgLoss, line.latestPing], [3, 0, 9, 2, 0])
  assert.equal(line.sampleCount, 3)
  assert.equal(line.timeoutCount, 0)
})

test('只有超时的历史仍显示线路，实时成功值只更新 latestPing', () => {
  const summary = computeLatencySummary([{ ping_cm: null }, { ping_cm: 'null' }], { ping_cm: 23 })
  assert.equal(summary.hasPingData, true)
  assert.equal(summary.hasLossData, false)
  assert.deepEqual(summary.lines, [{
    key: 'cm', field: 'ping_cm', lossField: 'loss_cm', label: 'CM',
    avg: null, min: null, max: null, avgLoss: null, latestPing: 23,
    rawAvg: null, rawAvgLoss: null,
    sampleCount: 0, timeoutCount: 2, lossTimeoutCount: 0, hasPingSamples: false, hasLossSamples: false
  }])
})

test('仅服务器明确上报的 null 或字符串 null 算一次超时', () => {
  for (const ping_bd of [null, 'null']) {
    const summary = computeLatencySummary(null, { ping_bd, loss_bd: null })
    assert.equal(summary.hasPingData, true)
    assert.equal(summary.hasLossData, true)
    assert.equal(computeLatencySummary(null, { ping_bd }).hasLossData, false)
    const [line] = summary.lines
    assert.equal(line.lossTimeoutCount, 1)
    assert.equal(line.timeoutCount, 1)
    assert.equal(line.sampleCount, 0)
    assert.equal(line.hasPingSamples, false)
    assert.deepEqual([line.avg, line.min, line.max, line.latestPing], [null, null, null, null])
  }
  assert.deepEqual(computeLatencySummary([], Object.create({ ping_bd: null })), empty)
})

test('实时延迟或丢包任一字段禁用即排除整条线路，包括旧历史', () => {
  const rows = [{ ping_ct: 10, loss_ct: 0, ping_cu: null, loss_cu: 1, ping_bd: 5 }]
  const server = { ping_ct: false, loss_ct: 2, ping_cu: 20, loss_cu: 'false' }
  assert.deepEqual(computeLatencySummary(rows, server).lines.map(line => line.key), ['bd'])
})

test('历史中禁用记录不参与计算，不覆盖最后一次有效观测', () => {
  const summary = computeLatencySummary([
    { ping_ct: false, loss_ct: 'false', ping_cu: 'false' },
    { ping_ct: 8, loss_ct: 2, ping_cu: false },
    { ping_ct: 'false', loss_ct: false }
  ])
  assert.equal(summary.lines.length, 1)
  const [line] = summary.lines
  assert.deepEqual([line.avg, line.avgLoss, line.latestPing, line.sampleCount, line.timeoutCount], [8, 2, 8, 1, 0])
})

test('Po0 全禁用时隐藏延迟与丢包图，只有禁用历史时同样隐藏', () => {
  const disabled = {}
  const history = {}
  for (const { field, lossField } of PING_LINE_DEFS) {
    disabled[field] = 'false'
    disabled[lossField] = false
    history[field] = 1
    history[lossField] = 0
  }
  assert.deepEqual(computeLatencySummary([history], disabled), empty)
  assert.deepEqual(computeLatencySummary([disabled], {}), empty)
})

test('空输入、无探针及无效值不产生零或超时', () => {
  assert.deepEqual(computeLatencySummary(), empty)
  assert.deepEqual(computeLatencySummary(null, null, null), empty)
  assert.deepEqual(computeLatencySummary([], { name: 'test', cpu: 20 }), empty)
  for (const value of [undefined, '', '  ', true, '15ms', -1, '-5', NaN, Infinity, {}, []]) {
    const data = { ping_ct: value, loss_ct: value }
    assert.deepEqual(computeLatencySummary([null, data], data), empty)
  }
})

test('无历史时使用实时零值，延迟和丢包分别回退', () => {
  const summary = computeLatencySummary([], { ping_ct: '0', loss_ct: 0 })
  assert.equal(summary.hasPingData, true)
  assert.equal(summary.hasLossData, true)
  const [line] = summary.lines
  assert.deepEqual([line.avg, line.min, line.max, line.avgLoss, line.latestPing, line.sampleCount], [0, 0, 0, 0, 0, 1])
  const { lines: [ct, bd] } = computeLatencySummary(
    [{ ping_ct: 10, loss_ct: null, loss_bd: '0' }],
    { ping_ct: null, loss_ct: 4, ping_bd: 12, loss_bd: 50 }
  )
  assert.deepEqual([ct.avg, ct.avgLoss, ct.latestPing, ct.timeoutCount, ct.lossTimeoutCount], [10, null, null, 0, 1])
  assert.deepEqual([bd.avg, bd.avgLoss, bd.sampleCount], [null, 0, 0])
  const fallback = computeLatencySummary([], { ping_ct: 10, loss_ct: 4, ping_bd: 12, loss_bd: 0 })
  assert.deepEqual(fallback.lines.map(line => [line.avg, line.avgLoss, line.sampleCount]), [[10, 4, 1], [12, 0, 1]])
})

test('最新值优先取实时零或超时，否则按历史时间取值且不改动输入', () => {
  const rows = Object.freeze([
    Object.freeze({ timestamp: '2026-01-01T00:01:00Z', ping_ct: 7, ping_cu: 'null' }),
    Object.freeze({ timestamp: '2026-01-01T00:00:00Z', ping_ct: 3, ping_cu: 8 }),
    Object.freeze({ timestamp: '2026-01-01T00:02:00Z', ping_ct: false })
  ])
  const latest = server => computeLatencySummary(rows, server).lines.map(line => line.latestPing)
  assert.deepEqual(latest({ ping_ct: '', ping_cu: undefined }), [7, null])
  assert.deepEqual(latest({ ping_ct: 'null', ping_cu: '0' }), [null, 0])
})

test('标签按线路键、配置名、字段、服务器、默认名依次选择', () => {
  const server = { ping_ct: 1, custom_ct_name: 'Server', ping_node_1: 1, node_1_name: 'Local', ping_bd: 0 }
  const labels = options => computeLatencySummary([], server, options).lines.map(line => line.label)
  assert.deepEqual(labels({ ct: 'Direct', custom_ct_name: 'Config', ping_ct: 'Field', node_1_name: 'Edge' }), ['Direct', 'BGP', 'Edge'])
  assert.deepEqual(labels({ custom_ct_name: 'Config', ping_ct: 'Field' }), ['Config', 'BGP', 'Local'])
  assert.deepEqual(labels({ custom_ct_name: ' ', ping_ct: 'Field' }), ['Field', 'BGP', 'Local'])
  assert.deepEqual(labels(null), ['Server', 'BGP', 'Local'])
})

test('仅延迟、延迟加零丢包、仅丢包三种情况独立控制图表显示', () => {
  const visibility = row => {
    const summary = computeLatencySummary([row], null)
    return [summary.hasPingData, summary.hasLossData]
  }
  assert.deepEqual(visibility({ ping_ct: 0 }), [true, false])
  assert.deepEqual(visibility({ ping_ct: 0, loss_ct: null }), [true, true])
  assert.deepEqual(visibility({ ping_ct: 30, loss_ct: '0' }), [true, true])
  assert.deepEqual(visibility({ loss_node_4: 0 }), [false, true])
})

test('丢包全部超时也保留线路和图表，缺失与禁用不会计为超时', () => {
  for (const summary of [
    computeLatencySummary([{ loss_bd: null }, { loss_bd: false }, {}], { loss_bd: 0 }),
    computeLatencySummary([], { loss_bd: null })
  ]) {
    assert.equal(summary.hasLossData, true)
    assert.equal(summary.hasPingData, false)
    assert.equal(summary.lines.length, 1)
    const [line] = summary.lines
    assert.equal(line.key, 'bd')
    assert.equal(line.hasLossSamples, false)
    assert.equal(line.avgLoss, null)
    assert.equal(line.lossTimeoutCount, 1)
  }
  assert.deepEqual(computeLatencySummary([{ loss_bd: null }], { ping_bd: false }), empty)
})

test('实时上报不改变历史统计，也不填补历史里缺失的指标和线路', () => {
  const history = Object.freeze([
    Object.freeze({ timestamp: 100, ping_ct: 0, loss_ct: 0, loss_bd: null }),
    Object.freeze({ timestamp: 200, ping_ct: 10, loss_ct: 4, loss_bd: null }),
    Object.freeze({ timestamp: 300, ping_ct: null, loss_ct: null })
  ])
  const stats = server => computeLatencySummary(history, server).lines.map(line => [
    line.key, line.avg, line.min, line.max, line.avgLoss, line.timeoutCount, line.lossTimeoutCount, line.sampleCount
  ])
  const expected = [['ct', 5, 0, 10, 2, 1, 1, 2], ['bd', null, null, null, null, 0, 2, 0]]
  assert.deepEqual(stats({}), expected)
  assert.deepEqual(stats({ ping_ct: 999, loss_ct: 100, ping_bd: 25, loss_bd: 0, ping_node_1: 15 }), expected)
  assert.deepEqual(stats({ ping_ct: null, loss_ct: null, ping_bd: null, loss_bd: null }), expected)
})
