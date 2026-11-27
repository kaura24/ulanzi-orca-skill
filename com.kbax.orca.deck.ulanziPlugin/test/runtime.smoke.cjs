#!/usr/bin/env node
'use strict';

/**
 * Fake-event smoke for the second-row status/confirmation keys.
 *
 * Middle keys are text-only in normal use. A live official request is approved
 * through the bridge with its approval ID; a manual (personOnly/restricted)
 * request focuses the terminal and sends exactly one plain Return. No real
 * terminal, Studio, permission prompt, or key event is touched.
 */
const assert = require('node:assert/strict');

const {
  createRenderer,
  AGENT_KEYS,
  CONFIRM_KEYS,
  NAV_KEYS,
  DICTATION_KEY,
  CONFIRM_TO_AGENT,
} = require('../plugin/renderer.js');
const { createBridge } = require('../plugin/bridge.cjs');
const { createRuntime } = require('../plugin/runtime.cjs');
const { createConfirmationOrca, currentRequestFor, requestToken } = require('../plugin/confirmation.cjs');
const { createPermissionReader } = require('../plugin/permissions.cjs');
const { createApp, createReturnSender } = require('../plugin/app.js');
const { decodeContext } = require('../plugin/studio.cjs');

const PLUGIN = 'com.kbax.orca.deck';
const flush = () => new Promise((resolve) => setImmediate(resolve));
const clone = (value) => JSON.parse(JSON.stringify(value));

function approval(over = {}) {
  return {
    worker: { handle: 'term_claude', dispatchId: 'D1' },
    approvalId: 'A1',
    state: 'open',
    allowedActions: ['allow', 'deny'],
    summary: { title: 'Allow build.sh?' },
    ...over,
  };
}

function snapshot(over = {}) {
  return {
    panels: [
      { key: 'codex', handle: 'term_codex', status: 'done' },
      { key: 'claude', handle: 'term_claude', status: 'needs-input' },
      { key: 'deepseek', handle: 'term_deepseek', status: 'working' },
      { key: 'hydrogen', handle: 'term_hydrogen', status: 'working' },
      { key: 'mimo', handle: 'term_mimo', status: 'offline' },
    ],
    approvals: [approval()],
    canApprove: true,
    ...over,
  };
}

function makeOrca({ snap = snapshot(), queue = null, openPanelResult = null } = {}) {
  const calls = { getSnapshot: 0, openPanel: [], approve: [] };
  let current = snap;
  const pending = queue ? [...queue] : null;
  return {
    calls,
    setSnapshot(next) {
      current = next;
    },
    async getSnapshot() {
      calls.getSnapshot += 1;
      if (pending && pending.length) return clone(pending.shift());
      return clone(current);
    },
    async openPanel(handle) {
      calls.openPanel.push(handle);
      return openPanelResult || { ok: true, handle, navigated: true };
    },
    async approve(input) {
      calls.approve.push({ ...input });
      return { ok: true };
    },
  };
}

function makeStudio(failFor = null) {
  const writes = [];
  return {
    writes,
    decodeContext,
    async setPathIcon(context, path, text = '') {
      if (failFor && context === failFor) throw new Error('render failed');
      writes.push({ context, path, text });
    },
    showAlert() {},
    toast() {},
  };
}

function makeStack({ snap, queue, failFor, sendReturn } = {}) {
  const orca = makeOrca({ snap, queue });
  const studio = makeStudio(failFor);
  const renderer = createRenderer({ studio, pluginId: PLUGIN, blinkMs: 1000 });
  const confirmation = createConfirmationOrca(orca);
  const bridge = createBridge({
    orca: confirmation,
    studio: { setKey: (key, spec) => renderer.setConfirmState(key, spec) },
  });
  const sent = [];
  const runtime = createRuntime({
    orca,
    bridge,
    getRawSnapshot: () => confirmation.lastRaw(),
    sendReturn: sendReturn === undefined ? async (handle) => sent.push(handle) : sendReturn,
  });
  for (const key of [...AGENT_KEYS, ...CONFIRM_KEYS, ...NAV_KEYS, DICTATION_KEY]) {
    renderer.bind({
      context: `${PLUGIN}.${key}___1_1___id-${key}`,
      uuid: `${PLUGIN}.${key}`,
      key: '1_1',
      actionid: `id-${key}`,
    });
  }
  return { orca, studio, renderer, confirmation, bridge, runtime, sent };
}

