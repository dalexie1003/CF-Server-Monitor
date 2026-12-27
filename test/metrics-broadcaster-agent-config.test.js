import assert from 'node:assert/strict';
import test from 'node:test';
import { saveMetricsHistory } from '../src/database/schema.js';
import { MetricsBroadcaster } from '../src/durable/MetricsBroadcaster.js';
import { getHistoryMetrics, handleUpdateWebSocketUpgrade, handleWebSocketUpgrade } from '../src/handlers/update.js';
import { buildAuthCookie, generateToken } from '../src/middleware/auth.js';
import { buildResourceAlertNotificationPayloads } from '../src/services/notification.js';
import { describeAgentConfig, serializeAgentConfig } from '../src/utils/agentConfig.js';
import { clearServerDetailCache, getServerDetail } from '../src/utils/cache.js';
import {
  clearSiteSettingsCache,
  DEFAULT_NOTIFICATION_TEMPLATE,
  loadSiteSettings,
  normalizeNotificationTemplate,
  normalizeResourceAlertRules
} from '../src/utils/settings.js';
import { SITE_SETTINGS_CACHE_TTL_MS, UPDATE_MAX_REQUEST_BYTES } from '../src/utils/config.js';
import { HISTORY_INSERT_COLUMNS } from '../src/utils/historyFields.js';

globalThis.WebSocketRequestResponsePair = class WebSocketRequestResponsePair {
  constructor(request, response) {
    this.request = request;
    this.response = response;
  }
};

function makeBroadcaster(webSockets = [], env = { DB: {} }) {
  return new MetricsBroadcaster({
    setWebSocketAutoResponse() {},
    getWebSockets() {
      return webSockets;
    },
    storage: {
      async get() {
        return null;
      },
      async put() {}
    }
  }, env);
}

function makeAgentSocket(overrides = {}) {
  let attachment = {
    kind: 'agent-report',
    authenticated: true,
    serverId: 'server-1',
    historyPartitionId: 42,
    reportIntervalMs: 30_000,
    wssReportIntervalMs: 2000,
    ...overrides
  };
  return {
    sent: [],
    deserializeAttachment() {
      return attachment;
    },
    serializeAttachment(value) {
      attachment = value;
    },
    send(message) {
      this.sent.push(JSON.parse(message));
    }
  };
}

function makeFrontendSocket() {
  return { deserializeAttachment: () => ({ scope: 'server-1' }), send() {} };
}

function makeHistoryDb(insert) {
  return {
    prepare(sql) {
      assert.match(sql, /INSERT INTO metrics_history/);
      return {
        bind(...values) {
          return { run: () => insert(values) };
        }
      };
    }
  };
}

function makeSettingsDb(settingsSource) {
  const readSettings = typeof settingsSource === 'function'
    ? settingsSource
    : () => settingsSource;
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          return {
            value: JSON.stringify({
              jwt_secret: 'x'.repeat(32),
              ...(await readSettings() || {})
            })
          };
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { success: true };
        }
      };
    }
  };
}

function makeDelayedRead(value) {
  let notifyStarted, release;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  return {
    started,
    release,
    async read() {
      notifyStarted();
      await paused;
      return value;
    }
  };
}

function refreshAgentConfig(broadcaster, body = JSON.stringify({ serverId: 'server-1' })) {
  return broadcaster._handleAgentConfigChanged(new Request('http://internal/agent-config-changed', {
    method: 'POST', body, duplex: 'half'
  }));
}

function reportAgentConfig(broadcaster, ws, md5) {
  return broadcaster._handleAgentReportMessage(ws, JSON.stringify({
    metrics: { cpu: 10 }, config_schema: 7, config_md5: md5
  }), ws.deserializeAttachment());
}

function makeDescriptor(md5 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', schemaVersion = 7) {
  const serialized = schemaVersion >= 7
    ? `collect_interval=2&report_interval=60&reset_day=1&schema_version=${schemaVersion}&custom_ct=&custom_cu=&custom_cm=&custom_bd=&interface=&node_1=&node_2=&node_3=&node_4=&connection_mode=auto&wss_report_interval=2&ping_mode=tcp`
    : schemaVersion >= 6
    ? `collect_interval=2&report_interval=60&reset_day=1&schema_version=${schemaVersion}&custom_ct=&custom_cu=&custom_cm=&custom_bd=&interface=&connection_mode=auto&wss_report_interval=2&ping_mode=tcp`
    : schemaVersion >= 5
    ? `collect_interval=2&report_interval=60&reset_day=1&schema_version=${schemaVersion}&custom_ct=&custom_cu=&custom_cm=&custom_bd=&interface=&connection_mode=auto&wss_report_interval=2`
    : schemaVersion >= 4
      ? `collect_interval=0&report_interval=60&reset_day=1&schema_version=${schemaVersion}&custom_ct=&custom_cu=&custom_cm=&custom_bd=&interface=&connection_mode=auto`
      : `collect_interval=0&report_interval=60&reset_day=1&schema_version=${schemaVersion}&custom_ct=&custom_cu=&custom_cm=&custom_bd=&interface=`;
  const config = {
    collect_interval: schemaVersion >= 5 ? 2 : 0,
    report_interval: 60,
    reset_day: 1,
    schema_version: schemaVersion,
    custom_ct: '',
    custom_cu: '',
    custom_cm: '',
    custom_bd: '',
    interface: ''
  };
  if (schemaVersion >= 4) {
    config.connection_mode = 'auto';
  }
  if (schemaVersion >= 5) {
    config.wss_report_interval = 2;
  }
  if (schemaVersion >= 6) {
    config.ping_mode = 'tcp';
  }
  if (schemaVersion >= 7) {
    config.node_1 = '';
    config.node_2 = '';
    config.node_3 = '';
    config.node_4 = '';
  }
  return {
    serialized,
    md5,
    config,
    correction: null
  };
}

function pushAgentIntervals(broadcaster, reportInterval, wssReportInterval) {
  const descriptor = makeDescriptor();
  descriptor.config.report_interval = reportInterval;
  descriptor.config.wss_report_interval = wssReportInterval;
  descriptor.serialized = serializeAgentConfig(descriptor.config);
  return broadcaster._pushAgentConfigFrame('server-1', descriptor);
}

function makeWebSocketUpgradeRequest(url, headers = {}) {
  return new Request(url, {
    headers: {
      Upgrade: 'websocket',
      ...headers
    }
  });
}

function makeWebSocketEnv(settings, onFetch = null) {
  return {
    API_SECRET: 'test-secret',
    DB: makeSettingsDb(settings),
    METRICS_BROADCASTER: {
      idFromName() {
        return 'global';
      },
      get() {
        return {
          async fetch(request) {
            if (onFetch) onFetch(request);
            return { status: 101 };
          }
        };
      }
    }
  };
}

test('private frontend WebSocket rejects unauthenticated clients', async () => {
  let forwarded = false;
  const env = makeWebSocketEnv({ is_public: 'false' }, () => {
    forwarded = true;
  });

  const response = await handleWebSocketUpgrade(
    makeWebSocketUpgradeRequest('https://example.com/api/ws?subscribe=all'),
    env
  );

  assert.equal(response.status, 401);
  assert.equal(forwarded, false);
});

test('Agent WSS upgrade rejects disabled state with fast-switch envelope', async () => {
  clearSiteSettingsCache();
  let forwarded = false;
  const response = await handleUpdateWebSocketUpgrade(
    makeWebSocketUpgradeRequest('https://example.com/update'),
    makeWebSocketEnv({
      wss_report_enabled: 'false'
    }, () => {
      forwarded = true;
    })
  );

  assert.equal(response.status, 409);
  assert.equal(response.headers.get('X-Agent-Wss-Mode'), 'disabled');
  assert.equal(response.headers.get('X-Agent-Wss-Reason'), 'wss_disabled');
  const body = await response.json();
  assert.equal(body.code, 409);
  assert.equal(body.text, 'wss_disabled');
  assert.equal(body.connection_mode, 'http');
  assert.equal(forwarded, false);
});

test('private frontend WebSocket accepts query token auth', async () => {
  let forwardedUrl = '';
  const env = makeWebSocketEnv({ is_public: 'false' }, request => {
    forwardedUrl = request.url;
  });
  const token = await generateToken(env, { jwt_secret: 'x'.repeat(32) });

  const response = await handleWebSocketUpgrade(
    makeWebSocketUpgradeRequest(`https://example.com/api/ws?subscribe=all&token=${encodeURIComponent(token)}`),
    env
  );

  assert.equal(response.status, 101);
  assert.equal(new URL(forwardedUrl).pathname, '/ws');
});

test('private frontend WebSocket accepts auth cookie', async () => {
  let forwarded = false;
  const env = makeWebSocketEnv({ is_public: 'false' }, () => {
    forwarded = true;
  });
  const token = await generateToken(env, { jwt_secret: 'x'.repeat(32) });
  const cookie = buildAuthCookie(new Request('https://example.com/admin'), token);

  const response = await handleWebSocketUpgrade(
    makeWebSocketUpgradeRequest('https://example.com/api/ws?subscribe=all', {
      Cookie: cookie
    }),
    env
  );

  assert.equal(response.status, 101);
  assert.equal(forwarded, true);
});

test('Agent WSS upgrade follows the configured UTC hour schedule', async () => {
  const currentHour = new Date().getUTCHours();
  let forwarded = false;
  clearSiteSettingsCache();
  const enabledResponse = await handleUpdateWebSocketUpgrade(
    makeWebSocketUpgradeRequest('https://example.com/update'),
    makeWebSocketEnv({
      wss_report_enabled: 'true',
      wss_report_hours: [currentHour]
    }, () => {
      forwarded = true;
    })
  );

  assert.equal(enabledResponse.status, 101);
  assert.equal(forwarded, true);

  clearSiteSettingsCache();
  forwarded = false;
  const disabledResponse = await handleUpdateWebSocketUpgrade(
    makeWebSocketUpgradeRequest('https://example.com/update'),
    makeWebSocketEnv({
      wss_report_enabled: 'true',
      wss_report_hours: [(currentHour + 1) % 24]
    }, () => {
      forwarded = true;
    })
  );

  assert.equal(disabledResponse.status, 409);
  assert.equal(disabledResponse.headers.get('X-Agent-Wss-Mode'), 'inactive');
  assert.equal(disabledResponse.headers.get('X-Agent-Wss-Reason'), 'wss_schedule_inactive');
  const disabledBody = await disabledResponse.json();
  assert.equal(disabledBody.text, 'wss_schedule_inactive');
  assert.equal(disabledBody.connection_mode, 'http');
  assert.equal(forwarded, false);
});

