#!/usr/bin/env node
'use strict';

/**
 * Dictation key smoke: fake Orca CLI + fake AX trees. No recording, no GUI,
 * no key sending. Verifies target discovery, focus verification, the single
 * dictation-button click, toggle verification, and stop-on-failure.
 */
const assert = require('node:assert/strict');

const {
  createDictationController,
  parseTree,
  findChatTab,
  findDictationButton,
} = require('../plugin/dictation.cjs');

const CHAT_TITLE = 'KB AX 코디';
const PANE_KEY = 'structured-agent-session-abc:def';

function tree({ selected = false, mic = 'start', doubleMic = false, disabled = false, english = false, withTitle = true } = {}) {
  const start = english ? 'Start dictation' : '받아쓰기 시작';
  const stop = english ? 'Stop dictation' : '받아쓰기 중지';
  const label = mic === 'stop' ? stop : start;
  return [
    '0 AXWindow "Orca"',
    '  1 AXGroup',
    `    2 AXTab "${withTitle ? CHAT_TITLE : '다른 채팅'}"${selected ? ' selected' : ''}`,
    '      3 AXGroup',
    '        4 AXTextArea "메시지"',
    `        5 AXButton "${label}"${disabled ? ' disabled' : ''}`,
    ...(doubleMic ? ['        6 AXButton "' + start + '"'] : []),
  ].join('\n');
}

function snapshot(treeText) {
  return JSON.stringify({ ok: true, result: { snapshot: { treeText } } });
}

function agentShow(places) {
  return JSON.stringify({ ok: true, result: { places } });
}

function makeFake({ states = [], clicks = {}, show = null } = {}) {
  const calls = [];
  const queue = [...states];
  const clickMap = new Map(Object.entries(clicks).map(([k, v]) => [Number(k), v]));
  const runCommand = async (file, args) => {
    calls.push({ file, args });
    if (args[0] === 'agent' && args[1] === 'show') {
      return show || agentShow([{ kind: 'chat', title: CHAT_TITLE, paneKey: PANE_KEY }]);
    }
    if (args[0] === 'computer' && args[1] === 'get-app-state') {
      const next = queue.shift();
      if (!next) throw new Error('no fake state left');
      return typeof next === 'string' ? next : JSON.stringify(next);
    }
    if (args[0] === 'computer' && args[1] === 'click') {
      const index = Number(args[args.indexOf('--element-index') + 1]);
      const next = clickMap.get(index);
      if (!next) throw new Error(`unexpected click ${index}`);
      return typeof next === 'function' ? next() : next;
    }
    throw new Error(`unexpected command: ${args.join(' ')}`);
  };
  return { calls, runCommand };
}

function commands(calls) {
  return calls.map((call) => call.args.join(' '));
}

function assertNoKeySending(calls) {
  const forbidden = ['terminal send', 'press-key', 'type-text', 'hotkey', 'paste-text', 'set-value'];
  for (const command of commands(calls)) {
    for (const word of forbidden) {
      assert.ok(!command.includes(word), `forbidden command: ${command}`);
    }
  }
}

async function testFocusAndToggleOn() {
  const fake = makeFake({
    states: [snapshot(tree({ selected: false, mic: 'start' }))],
    clicks: {
      2: snapshot(tree({ selected: true, mic: 'start' })),
      5: snapshot(tree({ selected: true, mic: 'stop' })),
    },
  });
  const controller = createDictationController({
    orcaPath: '/fake/orca',
    coordinatorHandle: 'orca_session_id:example-coordinator',
    runCommand: fake.runCommand,
  });
  const result = await controller.press();
  assert.equal(result.ok, true);
  assert.equal(result.toggled, 'on');
  assert.deepEqual(result.steps, ['agent-show', 'get-app-state', 'focus:2', 'dictation:5']);
  assert.deepEqual(
    commands(fake.calls).slice(0, 2),
    [
      'agent show orca_session_id:example-coordinator --environment local --json',
      'computer get-app-state --app com.stablyai.orca --no-screenshot --json',
    ],
  );
  assertNoKeySending(fake.calls);
  assert.ok(commands(fake.calls).every((command) => !command.includes('--restore-window')));
}

async function testAlreadyFocusedTogglesOff() {
  const fake = makeFake({
    states: [snapshot(tree({ selected: true, mic: 'stop' }))],
    clicks: {
      5: snapshot(tree({ selected: true, mic: 'start' })),
    },
  });
  const controller = createDictationController({
    orcaPath: '/fake/orca',
    coordinatorHandle: 'orca_session_id:x',
    runCommand: fake.runCommand,
  });
  const result = await controller.press();
  assert.equal(result.ok, true);
  assert.equal(result.toggled, 'off');
  assert.deepEqual(result.steps, ['agent-show', 'get-app-state', 'already-focused', 'dictation:5']);
}

