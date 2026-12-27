import { isDisabledProbeMetric } from './server.js'
import { normalizeTimestamp } from './time.js'

export const PING_LINE_DEFS = [
  ['ct', 'CT'], ['cu', 'CU'], ['cm', 'CM'], ['bd', 'BGP'],
  ['node_1', 'Node 1'], ['node_2', 'Node 2'], ['node_3', 'Node 3'], ['node_4', 'Node 4']
].map(([key, defaultLabel], datasetIndex) => ({
  key,
  field: `ping_${key}`,
  lossField: `loss_${key}`,
  configNameKey: key.startsWith('node_') ? `${key}_name` : `custom_${key}_name`,
  defaultLabel,
  className: `ping-${key.replace('_', '-')}`,
  datasetIndex
}))

// undefined 表示没有观测值，只有显式 null 表示超时。图表与统计共用同一解析规则。
export function parseProbeMetric(value) {
  if (isDisabledProbeMetric(value)) return undefined
  if (value === null || value === 'null') return null
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

const roundMean = value => value === null ? null : Math.round(value * 10) / 10

export function computeLatencySummary(historyRows, server, lineLabels = {}) {
  const rows = Array.isArray(historyRows) ? historyRows : []
  const timestamps = rows.map(row => normalizeTimestamp(row?.timestamp))
  const lines = []

  for (const { key, field, lossField, configNameKey, defaultLabel } of PING_LINE_DEFS) {
    if (isDisabledProbeMetric(server?.[field]) || isDisabledProbeMetric(server?.[lossField])) continue

    let sum = 0
    let min = Infinity
    let max = -Infinity
    let sampleCount = 0
    let timeoutCount = 0
    let lossSum = 0
    let lossCount = 0
    let lossTimeoutCount = 0
    let latestPing = null
    let latestTime = null

    const addPing = (ping) => {
      if (ping === null) {
        timeoutCount++
      } else {
        sampleCount++
        sum += ping
        min = Math.min(min, ping)
        max = Math.max(max, ping)
      }
    }

    const addLoss = loss => {
      if (loss === null) {
        lossTimeoutCount++
      } else if (loss !== undefined) {
        lossSum += loss
        lossCount++
      }
    }

    for (let i = 0; i < rows.length; i++) {
      const ping = parseProbeMetric(rows[i]?.[field])
      if (ping !== undefined) {
        addPing(ping)
        // 无时间戳或同一时间的样本沿用输入顺序，不修改原始历史数据。
        if (timestamps[i] === null || latestTime === null || timestamps[i] >= latestTime) {
          latestTime = timestamps[i]
          latestPing = ping
        }
      }
      addLoss(parseProbeMetric(rows[i]?.[lossField]))
    }

    // 有历史行时，即使某条线路或指标没有样本，也不拿当前值补入历史统计。
    if (server && Object.hasOwn(server, field)) {
      const livePing = parseProbeMetric(server[field])
      if (livePing !== undefined) {
        latestPing = livePing
        if (!rows.length) addPing(livePing)
      }
    }
    if (!rows.length && server && Object.hasOwn(server, lossField)) {
      addLoss(parseProbeMetric(server[lossField]))
    }
    if (!sampleCount && !timeoutCount && !lossCount && !lossTimeoutCount) continue

    const label = [lineLabels?.[key], lineLabels?.[configNameKey], lineLabels?.[field], server?.[configNameKey]]
      .find(value => typeof value === 'string' && value.trim())?.trim() || defaultLabel
    const rawAvg = sampleCount ? sum / sampleCount : null
    const rawAvgLoss = lossCount ? lossSum / lossCount : null
    lines.push({
      key, field, lossField, label,
      avg: roundMean(rawAvg), rawAvg,
      min: sampleCount ? min : null,
      max: sampleCount ? max : null,
      avgLoss: roundMean(rawAvgLoss), rawAvgLoss,
      latestPing, sampleCount, timeoutCount, lossTimeoutCount,
      hasPingSamples: sampleCount > 0,
      hasLossSamples: lossCount > 0
    })
  }

  return {
    lines,
    hasPingData: lines.some(line => line.hasPingSamples || line.timeoutCount > 0),
    hasLossData: lines.some(line => line.hasLossSamples || line.lossTimeoutCount > 0)
  }
}