test('Durable Object rechecks Agent WSS schedule before accepting a socket', async () => {
  clearSiteSettingsCache();
  const currentHour = new Date().getUTCHours();
  const broadcaster = makeBroadcaster([], {
    DB: makeSettingsDb({
      wss_report_enabled: 'true',
      wss_report_hours: [(currentHour + 1) % 24]
    })
  });

  const response = await broadcaster._handleAgentReportWebSocket(
    makeWebSocketUpgradeRequest('http://internal/update'),
    new URL('http://internal/update')
  );

  assert.equal(response.status, 409);
  assert.equal(response.headers.get('X-Agent-Wss-Mode'), 'inactive');
  assert.equal(response.headers.get('X-Agent-Wss-Reason'), 'wss_schedule_inactive');
  const body = await response.json();
  assert.equal(body.text, 'wss_schedule_inactive');
  assert.equal(body.connection_mode, 'http');
  assert.equal(broadcaster.standardAgentWebSocketCount, 0);
});

test('Durable Object rejects Agent WSS upgrade when report is disabled', async () => {
  clearSiteSettingsCache();
  const broadcaster = makeBroadcaster([], {
    DB: makeSettingsDb({
      wss_report_enabled: 'false'
    })
  });

  const response = await broadcaster._handleAgentReportWebSocket(
    makeWebSocketUpgradeRequest('http://internal/update'),
    new URL('http://internal/update')
  );

  assert.equal(response.status, 409);
  assert.equal(response.headers.get('X-Agent-Wss-Mode'), 'disabled');
  assert.equal(response.headers.get('X-Agent-Wss-Reason'), 'wss_disabled');
  const body = await response.json();
  assert.equal(body.code, 409);
  assert.equal(body.text, 'wss_disabled');
  assert.equal(body.connection_mode, 'http');
  assert.equal(broadcaster.standardAgentWebSocketCount, 0);
});

test('WSS agent config state only requests ack for fields in current report', () => {
  const broadcaster = makeBroadcaster();
  assert.deepEqual(
    broadcaster._getAgentConfigState({}, { configSchema: '3', configMd5: 'none' }),
    { schema: '3', md5: 'none', requested: false }
  );
  assert.deepEqual(
    broadcaster._getAgentConfigState({ config_md5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, { configSchema: '3', configMd5: 'none' }),
    { schema: '3', md5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', requested: true }
  );
});

test('WSS agent standard WebSocket adapter preserves attachment state', async () => {
  const broadcaster = makeBroadcaster();
  const listeners = {};
  const sent = [];
  let accepted = false;
  const server = {
    accept() {
      accepted = true;
    },
    send(message) {
      sent.push(message);
    },
    close() {},
    addEventListener(type, handler) {
      listeners[type] = handler;
    }
  };

  let finish;
  const handled = new Promise(resolve => {
    finish = resolve;
  });
  broadcaster._handleAgentReportMessage = async (ws, rawMessage, attachment) => {
    assert.equal(rawMessage, '{"metrics":{}}');
    assert.equal(attachment.kind, 'agent-report');
    ws.serializeAttachment({ ...attachment, authenticated: true, serverId: 'server-1' });
    ws.send('ok');
    finish();
  };

  const ws = broadcaster._acceptStandardAgentWebSocket(server, { kind: 'agent-report' });
  assert.equal(accepted, true);
  assert.equal(broadcaster.standardAgentWebSocketCount, 1);

  listeners.message({ data: '{"metrics":{}}' });
  await handled;

  assert.equal(ws.deserializeAttachment().serverId, 'server-1');
  assert.deepEqual(sent, ['ok']);

  listeners.close();
  assert.equal(broadcaster.standardAgentWebSocketCount, 0);
});

test('历史落库和空闲 WSS 默认 30 秒，保留全部合法的上报间隔', () => {
  const broadcaster = makeBroadcaster();
  assert.equal(broadcaster._getReportIntervalMs(), 30_000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(2000, undefined, false), 30_000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(2000, 5000, false), 30_000);
  for (const report_interval of [30, 60, 120, 180]) {
    assert.equal(broadcaster._normalizeAgentReportIntervalMs(report_interval), report_interval * 1000);
    assert.equal(broadcaster._getReportIntervalMs({ report_interval }), report_interval * 1000);
    assert.equal(broadcaster._getAgentNextWssReportAfterMs(2000, report_interval * 1000, false), report_interval * 1000);
  }
  for (const report_interval of [0, 15, 29, 31, 90, 181]) {
    assert.equal(broadcaster._normalizeAgentReportIntervalMs(report_interval), null);
    assert.equal(broadcaster._getReportIntervalMs({ report_interval }), 30_000);
  }
});

test('WSS agent ack suggests configured realtime or idle report interval', () => {
  const broadcaster = makeBroadcaster();
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(4000, 60000, true), 4000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(4000, 30000, false), 30000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(10_000, 120000, false), 120000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(1000, 60000, true), 1000);
  assert.equal(broadcaster._getAgentNextWssReportAfterMs(3000, 60000, true), 3000);
  assert.equal(
    broadcaster._getAgentNextWssReportAfterMs(3000, 30000, {
      frontendActive: false,
      resourceAlertActive: true,
      realtimeActive: true
    }),
    30000
  );
  assert.equal(
    broadcaster._getAgentNextWssReportAfterMs(10_000, 120000, {
      frontendActive: false,
      resourceAlertActive: true,
      realtimeActive: true
    }),
    120000
  );
  assert.equal(
    broadcaster._getAgentNextWssReportAfterMs(4000, 120000, {
      frontendActive: true,
      resourceAlertActive: true,
      realtimeActive: true
    }),
    4000
  );
});

test('WSS 空闲未落库时按整秒向上取整，最低 1 秒', () => {
  const broadcaster = makeBroadcaster();
  const next = (result, active = false) =>
    broadcaster._getAgentNextWssReportAfterMs(2000, 30_000, active, result);
  const skipped = { persisted: false, nextD1WriteAfterMs: 300, flushing: false };

  assert.equal(next(skipped), 1000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: '1500.1' }), 2000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: 1999 }), 2000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: 2000 }), 2000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: 2001 }), 3000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: 31_000 }), 30_000);
  assert.equal(next({ ...skipped, nextD1WriteAfterMs: 0 }), 30_000);
  assert.equal(next({ ...skipped, flushing: true }), 30_000);
  assert.equal(next({ ...skipped, persisted: true }), 30_000);
  assert.equal(next(skipped, true), 2000);
});

test('WSS 前端在第 28 秒关闭后，ack 只等待剩余 2 秒再写入 D1', async t => {
  const start = Date.UTC(2026, 0, 1);
  let now = start + 26_000;
  t.mock.method(Date, 'now', () => now);
  const ws = makeAgentSocket({ lastD1WriteTs: start });
  const subscribers = [{ deserializeAttachment: () => ({ scope: 'server-1' }), send() {} }];
  const broadcaster = makeBroadcaster(subscribers, { DB: makeSettingsDb({}) });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  const report = () => broadcaster._handleAgentReportMessage(
    ws, JSON.stringify({ metrics: { cpu: 10 } }), ws.deserializeAttachment()
  );

  await report();
  assert.equal(ws.sent[0].nextD1WriteAfterMs, 4000);
  assert.equal(ws.sent[0].nextWssReportAfterMs, 2000);

  subscribers.pop();
  now = start + 28_000;
  await report();
  assert.equal(ws.sent[1].type, 'ack');
  assert.equal(ws.sent[1].persisted, false);
  assert.equal(ws.sent[1].nextD1WriteAfterMs, 2000);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 2000);

  now += ws.sent[1].nextWssReportAfterMs;
  await report();
  assert.equal(ws.sent[2].persisted, true);
  assert.equal(ws.sent[2].nextWssReportAfterMs, 30_000);
});

test('WSS 按收帧时间节流，查询耗时 250ms 不会让第 29 秒的帧提前落库', async t => {
  const start = Date.UTC(2026, 0, 1);
  let now = start + 29_000;
  t.mock.method(Date, 'now', () => now);
  const ws = makeAgentSocket({ lastD1WriteTs: start, wssReportIntervalMs: 1000 });
  const frontend = { deserializeAttachment: () => ({ scope: 'server-1' }), send() {} };
  const insert = t.mock.fn(async () => ({ success: true }));
  const broadcaster = makeBroadcaster([frontend], { DB: makeHistoryDb(insert) });
  broadcaster._getAgentServerDetail = async () => {
    await Promise.resolve();
    now += 250;
    return { history_partition_id: 42 };
  };
  const report = () => broadcaster._handleAgentReportMessage(
    ws, JSON.stringify({ metrics: { cpu: 10 } }), ws.deserializeAttachment()
  );

  await report();
  assert.equal(insert.mock.callCount(), 0);
  assert.equal(ws.sent[0].persisted, false);
  assert.equal(ws.sent[0].nextD1WriteAfterMs, 1000);
  assert.equal(ws.sent[0].nextWssReportAfterMs, 1000);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, start);

  now = start + 30_000;
  await report();
  assert.equal(insert.mock.callCount(), 1);
  assert.equal(ws.sent[1].persisted, true);
  assert.equal(ws.sent[1].nextD1WriteAfterMs, 29_750);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, start + 30_000);
  assert.equal(broadcaster.agentHistoryWrites.get('server-1').lastD1WriteTs, start + 30_000);
});

test('WSS 写入期间前端接入，成功 ack 使用实时上报间隔', async () => {
  const ws = makeAgentSocket();
  const sockets = [ws];
  const db = makeHistoryDb(async () => {
    await Promise.resolve();
    sockets.push(makeFrontendSocket());
    return { success: true };
  });
  const broadcaster = makeBroadcaster(sockets, { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });

  await broadcaster._handleAgentReportMessage(ws, '{"metrics":{"cpu":10}}', ws.deserializeAttachment());
  assert.equal(ws.sent[0].type, 'ack');
  assert.equal(ws.sent[0].persisted, true);
  assert.equal(ws.sent[0].nextWssReportAfterMs, 2000);
});

test('WSS 写入期间最后一个前端退出，失败 ack 使用空闲重试间隔', async t => {
  const error = t.mock.method(console, 'error', () => {});
  const ws = makeAgentSocket();
  const sockets = [ws, makeFrontendSocket()];
  const db = makeHistoryDb(async () => {
    await Promise.resolve();
    sockets.pop();
    return { success: false, error: 'D1 write failed' };
  });
  const broadcaster = makeBroadcaster(sockets, { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });

  await broadcaster._handleAgentReportMessage(ws, '{"metrics":{"cpu":10}}', ws.deserializeAttachment());
  assert.equal(error.mock.callCount(), 1);
  assert.equal(ws.sent[0].type, 'ack');
  assert.equal(ws.sent[0].persisted, false);
  assert.equal(ws.sent[0].nextD1WriteAfterMs, 5000);
  assert.equal(ws.sent[0].nextWssReportAfterMs, 5000);
});

test('frontend realtime hint pushes active interval to connected agents', async () => {
  const sent = [];
  const agentWs = {
    deserializeAttachment() {
      return {
        kind: 'agent-report',
        authenticated: true,
        serverId: 'server-1',
        reportIntervalMs: 60000
      };
    },
    send(message) {
      sent.push(JSON.parse(message));
    }
  };
  const broadcaster = makeBroadcaster([agentWs, makeFrontendSocket()]);
  broadcaster._getAgentHintReportIntervalMs = async () => 30000;

  const hinted = await broadcaster._hintAgentRealtimeIntervals({
    frontendActive: true,
    resourceAlertActive: false,
    realtimeActive: true
  });

  assert.equal(hinted, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'ack');
  assert.equal(sent[0].realtimeHint, true);
  assert.equal(sent[0].nextWssReportAfterMs, 30000);
});

