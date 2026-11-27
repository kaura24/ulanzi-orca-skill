'use strict';

/**
 * com.kbax.orca.deck — Ulanzi D200 13-key controller for Orca
 * (user-approved confirmation layout).
 *
 *   top    codex claude deepseek hydrogen mimo      always open that terminal
 *   middle team pending running finished overview   per-agent confirmation keys
 *   bottom previous next refresh                    navigation / dictation mic
 *
 * Top keys never approve. The middle key for an agent shows idle / manual /
 * blinking on-off; only an eligible open request approved through the reused
 * bridge can be confirmed, and only for the request that key displayed.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { connectWebSocket } = require('./mini-ws.cjs');
const { createStudioLink } = require('./studio.cjs');
const {
  createRenderer,
  AGENT_KEYS,
  CONFIRM_KEYS,
  NAV_KEYS,
  DICTATION_KEY,
  CONFIRM_TO_AGENT,
} = require('./renderer.js');
const { createOrcaAdapter } = require('./orca-adapter.cjs');
const { createBridge } = require('./bridge.cjs');
const { createRuntime } = require('./runtime.cjs');
const { createPermissionReader } = require('./permissions.cjs');
const { createDictationController } = require('./dictation.cjs');
const {
  createConfirmationOrca,
  currentRequestFor,
  requestToken,
} = require('./confirmation.cjs');

const PLUGIN_UUID = 'com.kbax.orca.deck';
const HERE = __dirname;

const DEFAULT_CONFIG = {
  orcaPath: '/Applications/Orca.app/Contents/Resources/bin/orca',
  worktree: '',
  runId: '',
  teamTabId: '',
  coordinatorHandle: '',
  // auto = mirror Orca's own orchestrationCoordinatorApprovalsEnabled setting.
  approvalMode: 'auto',
  approvalDbPath:
    '~/Library/Application Support/orca/profiles/local-default/profile-state.db',
  sqlitePath: '/usr/bin/sqlite3',
  pollMs: 3000,
  blinkMs: 500,
};

function expandHome(value) {
  if (typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function readConfigFile() {
  const file = path.join(HERE, 'config.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return {};
  }
}

function parseApprovalMode(value) {
  if (value === true || value === false) return value;
  const text = String(value ?? 'auto').trim().toLowerCase();
  if (text === 'on' || text === 'true' || text === 'yes') return true;
  if (text === 'off' || text === 'false' || text === 'no') return false;
  return 'auto';
}

function loadConfig(overrides = {}) {
  const env = process.env;
  const config = {
    ...DEFAULT_CONFIG,
    ...readConfigFile(),
    ...overrides,
  };
  if (env.KBAX_ORCA_PATH) config.orcaPath = env.KBAX_ORCA_PATH;
  if (env.KBAX_ORCA_WORKTREE) config.worktree = env.KBAX_ORCA_WORKTREE;
  if (env.KBAX_ORCA_RUN_ID) config.runId = env.KBAX_ORCA_RUN_ID;
  if (env.KBAX_ORCA_TEAM_TAB_ID) config.teamTabId = env.KBAX_ORCA_TEAM_TAB_ID;
  if (env.KBAX_ORCA_COORDINATOR_HANDLE) config.coordinatorHandle = env.KBAX_ORCA_COORDINATOR_HANDLE;
  if (env.KBAX_APPROVAL_MODE) config.approvalMode = env.KBAX_APPROVAL_MODE;
  if (env.KBAX_APPROVAL_DB) config.approvalDbPath = env.KBAX_APPROVAL_DB;
  if (env.KBAX_POLL_MS) config.pollMs = Number(env.KBAX_POLL_MS);
  if (env.KBAX_BLINK_MS) config.blinkMs = Number(env.KBAX_BLINK_MS);

  config.orcaPath = expandHome(config.orcaPath);
  config.worktree = expandHome(config.worktree);
  config.approvalMode = parseApprovalMode(config.approvalMode);
  config.pollMs = Number.isFinite(Number(config.pollMs)) ? Number(config.pollMs) : DEFAULT_CONFIG.pollMs;
  config.blinkMs = Number.isFinite(Number(config.blinkMs)) ? Number(config.blinkMs) : DEFAULT_CONFIG.blinkMs;
  return config;
}

/**
 * Wires Studio events, the confirmation bridge and navigation. Exported for
 * the fake-event smokes so no real Studio or device is involved there.
 */