async function refreshStack(stack) {
  await stack.runtime.refresh();
  const raw = stack.runtime.getRawSnapshot();
  for (const panel of raw.panels) {
    await stack.renderer.setAgentState(panel.key, { state: panel.status });
  }
  await flush();
}

function lastWrite(writes, key) {
  return [...writes].reverse().find((write) => write.context === `${PLUGIN}.${key}___1_1___id-${key}`);
}

function makeConnect() {
  const sent = [];
  let handlers = null;
  return {
    sent,
    connect(url, nextHandlers) {
      handlers = nextHandlers;
      return {
        send(text) {
          sent.push(JSON.parse(text));
          return true;
        },
        close() {},
      };
    },
    handlers: () => handlers,
  };
}

async function bootApp({ snap, openPanelResult = null, dictation } = {}) {
  const transport = makeConnect();
  const orca = makeOrca({ snap, openPanelResult });
  const dictationCalls = [];
  const app = createApp({
    config: { pollMs: 60000, blinkMs: 1000, addRefreshMs: 60000 },
    orca,
    permissions: { enabled: () => true },
    dictation: dictation || {
      async press() {
        dictationCalls.push(1);
        return { ok: true };
      },
    },
    sendReturn: async (handle) => {
      (app.sentReturns ||= []).push(handle);
    },
    connect: transport.connect,
    url: 'ws://fake',
    log: () => {},
  });
  app.sentReturns = [];
  app.start();
  transport.handlers().onOpen();
  for (const key of [...AGENT_KEYS, ...CONFIRM_KEYS, ...NAV_KEYS, DICTATION_KEY]) {
    transport.handlers().onMessage(
      JSON.stringify({
        cmd: 'add',
        uuid: `${PLUGIN}.${key}`,
        key: '1_1',
        actionid: `id-${key}`,
        param: {},
      }),
    );
  }
  await app.refresh();
  await flush();
  await flush();
  return { app, orca, transport, dictationCalls };
}

function stateFor(transport, key) {
  return [...transport.sent]
    .reverse()
    .find(
      (message) =>
        message.cmd === 'state' &&
        message.param?.statelist?.[0]?.uuid === `${PLUGIN}.${key}`,
    )?.param.statelist[0];
}

function textFor(transport, key) {
  const state = stateFor(transport, key)?.path.match(/status-([a-z-]+)\.png$/)?.[1];
  return {idle:'대기',working:'작업 중',done:'완료','needs-input':'확인 필요',offline:'연결 끊김',unknown:'상태 미확인',approval:'승인 요청'}[state];
}

async function press(transport, key, slot = '1_1') {
  transport.handlers().onMessage(
    JSON.stringify({
      cmd: 'run',
      uuid: `${PLUGIN}.${key}`,
      key: slot,
      actionid: `id-${key}`,
      param: {},
    }),
  );
  for (let i = 0; i < 12; i += 1) await flush();
}

async function testTextStatusAndInert() {
  const { app, orca, transport } = await bootApp({ snap: snapshot() });

  assert.equal(textFor(transport, 'team'), '완료');
  assert.equal(textFor(transport, 'pending'), '승인 요청');
  assert.equal(textFor(transport, 'running'), '작업 중');
  assert.equal(textFor(transport, 'finished'), '작업 중');
  assert.equal(textFor(transport, 'overview'), '연결 끊김');
  for (const key of CONFIRM_KEYS) {
    assert.match(stateFor(transport, key).path, /status-/);
    assert.equal(stateFor(transport, key).showtext, false);
  }

  // No live request on a normal status key: pressing does nothing.
  await press(transport, 'team');
  await press(transport, 'running');
  assert.deepEqual(orca.calls.openPanel, []);
  assert.deepEqual(orca.calls.approve, []);
  assert.deepEqual(app.sentReturns, []);

  // Top key still opens its terminal during an approval.
  await press(transport, 'claude');
  assert.equal(orca.calls.openPanel.at(-1), 'term_claude');
  assert.deepEqual(orca.calls.approve, []);
  app.stop();
}