test('WSS 查询实时提示间隔期间收到配置推送，提示使用新间隔', async () => {
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  const broadcaster = makeBroadcaster([ws, makeFrontendSocket()]);
  broadcaster._getAgentHintReportIntervalMs = async () => 2000;

  const hinting = broadcaster._hintAgentRealtimeIntervals();
  assert.equal(pushAgentIntervals(broadcaster, 30, 1).delivered, 1);
  assert.equal(await hinting, 1);
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack']);
  assert.equal(ws.sent[1].realtimeHint, true);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 1000);
});

test('WSS 查询实时提示间隔期间前端退出，不再发送实时提示', async () => {
  const ws = makeAgentSocket({ configSchema: '7' });
  const sockets = [ws, makeFrontendSocket()];
  const broadcaster = makeBroadcaster(sockets);
  broadcaster._getAgentHintReportIntervalMs = async () => 2000;

  const hinting = broadcaster._hintAgentRealtimeIntervals();
  pushAgentIntervals(broadcaster, 30, 1);
  sockets.pop();
  assert.equal(await hinting, 0);
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config']);
});

test('WSS agent context uses current report interval from payload', async () => {
  const broadcaster = makeBroadcaster();
  broadcaster.agentServerDetails.set('server-1', {
    data: {
      id: 'server-1',
      history_partition_id: 42,
      report_interval: 60,
      wss_report_interval: 2
    },
    time: Date.now()
  });
  let serialized = null;
  const context = await broadcaster._resolveAgentContext({
    serializeAttachment(value) {
      serialized = value;
    }
  }, {
    kind: 'agent-report',
    authenticated: true,
    serverId: 'server-1',
    historyPartitionId: 42,
    reportIntervalMs: 60000,
    configSchema: '6',
    configMd5: 'none'
  }, {
    id: 'server-1',
    report_interval: 120
  });

  assert.equal(context.reportIntervalMs, 120000);
  assert.equal(context.wssReportIntervalMs, 2000);
  assert.equal(serialized.reportIntervalMs, 120000);
  assert.equal(serialized.wssReportIntervalMs, 2000);
});

test('WSS agent context keeps an authenticated session when server lookup throws', async () => {
  const closed = [];
  const broadcaster = makeBroadcaster([], {
    DB: {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error('D1_ERROR');
          }
        };
      }
    }
  });
  let serialized = null;

  const context = await broadcaster._resolveAgentContext({
    serializeAttachment(value) {
      serialized = value;
    },
    send() {},
    close(code, reason) {
      closed.push({ code, reason });
    }
  }, {
    kind: 'agent-report',
    authenticated: true,
    serverId: 'degraded-server',
    historyPartitionId: 12
  }, {
    id: 'degraded-server'
  });

  assert.ok(context);
  assert.equal(context.historyPartitionId, 12);
  assert.equal(serialized.historyPartitionId, 12);
  assert.equal(closed.length, 0);
});

test('WSS agent context asks the agent to retry when lookup throws before auth', async () => {
  const sent = [];
  const closed = [];
  const broadcaster = makeBroadcaster([], {
    DB: {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error('D1_ERROR');
          }
        };
      }
    }
  });

  const context = await broadcaster._resolveAgentContext({
    serializeAttachment() {},
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push({ code, reason });
    }
  }, {
    kind: 'agent-report',
    authenticated: false,
    serverId: ''
  }, {
    id: 'degraded-server-2'
  });

  assert.equal(context, null);
  assert.equal(sent[0].code, 503);
  assert.equal(closed[0].code, 1013);
});

test('WSS agent report rejects oversized frames before parsing', async () => {
  const sent = [];
  const closed = [];
  const broadcaster = makeBroadcaster();

  await broadcaster._handleAgentReportMessage({
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push({ code, reason });
    }
  }, 'x'.repeat(UPDATE_MAX_REQUEST_BYTES + 1), {});

  assert.equal(sent[0].code, 413);
  assert.equal(sent[0].text, 'payload_too_large');
  assert.equal(closed[0].code, 1009);
});

test('WSS agent context closes and clears caches when server no longer exists', async () => {
  const sent = [];
  const closed = [];
  const broadcaster = makeBroadcaster([], {
    DB: {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            return null;
          }
        };
      }
    }
  });
  broadcaster.agentServerDetails.set('deleted-server-test', {
    data: { id: 'deleted-server-test' },
    time: Date.now() - 121 * 1000
  });
  broadcaster.agentHistoryWrites.set('deleted-server-test', {});
  broadcaster.latestReportUpdates.set('deleted-server-test', {});

  const context = await broadcaster._resolveAgentContext({
    serializeAttachment() {
      throw new Error('attachment should not be serialized for a deleted server');
    },
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push({ code, reason });
    }
  }, {
    kind: 'agent-report',
    authenticated: true,
    serverId: 'deleted-server-test'
  }, {
    id: 'deleted-server-test'
  });

  assert.equal(context, null);
  assert.equal(sent[0].type, 'error');
  assert.equal(sent[0].code, 404);
  assert.equal(sent[0].text, 'server_not_found');
  assert.equal(closed[0].code, 1008);
  assert.equal(broadcaster.agentServerDetails.has('deleted-server-test'), false);
  assert.equal(broadcaster.agentHistoryWrites.has('deleted-server-test'), false);
  assert.equal(broadcaster.latestReportUpdates.has('deleted-server-test'), false);
});

test('WSS agent config ack is skipped when report omits config state', async () => {
  const broadcaster = makeBroadcaster();
  let loads = 0;
  broadcaster._loadAgentConfigDescriptor = async () => {
    loads += 1;
    return makeDescriptor();
  };

  const ack = await broadcaster._buildAgentConfigAck({
    attachment: {
      configSchema: '3',
      configMd5: 'none'
    },
    serverId: 'server-1',
    agentConfig: { schema: '6', md5: 'none', requested: false }
  });

  assert.equal(loads, 0);
  assert.equal(ack, null);
});