function createApp({
  config,
  orca,
  permissions,
  dictation,
  sendReturn,
  connect = connectWebSocket,
  url,
  log = () => {},
  onClose = () => {},
} = {}) {
  const blinkMs = config?.blinkMs ?? DEFAULT_CONFIG.blinkMs;
  const pollMs = config?.pollMs ?? DEFAULT_CONFIG.pollMs;
  const addRefreshMs = config?.addRefreshMs ?? 150;

  const studio = createStudioLink({ connectWebSocket: connect, pluginId: PLUGIN_UUID, url });
  const wide = require('./wide-status.cjs').createWideStatus(studio);
  const renderer = createRenderer({
    studio,
    pluginId: PLUGIN_UUID,
    blinkMs,
    onError: (error) => log('render error', error?.message || error),
  });

  // The bridge sees the middle confirm keys and owns approval safety.
  const confirmationOrca = createConfirmationOrca(orca);
  const bridge = createBridge({
    orca: confirmationOrca,
    studio: {
      setKey: (key, spec) => renderer.setConfirmState(key, spec),
    },
  });
  const runtime = createRuntime({
    orca,
    bridge,
    getRawSnapshot: () => confirmationOrca.lastRaw(),
    sendReturn,
    log,
  });

  /** confirm key -> token of the request currently rendered on that key */
  const displayedRequests = new Map();

  let pollTimer = null;
  let addRefreshTimer = null;
  let stopped = false;

  function updateDisplayedRequests() {
    const raw = runtime.getRawSnapshot();
    for (const [key, agent] of Object.entries(CONFIRM_TO_AGENT)) {
      const state = renderer.confirmModeOf(key);
      const current = raw ? currentRequestFor(raw, agent, Date.now()) : null;
      if ((state === 'approval' || state === 'needs-input') && current) {
        displayedRequests.set(key, requestToken(current.request));
      } else {
        displayedRequests.delete(key);
      }
    }
  }

  async function updateTopKeys() {
    const raw = runtime.getRawSnapshot();
    if (!raw || !Array.isArray(raw.panels)) return;
    await Promise.allSettled(
      raw.panels
        .filter((panel) => panel && AGENT_KEYS.includes(panel.key))
        .map((panel) => renderer.setAgentState(panel.key, { state: panel.status || 'offline' })),
    );
  }

  async function refreshNow() {
    try {
      const result = await runtime.refresh();
      wide.update(result?.ok ? result.raw : null);
      await updateTopKeys();
      updateDisplayedRequests();
      if (result && result.ok === false) log('refresh incomplete');
      return result;
    } catch (error) {
      wide.update(null);
      log('refresh failed', error?.message || error);
      return { ok: false, error };
    }
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    if (addRefreshTimer) clearTimeout(addRefreshTimer);
    addRefreshTimer = null;
  }

  // Studio sends one add per key at launch. Refresh once after the batch so a
  // key bound after the first poll still receives its real state.
  function scheduleRefreshAfterAdd() {
    if (stopped) return;
    if (addRefreshTimer) clearTimeout(addRefreshTimer);
    addRefreshTimer = setTimeout(() => {
      addRefreshTimer = null;
      refreshNow();
    }, addRefreshMs);
    if (typeof addRefreshTimer.unref === 'function') addRefreshTimer.unref();
  }

  function stop() {
    stopped = true;
    stopPolling();
    renderer.stopBlink();
    studio.close();
  }

  async function handleRun(message) {
    const context = message?.context;
    const key = renderer.keyForContext(context);
    if (!key) {
      log('unbound', message?.uuid, message?.key, message?.actionid);
      return;
    }

    let result;
    try {
      if (AGENT_KEYS.includes(key)) {
        // Top keys always open their own live terminal, approval or not.
        result = await runtime.pressAgentPanel(key);
       } else if (key === 'previous' && dictation) {
        result = await dictation.press({ focusOnly: true });
      } else if (key === DICTATION_KEY) {
        result = dictation
          ? await dictation.press()
          : { ok: false, code: 'dictation-not-configured' };
      } else if (CONFIRM_KEYS.includes(key)) {
        const mode = renderer.confirmModeOf(key);
        const agent = CONFIRM_TO_AGENT[key];
        const raw = runtime.getRawSnapshot();
        const current = raw ? currentRequestFor(raw, agent, Date.now()) : null;
        const shownToken = displayedRequests.get(key) || null;
        const token = current ? requestToken(current.request) : null;
        if (mode === 'approval' && current && current.approvable && token === shownToken) {
          // Official approval path: the bridge revalidates the displayed IDs.
          result = await bridge.press(key, { requireApproval: true });
        } else if (
          mode === 'needs-input' &&
          current &&
          !current.approvable &&
          token === shownToken
        ) {
          // Manual confirmation: focus, revalidate, then one plain Return.
          result = await runtime.pressManualReturn(key, shownToken);
        } else {
          result = {
            action: 'none',
            ok: false,
            reason: mode ? (token === shownToken ? 'inert' : 'request-changed') : 'not-rendered',
          };
        }
      } else {
        result = await runtime.pressControl(key);
      }
    } catch (error) {
      result = { ok: false, error };
    }

    if (result?.ok === false && result.action === 'approve') {
      studio.showAlert(context);
    }
    if (result?.reason === 'no-panel') studio.toast('해당 상태의 패널이 없습니다');
    if (result?.action === 'manual' && result.ok === true) studio.toast('Return을 한 번 보냈습니다');
    if (key === DICTATION_KEY && result?.ok === false) {
      studio.toast('마이크 토글 중지: ' + (result.code || 'verification failed'));
    }
    if (result?.action === 'manual' && result.ok === false) {
      const labels = {
        'focus-failed': '터미널 포커스 실패',
        'request-changed': '요청이 바뀌어 중지',
        'already-sent': '이미 전달됨',
      };
      if (labels[result.reason]) studio.toast(labels[result.reason]);
    }
    log(
      'press',
      key,
      result?.action || '',
      result?.ok === false ? `failed:${result.reason || result.code || ''}` : 'ok',
    );
  }

  function start() {
    studio.on('connected', () => {
      log('studio connected');
      renderer.startBlink();
      renderer.redrawAll().catch(() => {});
      refreshNow();
      stopPolling();
      pollTimer = setInterval(() => {
        if (!stopped) refreshNow();
      }, pollMs);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    });

    studio.on('add', (message) => {
      if (wide.bind(message)) return scheduleRefreshAfterAdd();
      const key = renderer.bind(message);
      if (!key) return;
      scheduleRefreshAfterAdd();
    });

    studio.on('paramfromapp', (message) => {
      if (wide.bind(message)) return;
      renderer.bind(message);
      renderer.drawContext(message.context).catch(() => {});
    });

    studio.on('setactive', (message) => {
      if (message?.active && wide.bind(message)) return;
      if (message?.active) renderer.drawContext(message.context).catch(() => {});
    });

    studio.on('clear', (message) => {
      const items = Array.isArray(message?.param) ? message.param : [];
      for (const item of items) {
        wide.clear(item?.context);
        if (item && item.context) renderer.unbind(item.context);
      }
    });

    studio.on('run', (message) => {
      handleRun(message);
    });

    studio.on('error', (error) => log('studio error', error?.message || error));

    studio.on('close', () => {
      log('studio closed');
      stop();
      onClose();
    });

    studio.connect();
    return { studio, renderer, runtime };
  }

  return { start, stop, refresh: refreshNow, studio, renderer, runtime, bridge, permissions, dictation };
}