async function testPaneKeyDiscovery() {
  const fake = makeFake({
    states: [snapshot([
      '0 AXWindow "Orca"',
      '  1 AXGroup',
      `    2 AXTab "다른 제목" ${PANE_KEY} selected`,
      '        4 AXTextArea "메시지"',
      '        5 AXButton "Start dictation"',
    ].join('\n'))],
    clicks: {
      5: snapshot([
        '0 AXWindow "Orca"',
        '  1 AXGroup',
        `    2 AXTab "다른 제목" ${PANE_KEY} selected`,
        '        5 AXButton "Stop dictation"',
      ].join('\n')),
    },
  });
  const controller = createDictationController({
    orcaPath: '/fake/orca',
    coordinatorHandle: 'orca_session_id:x',
    runCommand: fake.runCommand,
  });
  const result = await controller.press();
  assert.equal(result.ok, true);
  assert.equal(result.toggled, 'on');
  assert.ok(!commands(fake.calls).some((command) => command.includes('--element-index 2')));
}

async function testFailureStops() {
  // No Orca window: nothing is clicked.
  {
    const fake = makeFake({
      states: [JSON.stringify({ ok: false, error: { code: 'window_not_found' } })],
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'window_not_found');
    assert.equal(fake.calls.filter((call) => call.args[1] === 'click').length, 0);
  }

  // No chat place / multiple chats / no title.
  for (const [show, code] of [
    [agentShow([]), 'chat-not-found'],
    [agentShow([{ kind: 'chat', title: 'a' }, { kind: 'chat', title: 'b' }]), 'chat-ambiguous'],
    [agentShow([{ kind: 'chat', title: '' }]), 'chat-title-missing'],
  ]) {
    const fake = makeFake({ states: [], show });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(fake.calls.some((call) => call.args[1] === 'click'), false);
  }

  // No matching tab.
  {
    const fake = makeFake({
      states: [snapshot(tree({ withTitle: false, selected: true }))],
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'chat-tab-not-found');
  }

  // Two matching tabs, neither selected: stop before clicking.
  {
    const treeText = [
      '0 AXWindow "Orca"',
      `  1 AXTab "${CHAT_TITLE}"`,
      `  2 AXTab "${CHAT_TITLE}"`,
      '  3 AXButton "받아쓰기 시작"',
    ].join('\n');
    const fake = makeFake({ states: [snapshot(treeText)] });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'chat-tab-ambiguous');
    assert.equal(fake.calls.some((call) => call.args[1] === 'click'), false);
  }

  // Focus click did not make the chat selected: stop before the mic.
  {
    const fake = makeFake({
      states: [snapshot(tree({ selected: false, mic: 'start' }))],
      clicks: { 2: snapshot(tree({ selected: false, mic: 'start' })) },
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'focus-unverified');
    assert.deepEqual(
      fake.calls.filter((call) => call.args[1] === 'click').map((call) => call.args.join(' ')),
      ['computer click --app com.stablyai.orca --element-index 2 --no-screenshot --full-tree --json'],
    );
  }

  // Ambiguous mic buttons.
  {
    const fake = makeFake({
      states: [snapshot(tree({ selected: true, doubleMic: true }))],
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'dictation-button-ambiguous');
    assert.equal(fake.calls.some((call) => call.args[1] === 'click'), false);
  }

  // Disabled mic.
  {
    const fake = makeFake({
      states: [snapshot(tree({ selected: true, disabled: true }))],
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'dictation-button-disabled');
    assert.equal(fake.calls.some((call) => call.args[1] === 'click'), false);
  }

  // Click acknowledged but the label did not change: no retry.
  {
    const fake = makeFake({
      states: [snapshot(tree({ selected: true, mic: 'start' }))],
      clicks: { 5: snapshot(tree({ selected: true, mic: 'start' })) },
    });
    const controller = createDictationController({
      orcaPath: '/fake/orca',
      coordinatorHandle: 'orca_session_id:x',
      runCommand: fake.runCommand,
    });
    const result = await controller.press();
    assert.equal(result.code, 'toggle-unverified');
    assert.equal(fake.calls.filter((call) => call.args[1] === 'click').length, 1);
  }
}

function testParser() {
  const elements = parseTree([
    '0 AXWindow "Orca"',
    '  1 AXGroup',
    '    2 AXTab "KB AX 코디" selected',
    '      3 AXButton "받아쓰기 시작" disabled',
  ].join('\n'));
  assert.equal(elements.length, 4);
  assert.equal(elements[2].index, 2);
  assert.equal(elements[2].role, 'AXTab');
  assert.equal(elements[2].selected, true);
  assert.equal(elements[3].disabled, true);

  const chat = findChatTab(elements, { title: 'KB AX 코디' });
  assert.equal(chat.tabbed.length, 1);
  const buttons = findDictationButton(elements);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].state, 'off');
}

async function main() {
  await testFocusAndToggleOn();
  await testAlreadyFocusedTogglesOff();
  await testPaneKeyDiscovery();
  await testFailureStops();
  testParser();
  console.log('dictation smoke: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