test('WSS agent config ack is built when report includes config state', async () => {
  const broadcaster = makeBroadcaster();
  let loads = 0;
  broadcaster._loadAgentConfigDescriptor = async () => {
    loads += 1;
    return makeDescriptor();
  };

  const ack = await broadcaster._buildAgentConfigAck({
    attachment: {},
    serverId: 'server-1',
    agentConfig: { schema: '6', md5: 'none', requested: true }
  });

  assert.equal(loads, 1);
  assert.equal(ack.has_config, true);
  assert.equal(ack.config_md5, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(ack.body, makeDescriptor().serialized);
  assert.equal(ack.config_body, makeDescriptor().serialized);
  assert.equal(ack.payload.report_interval, 60);
  assert.equal(ack.payload.connection_mode, 'auto');
  assert.equal(ack.payload.ping_mode, 'tcp');
  assert.equal(Object.prototype.hasOwnProperty.call(ack, 'config'), false);
});

test('WSS schema 4 agent with matching legacy MD5 does not receive config again', async () => {
  const descriptor = makeDescriptor('dddddddddddddddddddddddddddddddd', 4);
  const broadcaster = makeBroadcaster();
  broadcaster._loadAgentConfigDescriptor = async (_serverId, _forceRefresh, schemaVersion) => {
    assert.equal(schemaVersion, 4);
    return descriptor;
  };

  const ack = await broadcaster._buildAgentConfigAck({
    attachment: {},
    serverId: 'server-1',
    agentConfig: { schema: '4', md5: descriptor.md5, requested: true }
  });

  assert.equal(ack.has_config, false);
  assert.equal(ack.config_md5, descriptor.md5);
  assert.equal(Object.prototype.hasOwnProperty.call(ack, 'body'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ack, 'payload'), false);
});

test('WSS agent config push uses string body and structured payload', () => {
  const sent = [];
  const ws = {
    deserializeAttachment() {
      return {
        kind: 'agent-report',
        authenticated: true,
        serverId: 'server-1',
        configSchema: '7',
        configMd5: 'none'
      };
    },
    send(message) {
      sent.push(JSON.parse(message));
    }
  };
  const broadcaster = makeBroadcaster([ws]);

  const result = broadcaster._pushAgentConfigFrame('server-1', makeDescriptor());

  assert.deepEqual(result, { matched: 1, delivered: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'config');
  assert.equal(sent[0].body, makeDescriptor().serialized);
  assert.equal(sent[0].config_body, makeDescriptor().serialized);
  assert.equal(sent[0].payload.report_interval, 60);
  assert.equal(sent[0].payload.connection_mode, 'auto');
  assert.equal(sent[0].payload.ping_mode, 'tcp');
  assert.equal(Object.prototype.hasOwnProperty.call(sent[0], 'config'), false);
});

test('WSS 推送配置时仅同步合法的历史写入间隔', () => {
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  const broadcaster = makeBroadcaster([ws]);
  for (const interval of [15, 30]) {
    const result = pushAgentIntervals(broadcaster, interval, 2);
    assert.equal(result.delivered, 1);
    assert.equal(ws.deserializeAttachment().reportIntervalMs, interval === 30 ? 30_000 : 60_000);
  }
  assert.equal(ws.deserializeAttachment().configPushSeq, 2);
});

test('WSS 连续配置刷新乱序完成时，仅推送最新快照的各版本配置', async t => {
  clearSiteSettingsCache();
  t.after(clearSiteSettingsCache);
  const oldServer = { id: 'server-1', report_interval: 30, wss_report_interval: 1 };
  const newServer = { ...oldServer, report_interval: 120, wss_report_interval: 3 };
  const settings = { wss_report_enabled: 'true', custom_ct: '', custom_cu: '', custom_cm: '' };
  const sockets = [makeAgentSocket({ configSchema: '7' }), makeAgentSocket({ configSchema: '5' })];
  let settingsReads = 0;
  const broadcaster = makeBroadcaster(sockets, {
    DB: makeSettingsDb(() => {
      settingsReads += 1;
      return settingsReads === 1 ? { ...settings, custom_ct: 'old.example.com' } : settings;
    })
  });
  const slow = makeDelayedRead(oldServer);
  const reads = [];
  broadcaster._getAgentServerDetail = (serverId, forceRefresh) => {
    assert.equal(serverId, oldServer.id);
    reads.push(forceRefresh);
    return reads.length === 1 ? slow.read() : newServer;
  };

  const first = refreshAgentConfig(broadcaster);
  await slow.started;
  const latest = await refreshAgentConfig(broadcaster);
  assert.equal(latest.status, 200);
  assert.deepEqual(await latest.json(), { ok: true, matched: 2, delivered: 2 });
  slow.release();
  const stale = await first;
  assert.equal(stale.status, 200);
  assert.deepEqual(await stale.json(), { ok: true, matched: 0, delivered: 0, superseded: true });
  assert.deepEqual(reads, [true, true]);
  assert.equal(settingsReads, 2);
  for (const ws of sockets) {
    const attachment = ws.deserializeAttachment();
    const expected = await describeAgentConfig(newServer, settings, attachment.configSchema);
    assert.equal(ws.sent.length, 1);
    assert.equal(ws.sent[0].payload.report_interval, 120);
    assert.equal(ws.sent[0].payload.wss_report_interval, 3);
    assert.equal(ws.sent[0].config_md5, expected.md5);
    assert.equal(attachment.reportIntervalMs, 120_000);
    assert.equal(attachment.wssReportIntervalMs, 3000);
    assert.equal(attachment.pushedConfigMd5, expected.md5);
  }
});

test('WSS 首个配置请求的 JSON 解析较慢时，不重复查询或推送', async t => {
  t.after(clearSiteSettingsCache);
  const ws = makeAgentSocket({ configSchema: '7' });
  const broadcaster = makeBroadcaster([ws], { DB: makeSettingsDb({}) });
  let reads = 0;
  broadcaster._getAgentServerDetail = async () => {
    reads += 1;
    return { report_interval: 120, wss_report_interval: 3 };
  };
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  const first = refreshAgentConfig(broadcaster, stream.readable);
  const latest = await refreshAgentConfig(broadcaster);
  assert.deepEqual(await latest.json(), { ok: true, matched: 1, delivered: 1 });
  await writer.write(new TextEncoder().encode('{"serverId":"server-1"}'));
  await writer.close();
  const stale = await first;
  assert.equal(stale.status, 200);
  assert.deepEqual(await stale.json(), { ok: true, matched: 0, delivered: 0, superseded: true });
  assert.equal(reads, 1);
  assert.deepEqual(ws.sent.map(frame => frame.payload.report_interval), [120]);
});

test('WSS 仅最新配置查询返回 null 时响应 404，过期空结果返回 superseded', async t => {
  t.after(clearSiteSettingsCache);
  const broadcaster = makeBroadcaster([], { DB: makeSettingsDb({}) });
  const slow = makeDelayedRead(null);
  broadcaster._getAgentServerDetail = slow.read;
  const first = refreshAgentConfig(broadcaster);
  await slow.started;
  broadcaster._getAgentServerDetail = async () => null;
  const latest = await refreshAgentConfig(broadcaster);
  assert.equal(latest.status, 404);
  assert.deepEqual(await latest.json(), { error: 'server not found' });
  slow.release();
  const stale = await first;
  assert.equal(stale.status, 200);
  assert.deepEqual(await stale.json(), { ok: true, matched: 0, delivered: 0, superseded: true });
});

test('WSS 过期站点设置查询后返回，下一帧配置 ACK 仍使用最新节点', async t => {
  clearSiteSettingsCache();
  t.after(clearSiteSettingsCache);
  const slow = makeDelayedRead({ custom_ct: 'old.example.com' });
  let reads = 0;
  const db = makeSettingsDb(() => {
    reads += 1;
    return reads === 1 ? slow.read() : { custom_ct: 'new.example.com' };
  });
  const ws = makeAgentSocket({ configSchema: '7', lastD1WriteTs: Date.now() });
  const broadcaster = makeBroadcaster([ws], { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42, report_interval: 60 });

  const first = refreshAgentConfig(broadcaster);
  await slow.started;
  const latest = await refreshAgentConfig(broadcaster);
  assert.deepEqual(await latest.json(), { ok: true, matched: 1, delivered: 1 });
  assert.equal(ws.sent[0].payload.custom_ct, 'new.example.com');
  slow.release();
  const stale = await first;
  assert.deepEqual(await stale.json(), { ok: true, matched: 0, delivered: 0, superseded: true });

  await reportAgentConfig(broadcaster, ws, ws.sent[0].config_md5);
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack']);
  const ack = ws.sent[1];
  assert.equal(ack.has_config, false);
  assert.equal(ack.config_md5, ws.sent[0].config_md5);
  assert.equal(ack.payload, undefined);
  assert.equal(ack.config_body, undefined);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, undefined);
  assert.equal(reads, 2);
});

test('清空站点设置缓存后，先前启动的查询不能重新填充缓存', async t => {
  t.after(clearSiteSettingsCache);
  const slow = makeDelayedRead({ custom_ct: 'old.example.com' });
  const pending = loadSiteSettings(makeSettingsDb(slow.read), { forceRefresh: true });
  await slow.started;
  clearSiteSettingsCache();
  slow.release();
  await pending;
  const settings = await loadSiteSettings(makeSettingsDb({ custom_ct: 'new.example.com' }));
  assert.equal(settings.custom_ct, 'new.example.com');
});

test('过期站点设置查询失败时返回新缓存，且不缩短它的有效期', async t => {
  clearSiteSettingsCache();
  t.after(clearSiteSettingsCache);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'error', () => {});
  const slow = makeDelayedRead();
  const pending = loadSiteSettings(makeSettingsDb(async () => {
    await slow.read();
    throw new Error('D1_ERROR');
  }), { forceRefresh: true });
  await slow.started;
  now += SITE_SETTINGS_CACHE_TTL_MS / 2;
  const db = makeSettingsDb({ custom_ct: 'new.example.com' });
  const latest = await loadSiteSettings(db, { forceRefresh: true });
  slow.release();
  assert.equal(await pending, latest);
  now += SITE_SETTINGS_CACHE_TTL_MS / 2;
  assert.equal(await loadSiteSettings(db), latest);
});

test('WSS 配置 A → B → A 时，在途旧帧不能让回切 A 的推送被去重', async () => {
  const settings = { wss_report_enabled: 'true' };
  const a = await describeAgentConfig({ report_interval: 60 }, settings);
  const b = await describeAgentConfig({ report_interval: 30 }, settings);
  const ws = makeAgentSocket({ configSchema: '7', configMd5: a.md5, reportIntervalMs: 60_000 });
  const broadcaster = makeBroadcaster([ws]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });

  assert.equal(broadcaster._pushAgentConfigFrame('server-1', b).delivered, 1);
  assert.equal(ws.deserializeAttachment().configMd5, a.md5);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, b.md5);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 30_000);

  await broadcaster._resolveAgentContext(ws, ws.deserializeAttachment(), { config_md5: a.md5 });
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, b.md5);
  assert.equal(broadcaster._pushAgentConfigFrame('server-1', a).delivered, 1);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 60_000);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, a.md5);
  assert.equal(broadcaster._pushAgentConfigFrame('server-1', a).delivered, 0);
  await broadcaster._resolveAgentContext(ws, ws.deserializeAttachment(), {});
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, a.md5);
  await broadcaster._resolveAgentContext(ws, ws.deserializeAttachment(), { config_schema: 7 });
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, a.md5);
  assert.deepEqual(ws.sent.map(frame => frame.config_md5), [b.md5, a.md5]);
  assert.equal(ws.sent[1].payload.report_interval, 60);
  assert.equal(ws.deserializeAttachment().configPushSeq, 2);
});

test('WSS 配置 B 刷新挂起期间由 ACK 下发 B，立即回切 A 仍须推送', async t => {
  clearSiteSettingsCache();
  t.after(clearSiteSettingsCache);
  const db = makeSettingsDb({ wss_report_enabled: 'true' });
  const settings = await loadSiteSettings(db);
  const serverA = { history_partition_id: 42, report_interval: 60, wss_report_interval: 2 };
  const serverB = { ...serverA, report_interval: 30, wss_report_interval: 1 };
  const a = await describeAgentConfig(serverA, settings);
  const b = await describeAgentConfig(serverB, settings);
  const ws = makeAgentSocket({
    configSchema: '7', configMd5: a.md5, configPushSeq: 4,
    reportIntervalMs: 60_000, lastD1WriteTs: Date.now()
  });
  const broadcaster = makeBroadcaster([ws], { DB: db });
  const slow = makeDelayedRead(serverB);
  broadcaster._getAgentServerDetail = (_id, forceRefresh) => forceRefresh ? slow.read() : serverB;
  const pending = refreshAgentConfig(broadcaster);
  await slow.started;
  await reportAgentConfig(broadcaster, ws, a.md5);
  assert.equal(ws.sent[0].type, 'ack');
  assert.equal(ws.sent[0].has_config, true);
  assert.equal(ws.sent[0].config_md5, b.md5);
  assert.equal(ws.sent[0].payload.report_interval, 30);
  const afterAck = ws.deserializeAttachment();
  assert.equal(afterAck.configMd5, a.md5);
  assert.equal(afterAck.pushedConfigMd5, b.md5);
  assert.equal(afterAck.configPushSeq, 4);
  assert.equal(afterAck.reportIntervalMs, 30_000);
  assert.equal(afterAck.wssReportIntervalMs, 1000);

  broadcaster._getAgentServerDetail = async () => serverA;
  const rollback = await refreshAgentConfig(broadcaster);
  assert.deepEqual(await rollback.json(), { ok: true, matched: 1, delivered: 1 });
  slow.release();
  const stale = await pending;
  assert.deepEqual(await stale.json(), { ok: true, matched: 0, delivered: 0, superseded: true });
  assert.deepEqual(ws.sent.map(frame => frame.type), ['ack', 'config']);
  assert.equal(ws.sent[1].config_md5, a.md5);
  assert.equal(ws.sent[1].payload.report_interval, 60);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, a.md5);
  assert.equal(ws.deserializeAttachment().configPushSeq, 5);
});

test('WSS 回切配置发送失败时不提交附件，重试仍能下发', t => {
  const a = makeDescriptor('a'.repeat(32));
  const ws = makeAgentSocket({
    configSchema: '7', configMd5: a.md5, configPushSeq: 1,
    pushedConfigMd5: 'b'.repeat(32), reportIntervalMs: 30_000, wssReportIntervalMs: 1000
  });
  const broadcaster = makeBroadcaster([ws]);
  const before = { ...ws.deserializeAttachment() };
  t.mock.method(ws, 'send', () => { throw new Error('send failed'); }, { times: 1 });
  assert.deepEqual(broadcaster._pushAgentConfigFrame('server-1', a), { matched: 1, delivered: 0 });
  assert.deepEqual(ws.deserializeAttachment(), before);
  assert.deepEqual(broadcaster._pushAgentConfigFrame('server-1', a), { matched: 1, delivered: 1 });
  assert.deepEqual(ws.sent.map(frame => frame.config_md5), [a.md5]);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, a.md5);
  assert.equal(ws.deserializeAttachment().configPushSeq, 2);
});

test('WSS 配置 ACK 发送失败时不记录下发，下一帧可重试', async t => {
  const ws = makeAgentSocket({ configSchema: '7', lastD1WriteTs: Date.now() });
  const broadcaster = makeBroadcaster([ws]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  const b = makeDescriptor();
  broadcaster._loadAgentConfigDescriptor = async () => b;
  t.mock.method(ws, 'send', () => { throw new Error('send failed'); }, { times: 1 });
  await reportAgentConfig(broadcaster, ws, 'none');
  assert.equal(ws.sent.length, 0);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, undefined);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 30_000);
  await reportAgentConfig(broadcaster, ws, 'none');
  assert.equal(ws.sent[0].has_config, true);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, b.md5);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 60_000);
  assert.equal(ws.deserializeAttachment().configPushSeq, undefined);
});