/** Send one plain Return to the focused terminal (raw CR, no other keys). */
function createReturnSender({ config, runCommand }) {
  const argsFor = (handle) => [
    'terminal', 'send', '--environment', 'local', '--terminal', handle, '--text', '\r',
  ];
  if (typeof runCommand === 'function') {
    return (handle) => Promise.resolve(runCommand(config.orcaPath, argsFor(handle)));
  }
  return (handle) =>
    new Promise((resolve, reject) => {
      execFile(
        config.orcaPath,
        argsFor(handle),
        { timeout: 8000 },
        (error) => (error ? reject(error) : resolve()),
      );
    });
}

function main() {
  const log = (...parts) => {
    process.stderr.write(`[kbax-orca-deck] ${parts.map((part) => String(part)).join(' ')}\n`);
  };
  const traces = [];
  const tracePath = path.join(os.tmpdir(), 'kbax-deck-input-' + process.pid + '.json');
  function trace(event) {
    traces.push({ time: Date.now(), ...event });
    if (traces.length > 80) traces.shift();
    try {
      fs.writeFileSync(tracePath, JSON.stringify(traces), { mode: 0o600 });
    } catch {
      /* tracing must never break input */
    }
  }

  const [address = '127.0.0.1', port = '3906'] = process.argv.slice(2);
  const config = loadConfig();
  const permissions = createPermissionReader({
    mode: config.approvalMode,
    dbPath: config.approvalDbPath,
    sqlitePath: config.sqlitePath,
  });
  log('approval permission', permissions.enabled(), `(${permissions.source})`);

  const orca = createOrcaAdapter({
    orcaPath: config.orcaPath,
    worktree: config.worktree,
    runId: config.runId,
    teamTabId: config.teamTabId,
    coordinatorHandle: config.coordinatorHandle,
    coordinatorApprovalEnabled: () => permissions.enabled(),
  });

  // After a confirmed terminal switch, bring the Orca window forward so the
  // user actually sees the panel the key opened.
  const appBundle = path.resolve(config.orcaPath, '../../../..');
  const focusedOrca = {
    ...orca,
    async openPanel(handle) {
      const result = await orca.openPanel(handle);
      if (!result.ok || process.platform !== 'darwin' || !appBundle.endsWith('.app')) return result;
      await new Promise((resolve, reject) => {
        execFile('/usr/bin/open', ['-a', appBundle], (error) => (error ? reject(error) : resolve()));
      });
      return result;
    },
  };

  const dictation = createDictationController({
    orcaPath: config.orcaPath,
    coordinatorHandle: config.coordinatorHandle,
    log,
  });

  const app = createApp({
    config,
    orca: focusedOrca,
    permissions,
    dictation,
    sendReturn: createReturnSender({ config }),
    url: `ws://${address}:${port}`,
    log: (...parts) => {
      log(...parts);
      if (parts[0] !== 'render error') trace({ event: parts.slice(0, 5).map(String) });
    },
    onClose: () => process.exit(0),
  });

  app.studio.on('inputTrace', trace);
  trace({ cmd: 'startup' });
  app.start();
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[kbax-orca-deck] fatal ${error?.stack || error}\n`);
    process.exit(1);
  }
}

module.exports = {
  createApp,
  createReturnSender,
  loadConfig,
  parseApprovalMode,
  PLUGIN_UUID,
  AGENT_KEYS,
  CONFIRM_KEYS,
  NAV_KEYS,
  DICTATION_KEY,
  CONFIRM_TO_AGENT,
  DEFAULT_CONFIG,
};
