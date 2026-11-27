'use strict';

/**
 * Ulanzi ↔ Orca fake bridge (key-input prototype).
 *
 * Talks only to the injected `orca` and `studio` fakes; never to a real Orca
 * CLI, approval, Ulanzi app or device.
 *
 *   createBridge({ orca, studio, now = Date.now }) -> { refresh, press }
 *
 * Approval rules (contract.md):
 * - only a request with `state: 'open'`, `allowedActions` containing `'allow'`
 *   and `canApprove === true` may be approved; a missing/unknown state, a
 *   missing `'allow'`, an expired request or personOnly shows `needs-input`
 * - approval input is ignored until the key has been rendered successfully,
 *   while a render is in flight, and after a render failure
 * - approval input is ignored when the displayed item changed (same ID and
 *   display generation are re-checked) or when the lookup fails
 * - a request that was already submitted is never submitted again, even when
 *   the same request is shown on several keys
 */

const APPROVE_ACTION = 'allow';
const OPEN_STATE = 'open';

function toTime(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

function normalizeSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  return {
    title: summary.title == null ? null : String(summary.title),
    detail: summary.detail == null ? null : String(summary.detail),
  };
}

function sameSummary(left, right) {
  const a = normalizeSummary(left);
  const b = normalizeSummary(right);
  if (!a || !b) return a === b;
  return a.title === b.title && a.detail === b.detail;
}

function requestToken(dispatchId, approvalId) {
  return `${dispatchId == null ? '' : String(dispatchId)}\u0000${approvalId == null ? '' : String(approvalId)}`;
}

function workerHandle(approval) {
  return approval && approval.worker && typeof approval.worker === 'object'
    ? approval.worker.handle
    : undefined;
}

function dispatchIdOf(approval) {
  return approval && approval.worker ? approval.worker.dispatchId : undefined;
}

function hasAllowAction(approval) {
  return (
    Array.isArray(approval.allowedActions) &&
    approval.allowedActions.includes(APPROVE_ACTION)
  );
}

function isOpenState(approval) {
  // Only Orca's confirmed value counts; a missing or unknown state never does.
  return Boolean(approval) && approval.state === OPEN_STATE;
}

function isExpired(approval, at) {
  if (approval.expiresAt == null) return false;
  const expiresAt = toTime(approval.expiresAt);
  return expiresAt == null || at >= expiresAt;
}

/**
 * A request is a live candidate only while it is open and not expired; it is
 * approvable only with the confirmed Orca permissions.
 */
function isLiveApproval(approval, at) {
  if (!approval || typeof approval !== 'object') return false;
  if (approval.approvalId == null) return false;
  if (!isOpenState(approval)) return false;
  return !isExpired(approval, at);
}

function isApprovable(snapshot, approval, at) {
  if (!isLiveApproval(approval, at)) return false;
  if (approval.personOnly === true) return false;
  if (!hasAllowAction(approval)) return false;
  if (typeof approval.approvalId !== 'string' || !approval.approvalId.trim()) return false;
  const dispatchId = dispatchIdOf(approval);
  if (typeof dispatchId !== 'string' || !dispatchId.trim()) return false;
  return snapshot != null && snapshot.canApprove === true;
}

function openApprovalsFor(approvals, handle, at) {
  if (!Array.isArray(approvals)) return [];
  return approvals.filter(
    (approval) => workerHandle(approval) === handle && isLiveApproval(approval, at),
  );
}

function findApproval(snapshot, handle, approvalId, dispatchId) {
  const approvals = snapshot && Array.isArray(snapshot.approvals) ? snapshot.approvals : [];
  for (const approval of approvals) {
    if (!approval || approval.approvalId !== approvalId) continue;
    if (workerHandle(approval) !== handle) continue;
    if (dispatchIdOf(approval) !== dispatchId) continue;
    return approval;
  }
  return null;
}

function clearApproval(entry) {
  delete entry.approvalId;
  delete entry.dispatchId;
  delete entry.summary;
  delete entry.expiresAt;
  delete entry.personOnly;
  delete entry.allowedActions;
}