test('WSS 配置 ACK 发送期间发生新推送，ACK 不能覆盖新推送记录', async () => {
  const ws = makeAgentSocket({ configSchema: '7', lastD1WriteTs: Date.now() });
  const broadcaster = makeBroadcaster([ws]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  const b = makeDescriptor();
  const c = await describeAgentConfig({ report_interval: 120 }, { wss_report_enabled: 'true' });
  broadcaster._loadAgentConfigDescriptor = async () => b;
  const send = ws.send.bind(ws);
  ws.send = message => {
    send(message);
    if (ws.sent.at(-1).type === 'ack') broadcaster._pushAgentConfigFrame('server-1', c);
  };
  await reportAgentConfig(broadcaster, ws, 'none');
  assert.deepEqual(ws.sent.map(frame => frame.config_md5), [b.md5, c.md5]);
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, c.md5);
  assert.equal(ws.deserializeAttachment().configPushSeq, 1);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 120_000);
});

test('WSS 仅在推送后收到 Agent 的匹配确认时清除 pushedConfigMd5', async () => {
  const b = await describeAgentConfig({ report_interval: 30 }, { wss_report_enabled: 'true' });
  const ws = makeAgentSocket({ configSchema: '7', configMd5: 'none' });
  const broadcaster = makeBroadcaster([ws]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  const report = () => broadcaster._resolveAgentContext(ws, ws.deserializeAttachment(), { config_md5: b.md5 });

  // 即使 MD5 相同，推送前已开始处理的上报也不能确认这次推送。
  const pending = report();
  assert.equal(broadcaster._pushAgentConfigFrame('server-1', b).delivered, 1);
  await pending;
  assert.equal(ws.deserializeAttachment().configMd5, 'none');
  assert.equal(ws.deserializeAttachment().pushedConfigMd5, b.md5);

  await report();
  assert.equal(ws.deserializeAttachment().configMd5, b.md5);
  assert.equal(Object.hasOwn(ws.deserializeAttachment(), 'pushedConfigMd5'), false);
  assert.equal(broadcaster._pushAgentConfigFrame('server-1', b).delivered, 0);
  assert.equal(ws.sent.length, 1);
});

test('WSS 查询服务器期间推送配置时，旧上报不能覆盖新间隔和并发写入时间', async () => {
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  const broadcaster = makeBroadcaster([ws]);
  let finishLookup;
  broadcaster._getAgentServerDetail = () => new Promise(resolve => { finishLookup = resolve; });
  const resolving = broadcaster._resolveAgentContext(ws, ws.deserializeAttachment(), {
    report_interval: 60, wss_report_interval: 2
  });

  const lastD1WriteTs = Date.now();
  ws.serializeAttachment({ ...ws.deserializeAttachment(), lastD1WriteTs });
  assert.equal(pushAgentIntervals(broadcaster, 30, 1).delivered, 1);
  finishLookup({ history_partition_id: 42, report_interval: 60, wss_report_interval: 2 });
  const context = await resolving;
  assert.equal(context.reportIntervalMs, 30_000);
  assert.equal(context.wssReportIntervalMs, 1000);
  assert.equal(context.attachment.configPushSeq, 1);
  assert.equal(context.attachment.lastD1WriteTs, lastD1WriteTs);
  assert.deepEqual(ws.deserializeAttachment(), context.attachment);
});

test('WSS 配置刷新后旧服务器查询才返回，缓存及下一帧配置协商保留新间隔', async t => {
  clearServerDetailCache();
  clearSiteSettingsCache();
  t.after(clearServerDetailCache);
  t.after(clearSiteSettingsCache);
  const oldServer = { id: 'server-1', history_partition_id: 42, report_interval: 60, wss_report_interval: 2 };
  const newServer = { ...oldServer, report_interval: 30, wss_report_interval: 1 };
  const settingsDb = makeSettingsDb({ wss_report_enabled: 'true' });
  let finishOldQuery;
  let reads = 0;
  const db = {
    prepare(sql) {
      if (!sql.includes('SELECT * FROM servers WHERE id = ?')) return settingsDb.prepare(sql);
      return {
        bind(id) {
          assert.equal(id, oldServer.id);
          return this;
        },
        async first() {
          if (++reads === 1) return new Promise(resolve => { finishOldQuery = resolve; });
          return newServer;
        }
      };
    }
  };
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000, lastD1WriteTs: Date.now() });
  const broadcaster = makeBroadcaster([ws], { DB: db });
  const report = () => broadcaster._handleAgentReportMessage(
    ws, '{"metrics":{"cpu":10},"config_schema":7,"config_md5":"none"}', ws.deserializeAttachment()
  );
  const pending = report();
  assert.equal(reads, 1);
  const response = await broadcaster._handleAgentConfigChanged(new Request('http://internal/agent-config-changed', {
    method: 'POST', body: JSON.stringify({ serverId: oldServer.id })
  }));
  assert.deepEqual(await response.json(), { ok: true, matched: 1, delivered: 1 });
  assert.equal(reads, 2);
  assert.equal(ws.sent[0].type, 'config');
  assert.equal(ws.sent[0].payload.report_interval, 30);
  assert.equal(ws.sent[0].payload.wss_report_interval, 1);

  finishOldQuery(oldServer);
  await pending;
  assert.deepEqual(broadcaster.agentServerDetails.get(oldServer.id).data, newServer);
  assert.equal(ws.sent[1].type, 'ack');
  assert.equal(ws.sent[1].has_config, undefined);
  await report();
  const ack = ws.sent[2];
  assert.equal(ack.type, 'ack');
  assert.equal(ack.has_config, true);
  assert.equal(ack.config_md5, ws.sent[0].config_md5);
  assert.equal(ack.payload.report_interval, 30);
  assert.equal(ack.payload.wss_report_interval, 1);
  assert.equal(reads, 2);
  assert.deepEqual(await getServerDetail(db, oldServer.id, true), newServer);
});

test('WSS 复核上报时段期间收到推送，保留新配置和下一次复核时间', async t => {
  clearSiteSettingsCache();
  t.after(clearSiteSettingsCache);
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000, wssScheduleCheckAfter: 0 });
  const broadcaster = makeBroadcaster([ws], { DB: makeSettingsDb({ wss_report_enabled: 'true' }) });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  const handling = broadcaster._handleAgentReportMessage(
    ws, '{"metrics":{"cpu":10},"report_interval":60}', ws.deserializeAttachment()
  );
  pushAgentIntervals(broadcaster, 30, 1);
  await handling;
  assert.ok(ws.deserializeAttachment().wssScheduleCheckAfter > 0);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 30_000);
  assert.equal(ws.sent.at(-1).nextWssReportAfterMs, 30_000);
});

test('WSS 等待 D1 写入期间从 60 秒切到 30 秒，空闲 ack 采用新间隔', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 0, 1));
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  const db = makeHistoryDb(async () => {
    await Promise.resolve();
    pushAgentIntervals(broadcaster, 30, 1);
    return { success: true };
  });
  const broadcaster = makeBroadcaster([ws], { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });

  await broadcaster._handleAgentReportMessage(ws, '{"metrics":{"cpu":10}}', ws.deserializeAttachment());
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack']);
  assert.equal(ws.sent[1].persisted, true);
  assert.equal(ws.sent[1].nextD1WriteAfterMs, 30_000);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 30_000);
  const attachment = ws.deserializeAttachment();
  assert.equal(attachment.configPushSeq, 1);
  assert.equal(attachment.reportIntervalMs, 30_000);
  assert.equal(attachment.wssReportIntervalMs, 1000);
  assert.equal(attachment.lastD1WriteTs, broadcaster.agentHistoryWrites.get('server-1').lastD1WriteTs);
});

test('WSS 第 28 秒生成回执时从 60 秒切到 30 秒，空闲上报只需再等 2 秒', async t => {
  const start = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => start + 28_000);
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000, lastD1WriteTs: start });
  const broadcaster = makeBroadcaster([ws]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  broadcaster._loadAgentConfigDescriptor = async () => {
    pushAgentIntervals(broadcaster, 30, 1);
    return makeDescriptor();
  };
  await broadcaster._handleAgentReportMessage(
    ws, '{"metrics":{"cpu":10},"config_schema":7}', ws.deserializeAttachment()
  );
  assert.equal(ws.sent[1].persisted, false);
  assert.equal(ws.sent[1].nextD1WriteAfterMs, 2000);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 2000);
});

test('WSS 生成配置回执期间再次推送配置，实时 ack 采用最新 WSS 间隔', async () => {
  const ws = makeAgentSocket({ configSchema: '7', lastD1WriteTs: Date.now() });
  const frontend = { deserializeAttachment: () => ({ scope: 'server-1' }), send() {} };
  const broadcaster = makeBroadcaster([ws, frontend]);
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  broadcaster._loadAgentConfigDescriptor = async () => {
    await Promise.resolve();
    pushAgentIntervals(broadcaster, 30, 1);
    return makeDescriptor();
  };
  await broadcaster._handleAgentReportMessage(
    ws, '{"metrics":{"cpu":10},"config_schema":7}', ws.deserializeAttachment()
  );
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack']);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 1000);
  assert.equal(ws.sent[1].has_config, undefined);
  assert.equal(ws.deserializeAttachment().reportIntervalMs, 30_000);
  assert.equal(ws.deserializeAttachment().wssReportIntervalMs, 1000);
});

