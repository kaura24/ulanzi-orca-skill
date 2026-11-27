'use strict';

/**
 * Key renderer for the approved 13-key Orca deck.
 *
 *   top    codex claude deepseek hydrogen mimo  → agent panel keys (always open)
 *   middle team pending running finished overview → status/confirmation keys
 *   bottom previous next refresh                  → navigation + dictation
 *
 * The middle keys are text-only in normal use:
 *   대기 / 작업 중 / 완료 / 연결 끊김 / 상태 미확인 / 확인 필요 / 승인 요청
 * A live official request shows "승인 요청"; a live manual (personOnly or
 * restricted) request shows "확인 필요"; a bare agent needs-input without a
 * structured request also shows "확인 필요" but stays inert.
 * Text is drawn over a transparent 144×144 PNG so no status artwork is needed.
 */
const AGENT_KEYS = ['codex', 'claude', 'deepseek', 'hydrogen', 'mimo'];
const CONFIRM_KEYS = ['team', 'pending', 'running', 'finished', 'overview'];
const NAV_KEYS = ['previous', 'next'];
// The bottom-right key keeps the old `refresh` action UUID but now toggles the
// coordinator chat microphone; its art is the microphone icon.
const DICTATION_KEY = 'refresh';
const ALL_KEYS = [...AGENT_KEYS, ...CONFIRM_KEYS, ...NAV_KEYS, DICTATION_KEY];

const AGENT_TO_CONFIRM = {
  codex: 'team',
  claude: 'pending',
  deepseek: 'running',
  hydrogen: 'finished',
  mimo: 'overview',
};
const CONFIRM_TO_AGENT = Object.fromEntries(
  Object.entries(AGENT_TO_CONFIRM).map(([agent, confirm]) => [confirm, agent]),
);

const AGENT_STATES = new Set([
  'idle',
  'working',
  'needs-input',
  'done',
  'offline',
  'unknown',
  'approval',
]);

const CONFIRM_TEXTS = {
  idle: '대기',
  working: '작업 중',
  done: '완료',
  'needs-input': '확인 필요',
  offline: '연결 끊김',
  unknown: '상태 미확인',
  approval: '승인 요청',
};
const CONFIRM_TEXTURE = './resources/confirm-keys/transparent.png';

function agentFrame(state) {
  if (state === 'unknown') return 'needs-input';
  if (state === 'approval') return 'needs-input';
  return state;
}

function confirmTextOf(state) {
  return CONFIRM_TEXTS[state] || CONFIRM_TEXTS.unknown;
}

