export const DEFAULT_REPORT_INTERVAL = 30;
export const ALLOWED_REPORT_INTERVALS = new Set([30, 60, 120, 180]);

// 读取备份或已有配置时兼容数字字符串。用户主动提交的配置仍须严格校验。
export function normalizeReportInterval(value) {
  const seconds = typeof value === 'string' ? Number(value) : value;
  return ALLOWED_REPORT_INTERVALS.has(seconds) ? seconds : DEFAULT_REPORT_INTERVAL;
}