test('WSS agent config push keeps legacy schema without connection mode', () => {
  const sent = [];
  const ws = {
    deserializeAttachment() {
      return {
        kind: 'agent-report',
        authenticated: true,
        serverId: 'server-1',
        configSchema: '3',
        configMd5: 'none'
      };
    },
    send(message) {
      sent.push(JSON.parse(message));
    }
  };
  const broadcaster = makeBroadcaster([ws]);
  const descriptors = new Map([
    [7, makeDescriptor('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 7)],
    [5, makeDescriptor('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 5)],
    [4, makeDescriptor('dddddddddddddddddddddddddddddddd', 4)],
    [3, makeDescriptor('cccccccccccccccccccccccccccccccc', 3)]
  ]);

  const result = broadcaster._pushAgentConfigFrame('server-1', descriptors);

  assert.deepEqual(result, { matched: 1, delivered: 1 });
  assert.equal(sent[0].config_schema, 3);
  assert.equal(sent[0].body, makeDescriptor('cccccccccccccccccccccccccccccccc', 3).serialized);
  assert.equal(Object.prototype.hasOwnProperty.call(sent[0].payload, 'connection_mode'), false);
});

test('WSS agent config descriptor force refreshes site settings', async () => {
  let wssReportEnabled = 'true';
  const broadcaster = makeBroadcaster([], {
    DB: makeSettingsDb(() => ({ wss_report_enabled: wssReportEnabled }))
  });
  broadcaster._getAgentServerDetail = async () => ({
    id: 'server-1',
    collect_interval: 0,
    report_interval: 60,
    reset_day: 1,
    connection_mode: 'auto'
  });

  let descriptor = await broadcaster._loadAgentConfigDescriptor('server-1', true, 4);
  assert.equal(descriptor.config.connection_mode, 'auto');

  wssReportEnabled = 'false';
  descriptor = await broadcaster._loadAgentConfigDescriptor('server-1', true, 4);
  assert.equal(descriptor.config.connection_mode, 'http');
});

test('agent report mode change closes existing Agent WSS when disabled', async () => {
  const sent = [];
  const closed = [];
  const agentWs = {
    deserializeAttachment() {
      return {
        kind: 'agent-report',
        authenticated: true,
        serverId: 'server-1'
      };
    },
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push({ code, reason });
    }
  };
  const frontendWs = {
    deserializeAttachment() {
      return { scope: 'all' };
    },
    send() {
      throw new Error('frontend socket should not receive agent mode messages');
    },
    close() {
      throw new Error('frontend socket should not be closed');
    }
  };
  const broadcaster = makeBroadcaster([agentWs, frontendWs], {
    DB: makeSettingsDb({ wss_report_enabled: 'false' })
  });

  const response = await broadcaster._handleAgentConfigChanged(new Request('http://internal/agent-config-changed', {
    method: 'POST',
    body: JSON.stringify({ agentReportModeChanged: true })
  }));
  const body = await response.json();

  assert.deepEqual(body, {
    ok: true,
    wssReportEnabled: false,
    matched: 1,
    closed: 1
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'error');
  assert.equal(sent[0].code, 409);
  assert.equal(sent[0].text, 'wss_disabled');
  assert.equal(sent[0].connection_mode, 'http');
  assert.deepEqual(closed, [{
    code: 1013,
    reason: 'wss_disabled'
  }]);
});

test('Agent WSS closes on the first report after entering a disabled UTC hour', async () => {
  clearSiteSettingsCache();
  const currentHour = new Date().getUTCHours();
  const sent = [];
  const closed = [];
  let attachment = {
    kind: 'agent-report',
    authenticated: true,
    serverId: 'server-1',
    wssScheduleCheckAfter: Date.now() - 1
  };
  const ws = {
    serializeAttachment(value) {
      attachment = value;
    },
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push({ code, reason });
    }
  };
  const broadcaster = makeBroadcaster([], {
    DB: makeSettingsDb({
      wss_report_enabled: 'true',
      wss_report_hours: [(currentHour + 1) % 24]
    })
  });

  await broadcaster._handleAgentReportMessage(ws, JSON.stringify({ metrics: { cpu: 1 } }), attachment);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'error');
  assert.equal(sent[0].code, 409);
  assert.equal(sent[0].text, 'wss_schedule_inactive');
  assert.equal(sent[0].connection_mode, 'http');
  assert.deepEqual(closed, [{
    code: 1013,
    reason: 'wss_schedule_inactive'
  }]);
});

test('batch push latestReportOnly keeps latest report updates without subscribers', async () => {
  const broadcaster = makeBroadcaster([]);
  const response = await broadcaster.fetch(new Request('http://internal/batch-push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      latestReportOnly: true,
      updates: [{
        serverId: 'server-1',
        samples: [
          { ts: 1_000, payload: { cpu: 10, net_in_speed: 100 } },
          { ts: 2_000, payload: { cpu: 20, net_in_speed: 200 } }
        ]
      }]
    })
  }));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.latestReportOnly, true);
  assert.equal(body.subscribers, 0);

  const latestResponse = await broadcaster.fetch(new Request('http://internal/latest-report-updates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverIds: ['server-1'] })
  }));
  const latest = await latestResponse.json();

  assert.equal(latestResponse.status, 200);
  assert.equal(latest.updates.length, 1);
  assert.equal(latest.updates[0].serverId, 'server-1');
  assert.equal(latest.updates[0].samples.length, 2);
  assert.deepEqual(latest.updates[0].samples.map(sample => sample.data.cpu), [10, 20]);
  assert.equal(Number.isFinite(latest.updates[0].reportAgeMs), true);
});

test('Agent WSS batches all-scope subscribers while single-server subscribers stay realtime', async () => {
  const allMessages = [];
  const singleMessages = [];
  const makeFrontendSocket = (attachment, messages) => ({
    deserializeAttachment() {
      return attachment;
    },
    send(message) {
      messages.push(JSON.parse(message));
    }
  });
  const broadcaster = makeBroadcaster([
    makeFrontendSocket({ scope: 'all', serverIds: ['server-1', 'server-2'] }, allMessages),
    makeFrontendSocket({ scope: 'server-1', serverIds: [] }, singleMessages)
  ]);

  await broadcaster._ingestRealtimeUpdates([{
    serverId: 'server-1',
    samples: [{ ts: 2_000, data: { cpu: 20 } }]
  }], 10_000, { batchFrontend: true });
  await broadcaster._ingestRealtimeUpdates([{
    serverId: 'server-1',
    samples: [{ ts: 1_000, data: { cpu: 10 } }]
  }, {
    serverId: 'server-2',
    samples: [{ ts: 3_000, data: { cpu: 30 } }]
  }], 20_000, { batchFrontend: true });

  assert.equal(allMessages.length, 0);
  assert.equal(singleMessages.length, 2);
  assert.deepEqual(singleMessages.map(message => message.updates[0].samples[0].data.cpu), [20, 10]);
  assert.equal(singleMessages.every(message => message.updates.length === 1), true);
  assert.notEqual(broadcaster.frontendBroadcastTimer, null);

  broadcaster._flushFrontendBroadcastBatch();

  assert.equal(allMessages.length, 1);
  assert.equal(allMessages[0].type, 'batchUpdate');
  assert.equal(allMessages[0].ts, 20_000);
  assert.deepEqual(allMessages[0].updates.map(update => update.serverId), ['server-1', 'server-2']);
  assert.deepEqual(allMessages[0].updates[0].samples.map(sample => sample.ts), [1_000, 2_000]);
  assert.deepEqual(allMessages[0].updates[0].samples.map(sample => sample.data.cpu), [10, 20]);

  assert.equal(singleMessages.length, 2);
  assert.equal(broadcaster.pendingFrontendBroadcasts.size, 0);
  assert.equal(broadcaster.frontendBroadcastTimer, null);
});

test('Agent WSS frontend batch queue stays idle without frontend subscribers', () => {
  const broadcaster = makeBroadcaster([]);

  broadcaster._queueFrontendBroadcastBatch([{
    serverId: 'server-1',
    samples: [{ ts: 1_000, data: { cpu: 10 } }]
  }], 10_000);

  assert.equal(broadcaster.pendingFrontendBroadcasts.size, 0);
  assert.equal(broadcaster.frontendBroadcastTimer, null);
});

test('resource alert rule batches are capped at 20 rules', () => {
  const broadcaster = makeBroadcaster();
  const makeRule = index => ({
    ruleId: `rule-${index}`,
    serverIds: ['server-1'],
    mode: 'average',
    windowMinutes: 5,
    thresholds: { cpuPercent: 80 }
  });

  assert.equal(
    broadcaster._normalizeResourceAlertEvaluationRules(Array.from({ length: 20 }, (_, index) => makeRule(index))).ok,
    true
  );
  assert.equal(
    broadcaster._normalizeResourceAlertEvaluationRules(Array.from({ length: 21 }, (_, index) => makeRule(index))).ok,
    false
  );
});

test('resource alert batch evaluation returns results per rule', async () => {
  const broadcaster = makeBroadcaster();
  const now = Date.now();
  const currentMinute = Math.floor(now / 60_000) * 60_000;
  const samples = [];
  for (let index = 4; index >= 0; index--) {
    const ts = currentMinute - index * 60_000;
    samples.push({
      ts,
      minuteTs: ts,
      cpu: 90,
      ram: 30,
      disk: 40,
      netIn: 0,
      netOut: 0,
      netTotal: 0
    });
  }
  broadcaster.resourceAlertWindows.set('server-1', { samples });

  const result = await broadcaster._evaluateResourceAlertRules([
    {
      ruleId: 'cpu-rule',
      serverIds: ['server-1'],
      mode: 'average',
      windowMinutes: 5,
      thresholds: { cpuPercent: 80 }
    },
    {
      ruleId: 'ram-rule',
      serverIds: ['server-1'],
      mode: 'average',
      windowMinutes: 5,
      thresholds: { ramPercent: 80 }
    }
  ]);

  const byRule = new Map(result.results.map(item => [item.ruleId, item]));
  assert.equal(byRule.get('cpu-rule').alerts.length, 1);
  assert.deepEqual(byRule.get('cpu-rule').evaluatedServerIds, ['server-1']);
  assert.equal(byRule.get('ram-rule').alerts.length, 0);
  assert.deepEqual(byRule.get('ram-rule').evaluatedServerIds, ['server-1']);
});

test('resource alert evaluation supports tcp and udp connection counts', async () => {
  const broadcaster = makeBroadcaster();
  const now = Date.now();
  const currentMinute = Math.floor(now / 60_000) * 60_000;
  const samples = [];
  for (let index = 4; index >= 0; index--) {
    const ts = currentMinute - index * 60_000;
    samples.push({
      ts,
      minuteTs: ts,
      cpu: 10,
      ram: 10,
      disk: 10,
      netIn: 0,
      netOut: 0,
      netTotal: 0,
      tcpConn: 1200,
      udpConn: 300
    });
  }
  broadcaster.resourceAlertWindows.set('server-1', { samples });

  const result = await broadcaster._evaluateResourceAlertRules([
    {
      ruleId: 'tcp-rule',
      serverIds: ['server-1'],
      mode: 'average',
      windowMinutes: 5,
      thresholds: { tcpConn: 1000 }
    },
    {
      ruleId: 'udp-rule',
      serverIds: ['server-1'],
      mode: 'average',
      windowMinutes: 5,
      thresholds: { udpConn: 1000 }
    }
  ]);

  const byRule = new Map(result.results.map(item => [item.ruleId, item]));
  assert.equal(byRule.get('tcp-rule').alerts.length, 1);
  assert.equal(byRule.get('tcp-rule').alerts[0].metrics[0].metric, 'tcpConn');
  assert.equal(byRule.get('tcp-rule').alerts[0].metrics[0].triggerValue, 1200);
  assert.equal(byRule.get('udp-rule').alerts.length, 0);
  assert.deepEqual(byRule.get('udp-rule').evaluatedServerIds, ['server-1']);
});

test('resource alert evaluation skips nodes without connection count samples', async () => {
  const broadcaster = makeBroadcaster();
  const now = Date.now();
  const currentMinute = Math.floor(now / 60_000) * 60_000;
  const samples = [];
  for (let index = 4; index >= 0; index--) {
    const ts = currentMinute - index * 60_000;
    samples.push({
      ts,
      minuteTs: ts,
      cpu: 90,
      ram: 10,
      disk: 10,
      netIn: 0,
      netOut: 0,
      netTotal: 0,
      tcpConn: null,
      udpConn: null
    });
  }
  broadcaster.resourceAlertWindows.set('server-1', { samples });

  const result = await broadcaster._evaluateResourceAlertRules([
    {
      ruleId: 'tcp-rule',
      serverIds: ['server-1'],
      mode: 'average',
      windowMinutes: 5,
      thresholds: { tcpConn: 1000 }
    }
  ]);

  assert.equal(result.results[0].alerts.length, 0);
  assert.deepEqual(result.results[0].evaluatedServerIds, []);
});