async function testOfficialApproval() {
  const { app, orca, transport } = await bootApp({ snap: snapshot() });
  await press(transport, 'pending');
  assert.deepEqual(orca.calls.approve, [{ dispatchId: 'D1', approvalId: 'A1' }]);
  await press(transport, 'pending');
  assert.equal(orca.calls.approve.length, 1);
  assert.deepEqual(app.sentReturns, []);
  app.stop();
}

async function testManualReturn() {
  const { app, orca, transport } = await bootApp({
    snap: snapshot({ approvals: [approval({ personOnly: true })] }),
  });
  assert.equal(textFor(transport, 'pending'), '확인 필요');
  await press(transport, 'pending');
  assert.deepEqual(orca.calls.openPanel, ['term_claude'], 'must focus first');
  assert.deepEqual(app.sentReturns, ['term_claude'], 'one Return');
  assert.deepEqual(orca.calls.approve, []);

  // Repeated press for the same request must not send another Return.
  await press(transport, 'pending');
  assert.deepEqual(app.sentReturns, ['term_claude']);
  app.stop();
}

async function testManualFocusFailure() {
  const { app, orca, transport } = await bootApp({
    snap: snapshot({ canApprove: false }),
    openPanelResult: { ok: false, code: 'focus-not-confirmed' },
  });
  assert.equal(textFor(transport, 'pending'), '확인 필요');
  await press(transport, 'pending');
  assert.deepEqual(orca.calls.openPanel, ['term_claude']);
  assert.deepEqual(app.sentReturns, []);
  app.stop();
}

async function testManualRequestChangedBeforePress() {
  const { app, orca, transport } = await bootApp({
    snap: snapshot({ approvals: [approval({ personOnly: true })] }),
  });
  assert.equal(textFor(transport, 'pending'), '확인 필요');
  // The display still shows A1, but Orca now reports A2.
  orca.setSnapshot(
    snapshot({ approvals: [approval({ personOnly: true, approvalId: 'A2' })] }),
  );
  await press(transport, 'pending');
  assert.deepEqual(orca.calls.openPanel, []);
  assert.deepEqual(app.sentReturns, []);
  app.stop();
}

async function testManualRequestChangedAfterFocus() {
  // Direct runtime test: the display token is A1, the post-focus refresh sees A2.
  const initial = snapshot({ approvals: [approval({ personOnly: true })] });
  const changed = snapshot({ approvals: [approval({ personOnly: true, approvalId: 'A2' })] });
  const stack = makeStack({
    snap: initial,
    queue: [clone(initial), clone(initial), clone(changed)],
  });
  const sent = [];
  const { createRuntime: makeRuntime } = require('../plugin/runtime.cjs');
  const runtime = makeRuntime({
    orca: stack.orca,
    bridge: stack.bridge,
    getRawSnapshot: () => stack.confirmation.lastRaw(),
    sendReturn: async (handle) => sent.push(handle),
  });
  await runtime.refresh();
  const current = currentRequestFor(runtime.getRawSnapshot(), 'claude', Date.now());
  assert.ok(current && !current.approvable);
  const token = requestToken(current.request);
  const result = await runtime.pressManualReturn('pending', token);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'request-changed');
  assert.deepEqual(sent, []);
}