function createBridge({ orca, studio, now = Date.now } = {}) {
  if (!orca || typeof orca.getSnapshot !== 'function') {
    throw new TypeError('createBridge requires an orca fake with getSnapshot()');
  }
  if (!studio || typeof studio.setKey !== 'function') {
    throw new TypeError('createBridge requires a studio fake with setKey()');
  }

  /** key -> last rendered entry (what the user sees on that key). */
  const displays = new Map();
  /** request tokens already submitted; never resend these. */
  const sentRequests = new Set();
  /** keys with an approval submission in flight. */
  const busyKeys = new Set();
  let renderCounter = 0;

  function clock() {
    const value = typeof now === 'function' ? now() : Date.now();
    const time = toTime(value);
    return time == null ? Date.now() : time;
  }

  function entryFor(key, handle) {
    let entry = displays.get(key);
    if (!entry) {
      entry = {
        key,
        handle,
        state: 'offline',
        displayed: false,
        rendering: false,
        renderSeq: 0,
        generation: 0,
      };
      displays.set(key, entry);
    }
    return entry;
  }

  function isSameDisplay(entry, desired, handle) {
    if (!entry.displayed || entry.rendering || entry.handle !== handle || entry.state !== desired.state) {
      return false;
    }
    if (desired.state !== 'approval') return true;
    const approval = desired.approval;
    return (
      entry.approvalId === approval.approvalId &&
      entry.dispatchId === dispatchIdOf(approval) &&
      entry.expiresAt === toTime(approval.expiresAt) &&
      sameSummary(entry.summary, approval.summary)
    );
  }

  /**
   * Render one key from a snapshot. Returns true when studio.setKey succeeded.
   * The entry only becomes pressable after a successful render, and its
   * generation identifies the exact displayed item.
   */
  async function renderKey(key, desired, handle, seq) {
    const entry = entryFor(key, handle);
    // Polling unchanged data must not invalidate a press awaiting revalidation.
    if (isSameDisplay(entry, desired, handle)) return true;
    entry.renderSeq = seq;
    entry.rendering = true;

    const payload = { state: desired.state };
    if (desired.state === 'approval') payload.approvalId = desired.approval.approvalId;

    // Keep writes to one physical key ordered, regardless of how long Studio
    // takes to apply each image. A superseded write can be skipped if unsent.
    const write = (entry.writeTail ?? Promise.resolve()).then(async () => {
      if (entry.renderSeq !== seq) return true;
      try {
        await studio.setKey(key, payload);
        return true;
      } catch {
        return false;
      }
    });
    entry.writeTail = write;
    const ok = await write;

    if (entry.renderSeq !== seq) {
      // A newer render for this key owns the display now.
      return ok;
    }

    entry.rendering = false;
    if (!ok) {
      // While a display update failed the key takes no approval input.
      entry.displayed = false;
      entry.state = 'offline';
      clearApproval(entry);
      return false;
    }

    entry.displayed = true;
    entry.handle = handle;
    entry.state = desired.state;
    entry.generation = seq;
    if (desired.state === 'approval') {
      const approval = desired.approval;
      entry.approvalId = approval.approvalId;
      entry.dispatchId = dispatchIdOf(approval);
      entry.summary = normalizeSummary(approval.summary);
      entry.expiresAt = toTime(approval.expiresAt);
      entry.personOnly = approval.personOnly === true;
      entry.allowedActions = Array.isArray(approval.allowedActions)
        ? approval.allowedActions.slice()
        : undefined;
    } else {
      clearApproval(entry);
    }
    return true;
  }

  function desiredFor(panel, approvals, snapshot, at) {
    if (panel.status === 'offline' || typeof panel.handle !== 'string' || !panel.handle.trim()) {
      return { state: 'offline' };
    }
    const candidates = openApprovalsFor(approvals, panel.handle, at);
    if (!candidates.length) {
      return { state: typeof panel.status === 'string' && panel.status ? panel.status : 'offline' };
    }
    const approvable = candidates.find((approval) => isApprovable(snapshot, approval, at));
    if (approvable) return { state: 'approval', approval: approvable };
    // A waiting request that may not be approved from the dock.
    return { state: 'needs-input' };
  }

  async function renderPanels(panels, approvals, snapshot, at) {
    const present = new Set();
    const writes = [];
    for (const panel of panels) {
      if (!panel || panel.key == null) continue;
      present.add(panel.key);
      const seq = ++renderCounter;
      writes.push(renderKey(panel.key, desiredFor(panel, approvals, snapshot, at), panel.handle, seq));
    }
    // Keys that vanished from the snapshot are no longer reachable.
    for (const [key, entry] of displays) {
      if (present.has(key)) continue;
      const seq = ++renderCounter;
      writes.push(renderKey(key, { state: 'offline' }, entry.handle, seq));
    }
    const written = await Promise.all(writes);
    return written.every(Boolean);
  }

  async function renderAllOffline() {
    const writes = [];
    for (const [key, entry] of displays) {
      const seq = ++renderCounter;
      writes.push(renderKey(key, { state: 'offline' }, entry.handle, seq));
    }
    await Promise.all(writes);
  }

  async function refresh() {
    let snapshot;
    try {
      snapshot = await orca.getSnapshot();
    } catch (error) {
      await renderAllOffline();
      return { ok: false, state: 'offline', error };
    }

    if (!snapshot || typeof snapshot !== 'object') {
      await renderAllOffline();
      return { ok: false, state: 'offline' };
    }

    const at = clock();
    const panels = Array.isArray(snapshot.panels) ? snapshot.panels : [];
    const approvals = Array.isArray(snapshot.approvals) ? snapshot.approvals : [];
    const ok = await renderPanels(panels, approvals, snapshot, at);
    return { ok, snapshot };
  }

  async function renderSnapshot(snapshot) {
    const at = clock();
    const panels = snapshot && Array.isArray(snapshot.panels) ? snapshot.panels : [];
    const approvals = snapshot && Array.isArray(snapshot.approvals) ? snapshot.approvals : [];
    await renderPanels(panels, approvals, snapshot, at);
  }

  function capture(entry) {
    return {
      handle: entry.handle,
      state: entry.state,
      generation: entry.generation,
      approvalId: entry.approvalId,
      dispatchId: entry.dispatchId,
      summary: normalizeSummary(entry.summary),
      expiresAt: entry.expiresAt == null ? null : entry.expiresAt,
      personOnly: entry.personOnly === true,
    };
  }

  async function openPanel(handle) {
    if (handle == null) return { action: 'none', ok: false, reason: 'no-handle' };
    try {
      const result = await orca.openPanel(handle);
      if (result?.ok === false) return { action: 'open', ok: false, handle, result };
      return { action: 'open', ok: true, handle };
    } catch (error) {
      return { action: 'open', ok: false, handle, error };
    }
  }

  async function press(key, { requireApproval = false } = {}) {
    const entry = displays.get(key);

    // No successful render has ever shown this key, so it takes no input.
    if (!entry || entry.displayed !== true || entry.rendering) {
      return { action: 'none', ok: false, reason: 'not-displayed' };
    }
    if (busyKeys.has(key)) {
      return { action: 'none', ok: false, reason: 'in-flight' };
    }

    const captured = capture(entry);

    if (captured.state !== 'approval') {
      // Confirmation keys must never open or approve from a non-approval frame.
      if (requireApproval) {
        return { action: 'none', ok: false, reason: 'not-approval' };
      }
      if (captured.handle == null) {
        return { action: 'none', ok: false, reason: 'no-handle' };
      }
      return openPanel(captured.handle);
    }

    if (captured.approvalId == null) {
      return { action: 'none', ok: false, reason: 'not-displayed' };
    }

    const token = requestToken(captured.dispatchId, captured.approvalId);
    if (sentRequests.has(token)) {
      return { action: 'none', ok: false, reason: 'already-sent' };
    }
    busyKeys.add(key);
    try {
      let snapshot;
      try {
        snapshot = await orca.getSnapshot();
      } catch (error) {
        const seq = ++renderCounter;
        await renderKey(key, { state: 'offline' }, captured.handle, seq);
        return { action: 'none', ok: false, reason: 'lookup-failed', error };
      }

      // The display must still be the exact item captured at press time: same
      // approval ID and same display generation.
      if (
        entry.displayed !== true ||
        entry.rendering ||
        entry.generation !== captured.generation ||
        entry.approvalId !== captured.approvalId
      ) {
        return { action: 'none', ok: false, reason: 'display-changed' };
      }

      const at = clock();
      const current = findApproval(snapshot, captured.handle, captured.approvalId, captured.dispatchId);
      const currentPanel = Array.isArray(snapshot?.panels)
        ? snapshot.panels.find((panel) => panel?.key === key)
        : undefined;

      const sameRequest =
        currentPanel != null &&
        currentPanel.handle === captured.handle &&
        currentPanel.status !== 'offline' &&
        current != null &&
        sameSummary(current.summary, captured.summary) &&
        (current.personOnly === true) === captured.personOnly;

      if (!sameRequest || !isApprovable(snapshot, current, at)) {
        // Follow whatever the snapshot now shows (replaced, answered, expired).
        try {
          await renderSnapshot(snapshot);
        } catch (error) {
          /* best effort display refresh */
        }
        return { action: 'none', ok: false, reason: 'stale-request' };
      }

      // Last-instant check: another key may have submitted this same request
      // while this press was re-querying. Check-and-add stays synchronous.
      if (sentRequests.has(token)) {
        return { action: 'none', ok: false, reason: 'already-sent' };
      }
      sentRequests.add(token);

      let approved;
      let failure;
      try {
        approved = await orca.approve({
          dispatchId: captured.dispatchId,
          approvalId: captured.approvalId,
        });
        if (approved?.ok === false) failure = approved;
      } catch (error) {
        failure = { error };
      }

      if (failure) {
        // A refused or ambiguous approval stays blocked from automatic resend.
        if (!entry.rendering && entry.generation === captured.generation) {
          await renderKey(key, { state: 'needs-input' }, captured.handle, ++renderCounter);
        }
        return {
          action: 'approve', ok: false, approvalId: captured.approvalId,
          code: failure.code, error: failure.error,
        };
      }

      if (!entry.rendering && entry.generation === captured.generation) {
        await renderKey(key, { state: 'working' }, captured.handle, ++renderCounter);
      }
      return {
        action: 'approve',
        ok: true,
        approvalId: captured.approvalId,
        dispatchId: captured.dispatchId,
        result: approved,
      };
    } finally {
      busyKeys.delete(key);
    }
  }

  function stateOf(key) {
    const entry = displays.get(key);
    return entry && entry.displayed === true ? entry.state : null;
  }

  return { refresh, press, stateOf };
}

module.exports = { createBridge };