test('resource alert notification payloads group metrics by server and split long batches', () => {
  const alertNodes = [];
  alertNodes.push({
    rule: { name: 'CPU Alert', intervalMinutes: '5' },
    server: { name: 'shared-server' },
    alert: {
      mode: 'average',
      metrics: [{ metric: 'cpu', mode: 'average', threshold: 1, current: 1.05, triggerValue: 1.05 }]
    }
  });
  alertNodes.push({
    rule: { name: 'RAM Alert', intervalMinutes: '5' },
    server: { name: 'shared-server' },
    alert: {
      mode: 'average',
      metrics: [{ metric: 'ram', mode: 'average', threshold: 1, current: 42.7, triggerValue: 42.7 }]
    }
  });
  for (let index = 0; index < 180; index++) {
    alertNodes.push({
      rule: { name: 'RAM Alert', intervalMinutes: '5' },
      server: { name: `ram-server-${String(index).padStart(2, '0')}` },
      alert: {
        mode: 'average',
        metrics: [{ metric: 'ram', mode: 'average', threshold: 1, current: 80, triggerValue: 80 }]
      }
    });
  }
  alertNodes.push({
    rule: { name: 'CPU Alert', intervalMinutes: '5' },
    server: { name: 'cpu-server' },
    alert: {
      mode: 'average',
      metrics: [{ metric: 'cpu', mode: 'average', threshold: 1, current: 90, triggerValue: 90 }]
    }
  });

  const payloads = buildResourceAlertNotificationPayloads(alertNodes, [], '2026/08/20 12:00:00');

  assert.equal(payloads.length > 1, true);
  assert.equal(payloads.some(payload => payload.msg.includes('shared-server  CPU 1.05%  RAM 42.7%')), true);
  assert.equal(payloads.some(payload => payload.msg.includes('cpu-server  CPU 90.0%')), true);
  assert.equal(payloads.every(payload => payload.msg.length <= 3200), true);
});

test('legacy default notification template normalizes to concise default', () => {
  const legacy = '{{emoji}}【CF Server Monitor】{{event}}\n服务器: {{client}}\n详情:\n{{message}}\n时间: {{time}}';
  const previousConcise = '{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n时间: {{time}}';
  assert.equal(normalizeNotificationTemplate(legacy), DEFAULT_NOTIFICATION_TEMPLATE);
  assert.equal(normalizeNotificationTemplate(previousConcise), DEFAULT_NOTIFICATION_TEMPLATE);
  assert.equal(DEFAULT_NOTIFICATION_TEMPLATE.includes('服务器:'), false);
  assert.equal(DEFAULT_NOTIFICATION_TEMPLATE.includes('时间:'), false);
  assert.equal(DEFAULT_NOTIFICATION_TEMPLATE.includes('{{message}}'), true);
});

test('resource alert rule ids remain unique when duplicate ids are already max length', () => {
  const id = 'a'.repeat(64);
  const rules = normalizeResourceAlertRules([
    { id, metric: 'cpu', threshold: 80, servers: ['server-1'], intervalMinutes: 5 },
    { id, metric: 'ram', threshold: 80, servers: ['server-1'], intervalMinutes: 5 }
  ]);

  assert.equal(rules.length, 2);
  assert.notEqual(rules[0].id, rules[1].id);
  assert.equal(rules.every(rule => rule.id.length <= 64), true);
});

test('resource alert cache accepts payload samples from WSS broadcasts', async () => {
  const broadcaster = makeBroadcaster();
  const now = Date.now();
  const currentMinute = Math.floor(now / 60_000) * 60_000;

  await broadcaster._cacheResourceAlertSamples([{
    serverId: 'server-1',
    samples: [
      {
        ts: currentMinute - 60_000,
        payload: {
          cpu: 90,
          ram_total: 100,
          ram_used: 90,
          disk_total: 100,
          disk_used: 40,
          net_in_speed: 0,
          net_out_speed: 0
        }
      },
      {
        ts: currentMinute,
        payload: {
          cpu: 92,
          ram_total: 100,
          ram_used: 91,
          disk_total: 100,
          disk_used: 40,
          net_in_speed: 0,
          net_out_speed: 0
        }
      }
    ]
  }], now);

  const result = broadcaster._evaluateResourceAlertRule({
    ruleId: 'cpu-ram-rule',
    serverIds: ['server-1'],
    mode: 'average',
    windowMinutes: 5,
    thresholds: {
      cpuPercent: 80,
      ramPercent: 80
    }
  }, now);

  assert.deepEqual(result.evaluatedServerIds, ['server-1']);
  assert.equal(result.alerts.length, 1);
  assert.deepEqual(result.alerts[0].metrics.map(metric => metric.metric), ['cpu', 'ram']);
});

test('history metrics apply configured aggregation policies to batched POST samples', () => {
  const samples = [
    {
      ts: 1,
      metrics: {
        cpu: 20,
        ping_ct: 10,
        net_in_speed: 1024,
        net_out_speed: 2048,
        tcp_conn: 10,
        net_rx: 1000,
        disk: { read_bps: 1024 }
      }
    },
    {
      ts: 2,
      metrics: {
        cpu: 30,
        ping_ct: 20,
        net_in_speed: 40 * 1024 * 1024,
        net_out_speed: 4096,
        tcp_conn: 30,
        net_rx: 2000,
        disk: { read_bps: 80 * 1024 * 1024 }
      }
    },
    {
      ts: 3,
      metrics: {
        cpu: 40,
        ping_ct: 30,
        net_in_speed: 8192,
        net_out_speed: 8 * 1024 * 1024,
        tcp_conn: 20,
        net_rx: 3000,
        disk: { read_bps: 4 * 1024 * 1024 }
      }
    }
  ];

  const metrics = getHistoryMetrics({
    metrics: {
      cpu: 10,
      net_in_speed: 512,
      net_out_speed: 512
    }
  }, samples, samples[samples.length - 1]);

  assert.equal(metrics.cpu, 30);
  assert.equal(metrics.ping_ct, 20);
  assert.equal(metrics.net_in_speed, 40 * 1024 * 1024);
  assert.equal(metrics.net_out_speed, 8 * 1024 * 1024);
  assert.equal(metrics.tcp_conn, 30);
  assert.equal(metrics.net_rx, 3000);
  assert.equal(metrics.disk_read_bps, 80 * 1024 * 1024);
  assert.equal(metrics.disk.read_bps, 80 * 1024 * 1024);
});

for (const [elapsedMs, shouldPersist] of [
  [28_000, false], [29_000, false], [29_199, false],
  [29_200, true], [29_500, true], [30_000, true]
]) {
  test(`WSS 首帧写入耗时 120ms，间隔 ${elapsedMs}ms 的第二帧${shouldPersist ? '落库' : '等待'}`, async t => {
    const start = Date.UTC(2026, 0, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const writes = [];
    const db = {
      prepare() { return this; },
      bind() { return this; },
      async run() {
        writes.push(now);
        now += 120;
        return { meta: { changes: 1 } };
      }
    };
    const broadcaster = makeBroadcaster([], { DB: db });
    const ws = makeAgentSocket();
    const persist = () => broadcaster._persistAgentHistoryIfDue(ws, ws.deserializeAttachment(), {
      serverId: 'server-1', historyPartitionId: 42, metrics: { cpu: 10 }, timestamp: now
    });

    const first = await persist();
    assert.equal(first.persisted, true);
    assert.equal(first.nextD1WriteAfterMs, 29_880);
    assert.equal(broadcaster.agentHistoryWrites.get('server-1').lastD1WriteTs, start);
    assert.equal(ws.deserializeAttachment().lastD1WriteTs, start);

    now = start + elapsedMs;
    const second = await persist();
    assert.equal(second.persisted, shouldPersist);
    assert.deepEqual(writes, shouldPersist ? [start, start + elapsedMs] : [start]);
    if (!shouldPersist) {
      assert.equal(second.flushing, false);
      assert.equal(second.throttled, true);
      assert.equal(second.nextD1WriteAfterMs, 30_000 - elapsedMs);
    }
  });
}

test('saveMetricsHistory 正常写入和补列重试均返回实际结果，重试失败时记录错误', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const db = makeHistoryDb(async () => ({ success: true }));
  assert.equal(await saveMetricsHistory(db, 'server-1', 42, { cpu: 10 }), true);
  for (const retrySucceeds of [true, false]) {
    let inserted = 0;
    let altered = 0;
    const db = {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() { return null; },
          async all() {
            return { results: HISTORY_INSERT_COLUMNS.filter(name => name !== 'ip_v4').map(name => ({ name })) };
          },
          async run() {
            if (/ALTER TABLE metrics_history ADD COLUMN ip_v4/.test(sql)) {
              altered++;
              return { success: true };
            }
            if (++inserted === 1) throw new Error('table metrics_history has no column named ip_v4');
            if (!retrySucceeds) throw new Error('D1 retry failed');
            return { success: true };
          }
        };
      }
    };
    assert.equal(await saveMetricsHistory(db, 'server-1', 42, { cpu: 10 }), retrySucceeds);
    assert.equal(altered, 1);
    assert.equal(inserted, 2);
  }
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(error.mock.callCount(), 1);
  assert.match(error.mock.calls[0].arguments[1].message, /D1 retry failed/);
});

test('WSS D1 写入被拒绝时保留并发样本，空闲 5 秒后合并重试', async t => {
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const error = t.mock.method(console, 'error', () => {});
  const lastD1WriteTs = now - 30_000;
  const ws = makeAgentSocket({ lastD1WriteTs });
  let rejectFirst;
  const attempts = [];
  const db = makeHistoryDb(row => {
    attempts.push(row);
    if (attempts.length === 1) return new Promise((_, reject) => { rejectFirst = reject; });
    return { success: true };
  });
  const broadcaster = makeBroadcaster([], { DB: db });
  broadcaster.state.waitUntil = t.mock.fn();
  broadcaster._getAgentServerDetail = async () => null;
  broadcaster.agentHistoryWrites.set('server-1', { lastD1WriteTs });
  const persist = cpu => broadcaster._persistAgentHistoryIfDue(ws, ws.deserializeAttachment(), {
    serverId: 'server-1', historyPartitionId: 42, metrics: { cpu }, timestamp: now
  });

  const first = persist(10);
  const concurrent = await persist(20);
  assert.deepEqual(concurrent, { persisted: false, nextD1WriteAfterMs: 0, flushing: true, throttled: false });
  rejectFirst(new Error('D1_ERROR: insert failed'));
  const failed = await first;
  assert.deepEqual(failed, { persisted: false, nextD1WriteAfterMs: 5000, flushing: false, throttled: false });
  assert.equal(error.mock.callCount(), 1);
  assert.equal(broadcaster.state.waitUntil.mock.callCount(), 0);
  const state = broadcaster.agentHistoryWrites.get('server-1');
  assert.equal(state.lastD1WriteTs, lastD1WriteTs);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, lastD1WriteTs);
  assert.equal(state.flushing, false);
  assert.deepEqual(state.pendingHistoryAggregate.avg.cpu, { sum: 30, count: 2 });
  const retryAfterMs = broadcaster._getAgentNextWssReportAfterMs(2000, 30_000, false, failed);
  assert.equal(retryAfterMs, 5000);

  now += retryAfterMs;
  const retry = await persist(60);
  assert.equal(retry.persisted, true);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1][HISTORY_INSERT_COLUMNS.indexOf('cpu')], 30);
  assert.equal(state.lastD1WriteTs, now);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, now);
  assert.equal(state.pendingHistoryAggregate, undefined);
  assert.equal(broadcaster.state.waitUntil.mock.callCount(), 1);
});