async function testManualAlreadySentAndNoSender() {
  const stack = makeStack({ snap: snapshot({ approvals: [approval({ personOnly: true })] }), sendReturn: async () => {} });
  await refreshStack(stack);
  const current = currentRequestFor(stack.runtime.getRawSnapshot(), 'claude', Date.now());
  const token = requestToken(current.request);
  const first = await stack.runtime.pressManualReturn('pending', token);
  assert.equal(first.ok, true);
  const second = await stack.runtime.pressManualReturn('pending', token);
  assert.equal(second.reason, 'already-sent');

  const noSender = makeStack({ snap: snapshot({ canApprove: false }), sendReturn: null });
  await refreshStack(noSender);
  const c2 = currentRequestFor(noSender.runtime.getRawSnapshot(), 'claude', Date.now());
  const r2 = await noSender.runtime.pressManualReturn('pending', requestToken(c2.request));
  assert.equal(r2.reason, 'no-sender');
}


function waitSnapshot(since = 111, approvalId = null) {
  const base = snapshot({ approvals: approvalId ? [approval({ approvalId, personOnly: true })] : [] });
  base.panels = base.panels.map((panel) =>
    panel.key === 'codex'
      ? {
          ...panel,
          status: 'needs-input',
          wait: { source: 'prompt-text', reason: 'agent-interactive-prompt', since },
        }
      : panel,
  );
  return base;
}


async function testManualConcurrentPresses() {
  const stack = makeStack({ snap: snapshot({ approvals: [approval({ personOnly: true })] }) });
  await refreshStack(stack);
  const current = currentRequestFor(stack.runtime.getRawSnapshot(), 'claude', Date.now());
  const token = requestToken(current.request);
  const results = await Promise.all([
    stack.runtime.pressManualReturn('pending', token),
    stack.runtime.pressManualReturn('pending', token),
    stack.runtime.pressManualReturn('pending', token),
  ]);
  assert.equal(stack.sent.length, 1, 'one Return for rapid presses');
  assert.ok(results.some((result) => result.ok));
}

async function testWaitRegression() {
  // Exact regression: Codex terminal has no approval record, only the current
  // agentWait (prompt-text) from worktree ps. The middle key shows 확인 필요 and
  // one physical press focuses the terminal and sends one Return.
  const { app, orca, transport } = await bootApp({ snap: waitSnapshot(111) });
  assert.equal(textFor(transport, 'team'), '확인 필요');
  await press(transport, 'team');
  assert.deepEqual(orca.calls.openPanel, ['term_codex']);
  assert.deepEqual(app.sentReturns, ['term_codex']);
  assert.deepEqual(orca.calls.approve, []);
  await press(transport, 'team');
  assert.deepEqual(app.sentReturns, ['term_codex']);
  app.stop();

  // Ended wait: the request disappears before the press, so 0 Return.
  {
    const { app: a2, orca: o2, transport: t2 } = await bootApp({ snap: waitSnapshot(111) });
    o2.setSnapshot(snapshot({ approvals: [] }));
    await a2.refresh();
    await press(t2, 'team');
    assert.deepEqual(a2.sentReturns, []);
    a2.stop();
  }

  // Changed wait before press: the displayed since no longer matches.
  {
    const { app: a3, orca: o3, transport: t3 } = await bootApp({ snap: waitSnapshot(111) });
    o3.setSnapshot(waitSnapshot(222));
    await press(t3, 'team');
    assert.deepEqual(a3.sentReturns, []);
    a3.stop();
  }

  // Focus failure: no Return.
  {
    const { app: a4, orca: o4, transport: t4 } = await bootApp({
      snap: waitSnapshot(111),
      openPanelResult: { ok: false, code: 'focus-not-confirmed' },
    });
    await press(t4, 'team');
    assert.deepEqual(o4.calls.openPanel, ['term_codex']);
    assert.deepEqual(a4.sentReturns, []);
    a4.stop();
  }

  // Changed wait after focus: direct runtime with a snapshot queue.
  {
    const stack = makeStack({
      snap: waitSnapshot(111),
      queue: [waitSnapshot(111), waitSnapshot(111), waitSnapshot(222)],
    });
    const sent = [];
    const { createRuntime } = require('../plugin/runtime.cjs');
    const runtime = createRuntime({
      orca: stack.orca,
      bridge: stack.bridge,
      getRawSnapshot: () => stack.confirmation.lastRaw(),
      sendReturn: async (handle) => sent.push(handle),
    });
    await runtime.refresh();
    const c = currentRequestFor(runtime.getRawSnapshot(), 'codex', Date.now());
    const token = requestToken(c.request);
    const result = await runtime.pressManualReturn('team', token);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'request-changed');
    assert.deepEqual(sent, []);
  }
}

