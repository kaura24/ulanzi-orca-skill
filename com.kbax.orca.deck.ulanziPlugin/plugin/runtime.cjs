'use strict';

/**
 * Deck runtime for the approved layout.
 *
 *   Top agent keys (codex..mimo) always open their own live terminal, even
 *   while a request is waiting; they never approve.
 *
 *   Middle confirmation keys (team..overview) show text status or an approval
 *   request. A live official request is approved through the bridge with its
 *   approval ID. A manual (personOnly/restricted) request focuses that agent's
 *   terminal and sends exactly one normal Return after revalidation; the
 *   selected option is never changed and repeated presses are ignored.
 *
 *   Bottom keys: previous/next navigate live panels; the refresh key toggles
 *   the coordinator chat dictation (handled by app.js/dictation.cjs).
 */

const { currentRequestFor, requestToken } = require('./confirmation.cjs');

const AGENT_ORDER = ['codex', 'claude', 'deepseek', 'hydrogen', 'mimo'];
const CONFIRM_TO_AGENT = {
  team: 'codex',
  pending: 'claude',
  running: 'deepseek',
  finished: 'hydrogen',
  overview: 'mimo',
};
const NAV_KEYS = ['previous', 'next'];

function createRuntime({
  orca,
  bridge,
  getRawSnapshot = () => null,
  sendReturn,
  now = Date.now,
  log = () => {},
} = {}) {
  if (!orca || typeof orca.openPanel !== 'function') {
    throw new TypeError('createRuntime requires an orca adapter');
  }
  if (!bridge || typeof bridge.refresh !== 'function' || typeof bridge.press !== 'function') {
    throw new TypeError('createRuntime requires a bridge');
  }

  let raw = null;
  let lastRefreshAt = 0;
  let refreshing = null;
  let panelIndex = -1;
  /** confirm key -> request token that already received a manual Return */
  const sentManual = new Map();
  /** confirm keys with a manual Return submission in flight */
  const manualInFlight = new Set();

  function clock() {
    const value = typeof now === 'function' ? now() : Date.now();
    return Number.isFinite(value) ? value : Date.now();
  }

  function cleanupSent(at) {
    for (const [key, agent] of Object.entries(CONFIRM_TO_AGENT)) {
      const sent = sentManual.get(key);
      if (!sent) continue;
      const current = currentRequestFor(raw, agent, at);
      const token = current ? requestToken(current.request) : null;
      if (!token || token !== sent) sentManual.delete(key);
    }
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = Promise.resolve()
      .then(() => bridge.refresh())
      .then((result) => {
        const latest = getRawSnapshot();
        raw = result?.snapshot ? latest : null;
        lastRefreshAt = clock();
        cleanupSent(lastRefreshAt);
        return { ...result, raw };
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }

  async function ensureFresh(maxAgeMs = 2000) {
    if (!raw || clock() - lastRefreshAt >= maxAgeMs) return refresh();
    return { ok: true, raw };
  }

  function panelForAgent(key) {
    const panels = raw && Array.isArray(raw.panels) ? raw.panels : [];
    return panels.find((panel) => panel && panel.key === key) || null;
  }

  function livePanels() {
    const panels = raw && Array.isArray(raw.panels) ? raw.panels : [];
    return AGENT_ORDER.map((key) => panels.find((panel) => panel && panel.key === key))
      .filter(
        (panel) =>
          panel &&
          panel.status !== 'offline' &&
          typeof panel.handle === 'string' &&
          panel.handle,
      );
  }

  async function openHandle(handle) {
    try {
      const result = await orca.openPanel(handle);
      if (result?.ok === false) return result;
      if (result?.ok !== true || result.handle !== handle || result.navigated !== true) {
        return { ok: false, code: 'focus-not-confirmed', handle };
      }
      return result;
    } catch (error) {
      return { ok: false, code: 'command-failed', handle, error };
    }
  }

  /** Top key: always open this agent's live terminal, approval or not. */
  async function pressAgentPanel(key) {
    await ensureFresh();
    const panel = panelForAgent(key);
    if (
      !panel ||
      panel.status === 'offline' ||
      typeof panel.handle !== 'string' ||
      !panel.handle
    ) {
      return { action: 'open', ok: false, key, reason: 'no-panel' };
    }
    return { action: 'open', key, ...(await openHandle(panel.handle)) };
  }

  /**
   * Manual confirmation: focus the agent terminal that displayed the request,
   * revalidate before and after focusing, then send one plain Return.
   * Returns only `{ok:false}` without sending on any mismatch.
   *
   * @param {string} key middle confirmation key
   * @param {string} expectedToken token displayed on that key
   */
  async function pressManualReturn(key, expectedToken) {
    const agent = CONFIRM_TO_AGENT[key];
    if (!agent) return { action: 'manual', ok: false, key, reason: 'unknown-confirm' };
    if (!expectedToken) return { action: 'manual', ok: false, key, reason: 'not-displayed' };
    if (sentManual.get(key) === expectedToken) {
      return { action: 'manual', ok: false, key, reason: 'already-sent' };
    }
    if (manualInFlight.has(key)) {
      return { action: 'manual', ok: false, key, reason: 'in-flight' };
    }
    manualInFlight.add(key);
    try {
      // Re-read before focusing: a request replaced after the display update
      // must not take over the terminal focus either.
      await refresh();
      const first = currentRequestFor(raw, agent, clock());
      if (
        !first ||
        first.approvable ||
        requestToken(first.request) !== expectedToken
      ) {
        return { action: 'manual', ok: false, key, reason: 'request-changed' };
      }
      const handle = first.panel.handle;

      const focused = await openHandle(handle);
      if (!focused.ok) {
        return { action: 'manual', ok: false, key, reason: 'focus-failed', handle, result: focused };
      }

      // The display request must be unchanged after the focus switch.
      await refresh();
      const second = currentRequestFor(raw, agent, clock());
      if (
        !second ||
        second.approvable ||
        requestToken(second.request) !== expectedToken ||
        second.panel.handle !== handle
      ) {
        return { action: 'manual', ok: false, key, reason: 'request-changed', handle, focused: true };
      }
      if (sentManual.get(key) === expectedToken) {
        return { action: 'manual', ok: false, key, reason: 'already-sent', handle, focused: true };
      }
      if (typeof sendReturn !== 'function') {
        return { action: 'manual', ok: false, key, reason: 'no-sender', handle, focused: true };
      }

      // Mark before sending: a duplicate press must never produce a second
      // Return, even if the transport response is ambiguous.
      sentManual.set(key, expectedToken);
      try {
        await sendReturn(handle);
      } catch (error) {
        return { action: 'manual', ok: false, key, reason: 'send-failed', handle, error };
      }
      log('manual return', key, agent, handle);
      return {
        action: 'manual',
        ok: true,
        key,
        agent,
        handle,
        token: expectedToken,
      };
    } finally {
      manualInFlight.delete(key);
    }
  }

  /** Bottom navigation. */
  async function pressControl(key) {
    if (!NAV_KEYS.includes(key)) {
      return { action: 'none', ok: false, key, reason: 'unknown-control' };
    }

    await ensureFresh();
    const live = livePanels();
    if (live.length === 0) return { action: key, ok: false, key, reason: 'no-panel' };
    const step = key === 'next' ? 1 : -1;
    panelIndex = (panelIndex + step + live.length) % live.length;
    const panel = live[panelIndex];
    return { action: key, key, ...(await openHandle(panel.handle)), panel: panel.key };
  }

  return {
    refresh,
    pressAgentPanel,
    pressManualReturn,
    pressControl,
    getRawSnapshot: () => raw,
    lastRefreshAt: () => lastRefreshAt,
  };
}

module.exports = { createRuntime, NAV_KEYS, AGENT_ORDER, CONFIRM_TO_AGENT };
