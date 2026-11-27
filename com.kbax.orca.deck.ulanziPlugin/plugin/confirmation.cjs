'use strict';

/**
 * Maps Orca's raw snapshot onto the five middle confirmation keys.
 *
 *   codex→team  claude→pending  deepseek→running  hydrogen→finished  mimo→overview
 *
 * The bridge still owns official approval safety. This module also exposes the
 * currently displayed request selection so the app can decide between:
 *   - official approval (open + allow + canApprove + not personOnly)
 *   - manual confirmation (focus the terminal, then one Return)
 *   - inert status text (no live request)
 */

const { AGENT_TO_CONFIRM, CONFIRM_TO_AGENT } = require('./renderer.js');

function toMs(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

function isLiveRequest(approval, at) {
  if (!approval || approval.state !== 'open') return false;
  if (typeof approval.approvalId !== 'string' || !approval.approvalId) return false;
  if (!approval.worker || typeof approval.worker.dispatchId !== 'string' || !approval.worker.dispatchId) {
    return false;
  }
  const expiresAt = toMs(approval.expiresAt);
  return expiresAt == null || at < expiresAt;
}

function isApprovable(snapshot, approval, at) {
  return (
    isLiveRequest(approval, at) &&
    snapshot != null &&
    snapshot.canApprove === true &&
    approval.personOnly !== true &&
    Array.isArray(approval.allowedActions) &&
    approval.allowedActions.includes('allow')
  );
}

function hasLiveApproval(approvals, handle, at) {
  if (!Array.isArray(approvals) || !handle) return false;
  return approvals.some(
    (approval) => approval && approval.worker?.handle === handle && isLiveRequest(approval, at),
  );
}

function confirmationSnapshot(raw, at) {
  const panels = Array.isArray(raw && raw.panels) ? raw.panels : [];
  const mapped = [];
  for (const panel of panels) {
    if (!panel || panel.key == null) continue;
    const key = AGENT_TO_CONFIRM[panel.key];
    if (!key) continue;
    // Keep the real agent status for text display. A current agent wait (e.g.
    // Codex prompt-text with no approval record) is also a manual request and
    // must show the confirmation text even if the status is not needs-input.
    const hasWait = panel.wait && typeof panel.wait === 'object';
    const status = hasWait && !hasLiveApproval(raw && raw.approvals, panel.handle, at) ? 'needs-input' : panel.status;
    mapped.push({ ...panel, key, status });
  }
  return { ...raw, panels: mapped };
}

/**
 * The request the middle key would display for an agent right now.
 * Selection matches the bridge: the first open+allow request when approvable,
 * otherwise the first live open request (manual).
 *
 * @returns {{panel:object, request:object, approvable:boolean}|null}
 */
function currentRequestFor(snapshot, agentKey, at = Date.now()) {
  if (!snapshot || !Array.isArray(snapshot.panels)) return null;
  const panel = snapshot.panels.find((item) => item && item.key === agentKey);
  if (!panel || panel.status === 'offline' || typeof panel.handle !== 'string' || !panel.handle) {
    return null;
  }
  const approvals = Array.isArray(snapshot.approvals)
    ? snapshot.approvals.filter(
        (approval) => approval && approval.worker?.handle === panel.handle && isLiveRequest(approval, at),
      )
    : [];
  if (approvals.length > 0) {
    const approvable = approvals.find((approval) => isApprovable(snapshot, approval, at)) || null;
    return {
      panel,
      request: approvable || approvals[0],
      approvable: approvable != null,
    };
  }
  // No approval record: a current terminal wait is still a manual request.
  if (panel.wait && typeof panel.wait === 'object' && panel.wait.source && Number.isSafeInteger(panel.wait.since) && panel.wait.since > 0) {
    return {
      panel,
      request: {
        kind: 'wait',
        handle: panel.handle,
        source: panel.wait.source,
        reason: panel.wait.reason,
        since: panel.wait.since,
      },
      approvable: false,
    };
  }
  return null;
}

function requestToken(request) {
  if (!request) return null;
  if (request.kind === 'wait') {
    return `wait\u0000${request.handle ?? ''}\u0000${request.source ?? ''}\u0000${request.reason ?? ''}\u0000${request.since ?? ''}`;
  }
  const dispatchId = request.worker?.dispatchId ?? '';
  const approvalId = request.approvalId ?? '';
  const title = request.summary?.title ?? '';
  const detail = request.summary?.detail ?? '';
  return `${dispatchId}\u0000${approvalId}\u0000${title}\u0000${detail}`;
}

function createConfirmationOrca(rawOrca, { now = Date.now } = {}) {
  if (!rawOrca || typeof rawOrca.getSnapshot !== 'function') {
    throw new TypeError('createConfirmationOrca requires the Orca adapter');
  }
  let lastRaw = null;
  let lastAt = 0;
  return {
    async getSnapshot() {
      const raw = await rawOrca.getSnapshot();
      lastRaw = raw;
      lastAt = typeof now === 'function' ? now() : Date.now();
      return confirmationSnapshot(raw, lastAt);
    },
    lastRaw: () => lastRaw,
    lastRawAt: () => lastAt,
    openPanel: (handle) => rawOrca.openPanel(handle),
    approve: (input) => rawOrca.approve(input),
  };
}

module.exports = {
  createConfirmationOrca,
  confirmationSnapshot,
  currentRequestFor,
  requestToken,
  hasLiveApproval,
  isLiveRequest,
  AGENT_TO_CONFIRM,
  CONFIRM_TO_AGENT,
};