function testReturnSenderArgs() {
  const calls = [];
  const send = createReturnSender({
    config: { orcaPath: '/fake/orca' },
    runCommand: (file, args) => {
      calls.push({ file, args });
      return Promise.resolve();
    },
  });
  return send('term_claude').then(() => {
    assert.deepEqual(calls, [
      {
        file: '/fake/orca',
        args: [
          'terminal',
          'send',
          '--environment',
          'local',
          '--terminal',
          'term_claude',
          '--text',
          '\r',
        ],
      },
    ]);
  });
}


async function testStatuswidePreserved() {
  const { app, transport } = await bootApp({ snap: snapshot() });
  transport.handlers().onMessage(
    JSON.stringify({
      cmd: 'add',
      uuid: 'com.kbax.orca.deck.statuswide',
      key: '3_2',
      actionid: 'id-statuswide',
      param: { SmallViewMode: 2 },
    }),
  );
  for (let i = 0; i < 8; i += 1) await flush();
  const wide = transport.sent.find(
    (message) =>
      message.cmd === 'state' &&
      message.param?.statelist?.[0]?.uuid === 'com.kbax.orca.deck.statuswide',
  );
  assert.ok(wide, 'statuswide integration still draws the wide image');
  assert.equal(wide.param.statelist[0].type, 1);
  app.stop();
}

async function testDictationAndNav() {
  const { app, orca, transport, dictationCalls } = await bootApp({ snap: snapshot() });
  await press(transport, 'refresh');
  assert.equal(dictationCalls.length, 1);
  await press(transport, 'next');
  assert.equal(orca.calls.openPanel.at(-1), 'term_codex');
  app.stop();
}

function testPermissionReader() {
  const payload = (flag) => JSON.stringify({ orchestrationCoordinatorApprovalsEnabled: flag });
  let calls = 0;
  const reader = createPermissionReader({
    mode: 'auto',
    runCommand: () => {
      calls += 1;
      return payload(true);
    },
    now: () => 1000,
  });
  assert.equal(reader.enabled(), true);
  assert.equal(reader.enabled(), true);
  assert.equal(calls, 1);
  assert.equal(
    createPermissionReader({ mode: 'auto', runCommand: () => payload(false), now: () => 1000 }).enabled(),
    false,
  );
  assert.equal(
    createPermissionReader({
      mode: 'auto',
      runCommand: () => {
        throw new Error('locked');
      },
      now: () => 1000,
    }).enabled(),
    false,
  );
  assert.equal(createPermissionReader({ mode: true }).enabled(), true);
}

async function main() {
  await testTextStatusAndInert();
  await testOfficialApproval();
  await testManualReturn();
  for (const receipt of [{}, { ok: true, handle: 'other', navigated: true }, { ok: true, handle: 'term_claude' }]) {
    const { app, transport } = await bootApp({
      snap: snapshot({ canApprove: false }),
      openPanelResult: receipt,
    });
    await press(transport, 'pending');
    assert.deepEqual(app.sentReturns, []);
    app.stop();
  }
  await testManualFocusFailure();
  await testManualRequestChangedBeforePress();
  await testManualRequestChangedAfterFocus();
  await testManualAlreadySentAndNoSender();
  await testManualConcurrentPresses();
  for (const since of [null, '', false, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const { app, transport, orca } = await bootApp({ snap: waitSnapshot(since) });
    await press(transport, 'team');
    assert.deepEqual(orca.calls.openPanel, []);
    assert.deepEqual(app.sentReturns, []);
    app.stop();
  }
  await testWaitRegression();
  await testStatuswidePreserved();
  await testReturnSenderArgs();
  await testDictationAndNav();
  testPermissionReader();
  console.log('runtime smoke: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