function createRenderer({ studio, pluginId, blinkMs = 500, onError = () => {} } = {}) {
  if (!studio || typeof studio.setPathIcon !== 'function') {
    throw new TypeError('createRenderer requires a studio link');
  }
  if (typeof pluginId !== 'string' || !pluginId) {
    throw new TypeError('createRenderer requires pluginId');
  }

  const prefix = `${pluginId}.`;
  const bindings = new Map();
  const agentStates = new Map();
  /** confirm key -> bridge state (approval / needs-input / agent status) */
  const confirmStates = new Map();
  const confirmRendered = new Map();
  let bright = true;
  let timer = null;

  function actionKey(actionUuid) {
    if (typeof actionUuid !== 'string' || !actionUuid.startsWith(prefix)) return null;
    const key = actionUuid.slice(prefix.length);
    return ALL_KEYS.includes(key) ? key : null;
  }

  function contextsFor(key) {
    const list = [];
    for (const binding of bindings.values()) {
      if (binding.key === key) list.push(binding);
    }
    return list;
  }

  function needsAttention(key) {
    const state = agentStates.get(key);
    const confirmation = confirmStates.get(AGENT_TO_CONFIRM[key]);
    return (
      state === 'needs-input' ||
      state === 'approval' ||
      confirmation === 'approval' ||
      confirmation === 'needs-input'
    );
  }

  function agentPath(key) {
    const state = agentStates.get(key) || 'offline';
    const frame = needsAttention(key) ? (bright ? 'approval-on' : 'approval-off') : agentFrame(state);
    return `./resources/agent-keys/${key}-${frame}.png`;
  }

  function drawKey(key) {
    const targets = contextsFor(key);
    if (!targets.length) return Promise.resolve(0);
    if (CONFIRM_KEYS.includes(key)) {
      const state = confirmStates.get(key) || 'unknown';
      const image = './resources/confirm-keys/status-' + state + '.png';
      return Promise.all(
        targets.map((binding) =>
          Promise.resolve(studio.setPathIcon(binding.context, image)).catch((error) => {
            onError(error);
            throw error;
          }),
        ),
      ).then(() => targets.length);
    }
    const path = key === DICTATION_KEY
      ? './resources/control-keys/dictation.png'
      : AGENT_KEYS.includes(key)
        ? agentPath(key)
        : `./resources/control-keys/${key}.png`;
    return Promise.all(
      targets.map((binding) =>
        Promise.resolve(studio.setPathIcon(binding.context, path)).catch((error) => {
          onError(error);
          throw error;
        }),
      ),
    ).then(() => targets.length);
  }

  function bind(message) {
    if (!message || typeof message.context !== 'string') return null;
    const parts = studio.decodeContext(message.context);
    const actionUuid = message.uuid || parts.uuid;
    const actionId = message.actionid || parts.actionid;
    const contextKey = message.key || parts.key;
    const key = actionKey(actionUuid);
    if (!key || !actionId) return null;

    bindings.set(message.context, {
      context: message.context,
      key,
      uuid: actionUuid,
      actionid: actionId,
      studioKey: contextKey,
    });

    if (CONFIRM_KEYS.includes(key)) {
      if (!confirmStates.has(key)) confirmStates.set(key, 'unknown');
      confirmRendered.set(key, false);
    }
    drawKey(key)
      .then(() => {
        if (CONFIRM_KEYS.includes(key)) confirmRendered.set(key, true);
      })
      .catch(() => {
        if (CONFIRM_KEYS.includes(key)) confirmRendered.set(key, false);
      });
    return key;
  }

  function unbind(context) {
    return bindings.delete(context);
  }

  function keyForContext(context) {
    return bindings.get(context)?.key ?? null;
  }

  function drawContext(context) {
    const key = keyForContext(context);
    if (!key) return Promise.resolve(0);
    return drawKey(key);
  }

  /** Top agent key: panel state only. */
  function setAgentState(key, { state } = {}) {
    if (!AGENT_KEYS.includes(key)) throw new Error(`Unknown Ulanzi agent key: ${key}`);
    if (!AGENT_STATES.has(state)) throw new Error(`Unknown key state: ${state}`);
    if (!contextsFor(key).length) throw new Error(`Ulanzi key is unassigned: ${key}`);
    agentStates.set(key, state);
    return drawKey(key);
  }

  /**
   * Bridge-driven middle key. The bridge supplies approval / needs-input /
   * the real agent status. Text is drawn only after a successful write; an
   * unrendered key is never pressable.
   */
  function setConfirmState(key, { state } = {}) {
    if (!CONFIRM_KEYS.includes(key)) throw new Error(`Unknown Ulanzi confirm key: ${key}`);
    if (!AGENT_STATES.has(state)) throw new Error(`Unknown confirm state: ${state}`);
    if (!contextsFor(key).length) throw new Error(`Ulanzi key is unassigned: ${key}`);
    confirmStates.set(key, state);
    confirmRendered.set(key, false);
    return drawKey(key)
      .then(() => {
        confirmRendered.set(key, true);
        return state;
      })
      .catch((error) => {
        confirmRendered.set(key, false);
        throw error;
      });
  }

  /** The displayed bridge state, or null when the text frame did not render. */
  function confirmModeOf(key) {
    if (!CONFIRM_KEYS.includes(key)) return null;
    if (confirmRendered.get(key) !== true) return null;
    return confirmStates.get(key) || null;
  }

  function confirmText(key) {
    return confirmTextOf(confirmStates.get(key) || 'unknown');
  }

  function redrawAll() {
    const keys = [...new Set([...ALL_KEYS, ...bindings.values()].map((item) => item.key || item))];
    return Promise.all(keys.map((key) => drawKey(key)));
  }

  function tick() {
    bright = !bright;
    let changed = false;
    for (const key of AGENT_KEYS) {
      if (!needsAttention(key)) continue;
      changed = true;
      drawKey(key).catch(onError);
    }
    return changed;
  }

  function startBlink() {
    stopBlink();
    timer = setInterval(() => {
      tick();
    }, blinkMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stopBlink() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    bind,
    unbind,
    keyForContext,
    drawContext,
    setAgentState,
    setConfirmState,
    confirmModeOf,
    confirmText,
    redrawAll,
    tick,
    startBlink,
    stopBlink,
    stateOf: (key) => agentStates.get(key) || null,
    contextsFor,
    isBound: (key) => contextsFor(key).length > 0,
    constants: {
      AGENT_KEYS,
      CONFIRM_KEYS,
      NAV_KEYS,
      ALL_KEYS,
      AGENT_TO_CONFIRM,
      CONFIRM_TO_AGENT,
      DICTATION_KEY,
      CONFIRM_TEXTS,
      CONFIRM_TEXTURE,
      agentFrame,
      confirmTextOf,
    },
  };
}

module.exports = {
  createRenderer,
  agentFrame,
  confirmTextOf,
  AGENT_KEYS,
  CONFIRM_KEYS,
  NAV_KEYS,
  ALL_KEYS,
  AGENT_TO_CONFIRM,
  CONFIRM_TO_AGENT,
  AGENT_STATES,
  CONFIRM_TEXTS,
  CONFIRM_TEXTURE,
  DICTATION_KEY,
};