test('WSS D1 返回 success:false 时保留连接，并发配置推送不改变 5 秒重试间隔', async t => {
  const error = t.mock.method(console, 'error', () => {});
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  const db = makeHistoryDb(async () => {
    pushAgentIntervals(broadcaster, 30, 1);
    return { success: false, error: 'D1 write failed' };
  });
  const broadcaster = makeBroadcaster([ws], { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  await broadcaster._handleAgentReportMessage(ws, '{"metrics":{"cpu":10}}', ws.deserializeAttachment());
  assert.equal(error.mock.callCount(), 1);
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack']);
  assert.equal(ws.sent[1].persisted, false);
  assert.equal(ws.sent[1].nextD1WriteAfterMs, 5000);
  assert.equal(ws.sent[1].nextWssReportAfterMs, 5000);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, undefined);
});

test('WSS 失败帧等待配置回执期间收到推送且第二帧成功，仍保留 5 秒重试', async t => {
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const error = t.mock.method(console, 'error', () => {});
  const ws = makeAgentSocket({ configSchema: '7', reportIntervalMs: 60_000 });
  let attempts = 0;
  const db = makeHistoryDb(async () => (++attempts === 1
    ? { success: false, error: 'D1 write failed' }
    : { success: true }));
  const broadcaster = makeBroadcaster([ws], { DB: db });
  broadcaster._getAgentServerDetail = async () => ({ history_partition_id: 42 });
  let startAck;
  const ackStarted = new Promise(resolve => { startAck = resolve; });
  let finishAck;
  broadcaster._loadAgentConfigDescriptor = () => new Promise(resolve => {
    finishAck = resolve;
    startAck();
  });

  const first = broadcaster._handleAgentReportMessage(
    ws, '{"metrics":{"cpu":10},"config_schema":7}', ws.deserializeAttachment()
  );
  await ackStarted;
  assert.equal(error.mock.callCount(), 1);
  assert.equal(pushAgentIntervals(broadcaster, 30, 1).delivered, 1);
  now += 1000;
  await broadcaster._handleAgentReportMessage(ws, '{"metrics":{"cpu":20}}', ws.deserializeAttachment());
  assert.equal(attempts, 2);
  assert.equal(ws.sent[1].persisted, true);
  assert.equal(broadcaster.agentHistoryWrites.get('server-1').lastD1WriteTs, now);

  finishAck({ ...makeDescriptor(), ua: 'old-agent' });
  await first;
  assert.deepEqual(ws.sent.map(frame => frame.type), ['config', 'ack', 'ack']);
  assert.deepEqual(ws.sent[2], {
    type: 'ack', ts: now, persisted: false, nextD1WriteAfterMs: 5000, nextWssReportAfterMs: 5000
  });
});

test('WSS 写入期间发生时钟回拨或超时，剩余等待时间保持在本周期内', async t => {
  const receivedAt = Date.UTC(2026, 0, 1);
  let now = receivedAt;
  t.mock.method(Date, 'now', () => now);
  for (const [elapsedMs, expectedMs] of [[-250, 30_000], [31_000, 0]]) {
    const ws = makeAgentSocket();
    const db = makeHistoryDb(async () => {
      now = receivedAt + elapsedMs;
      return { success: true };
    });
    const broadcaster = makeBroadcaster([], { DB: db });
    const result = await broadcaster._persistAgentHistoryIfDue(ws, ws.deserializeAttachment(), {
      serverId: 'server-1', historyPartitionId: 42, metrics: { cpu: 10 }, receivedAt
    });
    assert.equal(result.persisted, true);
    assert.equal(result.nextD1WriteAfterMs, expectedMs);
    assert.equal(ws.deserializeAttachment().lastD1WriteTs, receivedAt);
  }
});

test('WSS 历史写入抛错时保留聚合样本且不推进写入时间', async () => {
  const broadcaster = makeBroadcaster();
  const lastD1WriteTs = Date.now() - 30_000;
  const ws = makeAgentSocket({ lastD1WriteTs });
  broadcaster.agentHistoryWrites.set('server-1', { lastD1WriteTs });

  await assert.rejects(broadcaster._persistAgentHistoryIfDue(ws, ws.deserializeAttachment(), {
    serverId: 'server-1', historyPartitionId: 0, metrics: { cpu: 10 }
  }), /Invalid history partition id/);
  const state = broadcaster.agentHistoryWrites.get('server-1');
  assert.equal(state.lastD1WriteTs, lastD1WriteTs);
  assert.equal(ws.deserializeAttachment().lastD1WriteTs, lastD1WriteTs);
  assert.equal(state.flushing, false);
  assert.deepEqual(state.pendingHistoryAggregate.avg.cpu, { sum: 10, count: 1 });
});

test('WSS history persistence carries pending history aggregates into next D1 write', async () => {
  const savedRows = [];
  const db = {
    prepare() {
      return {
        bind(...args) {
          return {
            async run() {
              savedRows.push(args);
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
  const broadcaster = makeBroadcaster([], { DB: db });
  const originalNow = Date.now;
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  let attachment = {
    reportIntervalMs: 60_000,
    lastD1WriteTs: now
  };
  const ws = {
    deserializeAttachment() {
      return attachment;
    },
    serializeAttachment(value) {
      attachment = value;
    }
  };

  try {
    Date.now = () => now;
    const skipped = await broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: {
        cpu: 10,
        net_in_speed: 40 * 1024 * 1024,
        net_out_speed: 3 * 1024 * 1024
      },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 60_000
    });

    assert.equal(skipped.persisted, false);
    assert.equal(savedRows.length, 0);

    now += 61_000;
    const persisted = await broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: {
        cpu: 12,
        net_in_speed: 128 * 1024,
        net_out_speed: 9 * 1024 * 1024
      },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 60_000
    });

    assert.equal(persisted.persisted, true);
    assert.equal(savedRows.length, 1);
    assert.equal(savedRows[0][4], 11);
    assert.equal(savedRows[0][6], 40 * 1024 * 1024);
    assert.equal(savedRows[0][7], 9 * 1024 * 1024);
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        broadcaster.agentHistoryWrites.get('server-1'),
        'pendingHistoryAggregate'
      ),
      false
    );
  } finally {
    Date.now = originalNow;
  }
});

test('WSS history persistence 在探针未上报 IP 时用握手来源 IP 按地址族补位', async () => {
  const savedRows = [];
  const db = {
    prepare() {
      return {
        bind(...args) {
          return {
            async run() {
              savedRows.push(args);
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
  const broadcaster = makeBroadcaster([], { DB: db });
  const originalNow = Date.now;
  const now = Date.UTC(2026, 0, 1, 0, 0, 0);
  let attachment = {
    reportIntervalMs: 60_000,
    lastD1WriteTs: now - 61_000,
    clientIp: '2001:db8::1'
  };
  const ws = {
    deserializeAttachment() {
      return attachment;
    },
    serializeAttachment(value) {
      attachment = value;
    }
  };

  try {
    Date.now = () => now;
    const result = await broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: { cpu: 10, ip_v4: '0', ip_v6: '0' },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 60_000
    });

    assert.equal(result.persisted, true);
    const row = savedRows[0];
    assert.equal(row[HISTORY_INSERT_COLUMNS.indexOf('ip_v4')], '0');
    assert.equal(row[HISTORY_INSERT_COLUMNS.indexOf('ip_v6')], '2001:db8::1');
  } finally {
    Date.now = originalNow;
  }
});

test('WSS history persistence keeps samples received during a D1 flush for the next write', async () => {
  const savedRows = [];
  let releaseFirstRun = null;
  let holdNextRun = true;
  const db = {
    prepare() {
      return {
        bind(...args) {
          return {
            async run() {
              savedRows.push(args);
              if (holdNextRun) {
                holdNextRun = false;
                return new Promise(resolve => {
                  releaseFirstRun = () => resolve({ meta: { changes: 1 } });
                });
              }
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
  const broadcaster = makeBroadcaster([], { DB: db });
  const originalNow = Date.now;
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  let attachment = {
    reportIntervalMs: 30_000,
    lastD1WriteTs: now - 31_000
  };
  const ws = {
    deserializeAttachment() {
      return attachment;
    },
    serializeAttachment(value) {
      attachment = value;
    }
  };

  try {
    Date.now = () => now;
    const firstWrite = broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: {
        cpu: 10,
        net_in_speed: 10 * 1024,
        net_out_speed: 1024
      },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 30_000
    });

    await Promise.resolve();
    assert.equal(savedRows.length, 1);
    assert.equal(broadcaster.agentHistoryWrites.get('server-1').flushing, true);

    now += 1_000;
    const skippedDuringFlush = await broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: {
        cpu: 12,
        net_in_speed: 5 * 1024 * 1024,
        net_out_speed: 1024
      },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 30_000
    });

    assert.equal(skippedDuringFlush.persisted, false);
    assert.equal(skippedDuringFlush.flushing, true);
    assert.equal(skippedDuringFlush.nextD1WriteAfterMs, 0);
    assert.equal(broadcaster._getAgentNextWssReportAfterMs(2000, 30_000, false, skippedDuringFlush), 30_000);
    assert.equal(savedRows.length, 1);
    assert.equal(
      broadcaster.agentHistoryWrites.get('server-1').pendingHistoryAggregate.max.net_in_speed,
      5 * 1024 * 1024
    );

    releaseFirstRun();
    const firstResult = await firstWrite;
    assert.equal(firstResult.persisted, true);
    assert.equal(savedRows[0][6], 10 * 1024);

    now += 31_000;
    const secondResult = await broadcaster._persistAgentHistoryIfDue(ws, attachment, {
      serverId: 'server-1',
      historyPartitionId: 42,
      metrics: {
        cpu: 14,
        net_in_speed: 10 * 1024,
        net_out_speed: 2048
      },
      regionCode: 'US',
      timestamp: now,
      agentVersion: 'test',
      reportIntervalMs: 30_000
    });

    assert.equal(secondResult.persisted, true);
    assert.equal(savedRows.length, 2);
    assert.equal(savedRows[1][6], 5 * 1024 * 1024);
  } finally {
    Date.now = originalNow;
  }
});