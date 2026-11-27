'use strict';

/**
 * Coordinator-chat dictation toggle for the bottom-right key.
 *
 * Keeps the old action UUID (`com.kbax.orca.deck.refresh`) but the key now:
 *   1. locates the configured coordinator chat with `orca agent show`,
 *   2. focuses that chat's tab through Orca's macOS AX bridge
 *      (`orca computer get-app-state` / `orca computer click`),
 *   3. clicks that chat composer's dictation button and verifies the label
 *      toggled (받아쓰기 시작 ↔ 받아쓰기 중지 / Start ↔ Stop dictation).
 *
 * It never sends keys, never types, and never submits. If any step cannot be
 * verified it stops before the next action. No recording is performed here —
 * clicking the button only starts/stops Orca's own dictation UI.
 */

const { execFile } = require('node:child_process');

const DEFAULT_APP = 'com.stablyai.orca';
const START_LABELS = ['받아쓰기 시작', 'start dictation'];
const STOP_LABELS = ['받아쓰기 중지', 'stop dictation'];
const TAB_ROLES = /AX(Tab|RadioButton|Row|Cell|ListItem|Button)/i;

function defaultRunCommand(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 12000, maxBuffer: 8 * 1024 * 1024, ...options },
      (error, stdout, stderr) => {
        if (error) {
          try {
            if (JSON.parse(stdout).ok === false) return resolve(stdout);
          } catch { /* A process failure may have no JSON response. */ }
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function unwrap(doc) {
  if (doc && typeof doc === 'object' && doc.result && typeof doc.result === 'object') {
    return doc.result;
  }
  return doc;
}

/** One AX tree line becomes {index, depth, role, text, raw, selected, disabled}. */
function parseTree(treeText) {
  const elements = [];
  for (const line of String(treeText || '').split('\n')) {
    const match = /^(\s*)(?:\[|#)?(\d+)(?:\])?[:.]?\s+(.*)$/.exec(line);
    if (!match) continue;
    const depth = match[1].replace(/\t/g, '  ').length;
    const index = Number(match[2]);
    const rest = match[3];
    const roleMatch = /^AX([A-Za-z]+)/.exec(rest);
    const quoted = [...rest.matchAll(/["“]([^"”]*)["”]/g)].map((item) => item[1]);
    const normalized = rest.toLowerCase();
    elements.push({
      index,
      depth,
      role: roleMatch ? `AX${roleMatch[1]}` : '',
      text: quoted.join(' | '),
      raw: line,
      normalized,
      selected: /\bselected\b/.test(normalized),
      disabled: /\bdisabled\b/.test(normalized),
    });
  }
  return elements;
}

function hasAny(haystack, labels) {
  const text = String(haystack).toLowerCase();
  return labels.some((label) => text.includes(label.toLowerCase()));
}

function findChatTab(elements, { title, paneKey, sessionId }) {
  const titleNeedle = String(title || '').trim().toLowerCase();
  const paneNeedle = String(paneKey || '').trim().toLowerCase();
  const sessionNeedle = String(sessionId || '').trim().toLowerCase();
  const matches = elements.filter((element) => {
    const hay = element.raw.toLowerCase();
    if (paneNeedle && hay.includes(paneNeedle)) return true;
    if (sessionNeedle && hay.includes(sessionNeedle)) return true;
    return titleNeedle.length > 0 && hay.includes(titleNeedle);
  });
  const tabbed = matches.filter((element) => TAB_ROLES.test(element.role) || /tab|sidebar|session/i.test(element.normalized));
  return { matches, tabbed };
}

function findDictationButton(elements) {
  const candidates = [];
  for (const element of elements) {
    const hay = `${element.text} ${element.raw}`.toLowerCase();
    const isStart = hasAny(hay, START_LABELS);
    const isStop = hasAny(hay, STOP_LABELS);
    if (!isStart && !isStop) continue;
    if (!/button/i.test(`${element.role} ${element.raw}`)) continue;
    candidates.push({ element, state: isStop ? 'on' : 'off' });
  }
  return candidates;
}

function createDictationController({
  orcaPath,
  coordinatorHandle,
  app = DEFAULT_APP,
  runCommand,
  log = () => {},
  now = Date.now,
} = {}) {
  if (typeof orcaPath !== 'string' || !orcaPath) {
    throw new TypeError('createDictationController requires orcaPath');
  }
  if (typeof coordinatorHandle !== 'string' || !coordinatorHandle) {
    throw new TypeError('createDictationController requires coordinatorHandle');
  }

  const execute = typeof runCommand === 'function' ? runCommand : defaultRunCommand;
  let inFlight = false;
  let lastResult = null;

  async function runJson(args) {
    const raw = await execute(orcaPath, args);
    const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!doc || doc.ok === false) {
      const error = doc && doc.error;
      return { ok: false, code: (error && error.code) || 'command-failed', error };
    }
    return { ok: true, result: unwrap(doc) };
  }

  async function readState() {
    return runJson([
      'computer',
      'get-app-state',
      '--app',
      app,
      '--no-screenshot',
      '--json',
    ]);
  }

  async function click(index) {
    return runJson([
      'computer',
      'click',
      '--app',
      app,
      '--element-index',
      String(index),
      '--no-screenshot',
      '--full-tree',
      '--json',
    ]);
  }

  function treeFrom(result) {
    return result && result.snapshot && typeof result.snapshot.treeText === 'string'
      ? result.snapshot.treeText
      : null;
  }

  /**
   * @returns {Promise<{ok:boolean, code?:string, toggled?:'on'|'off',
   *   chat?:{title:string,paneKey?:string}, steps?:string[]}>}
   */
  async function press({ focusOnly = false } = {}) {
    if (inFlight) return { ok: false, code: 'in-flight' };
    inFlight = true;
    const steps = [];
    try {
      // 1) Locate the coordinator chat: exactly one chat place with a title.
      const shown = await runJson([
        'agent',
        'show',
        coordinatorHandle,
        '--environment',
        'local',
        '--json',
      ]);
      if (!shown.ok) return { ok: false, code: shown.code || 'agent-show-failed', steps };
      steps.push('agent-show');
      const places = Array.isArray(shown.result && shown.result.places)
        ? shown.result.places
        : [];
      const chats = places.filter((place) => place && place.kind === 'chat');
      const candidates = chats.length ? chats : places;
      if (candidates.length !== 1) {
        return {
          ok: false,
          code: candidates.length ? 'chat-ambiguous' : 'chat-not-found',
          steps,
        };
      }
      const place = candidates[0];
      const title = typeof place.title === 'string' ? place.title.trim() : '';
      if (!title) return { ok: false, code: 'chat-title-missing', steps };
      const chat = {
        title,
        paneKey: typeof place.paneKey === 'string' ? place.paneKey : undefined,
        sessionId: coordinatorHandle,
      };

      // 2) Read the Orca AX tree.
      const state = await readState();
      if (!state.ok) {
        return { ok: false, code: state.code || 'app-state-failed', steps };
      }
      steps.push('get-app-state');
      let treeText = treeFrom(state.result);
      if (!treeText) return { ok: false, code: 'tree-missing', steps };
      let elements = parseTree(treeText);
      // On macOS Orca exposes chat tabs as sortable groups without a selected flag.
      const tabSuffix = ['탭 닫기 ', 'Close tab '].map(prefix => (prefix + title).toLowerCase());
      const nativeTabs = (tree) => tree.filter(el => /^\s*\d+ sortable /i.test(el.raw) &&
        tabSuffix.some(suffix => el.normalized.trimEnd().endsWith(suffix)));
      if (nativeTabs(elements).length) {
        const tabs = nativeTabs(elements);
        if (tabs.length !== 1) return { ok: false, code: 'chat-tab-ambiguous', steps };
        const focused = await click(tabs[0].index);
        if (!focused.ok) return { ok: false, code: focused.code, steps };
        const focusedTree = parseTree(treeFrom(focused.result) || '');
        const exactMic = tree => tree.filter(el => /^\s*\d+ (?:button|버튼) (?:받아쓰기 시작|받아쓰기 중지|받아쓰기 정지|start dictation|stop dictation)$/i.test(el.raw.trimEnd()));
        const buttons = exactMic(focusedTree);
        if (nativeTabs(focusedTree).length !== 1 || buttons.length !== 1) {
          return { ok: false, code: 'dictation-button-not-found', steps };
        }
        if (focusOnly) {
          const bundle = require('node:path').resolve(orcaPath, '../../..');
          if (process.platform === 'darwin' && bundle.endsWith('.app')) {
            await defaultRunCommand('/usr/bin/open', ['-a', bundle]);
          }
          return { ok: true, action: 'coordinator-focus', chat };
        }
        const previous = buttons[0];
        const next = await click(previous.index);
        if (!next.ok) return { ok: false, code: next.code, steps };
        const stoppedBefore = /중지|정지|stop dictation/i.test(previous.raw);
        for (let i = 0; i < 4; i++) {
          const state = i ? await readState() : next;
          const current = exactMic(parseTree(treeFrom(state.result) || ''));
          if (current.length === 1 && /중지|정지|stop dictation/i.test(current[0].raw) !== stoppedBefore) {
            return { ok: true, toggled: stoppedBefore ? 'off' : 'on', chat, steps };
          }
          if (i < 3) await new Promise(resolve => setTimeout(resolve, 150));
        }
        return { ok: false, code: 'toggle-unverified', steps };
      }

      // 3) Find the chat tab. The title may appear in the sidebar and tab; a
      // tab/row with the same text is required, and it must be unique unless
      // one is already selected.
      let { matches, tabbed } = findChatTab(elements, chat);
      let pool = tabbed.length ? tabbed : matches;
      if (pool.length === 0) return { ok: false, code: 'chat-tab-not-found', steps };
      let target = null;
      if (pool.length === 1) {
        target = pool[0];
      } else {
        const selected = pool.filter((element) => element.selected);
        if (selected.length === 1) target = selected[0];
        else return { ok: false, code: 'chat-tab-ambiguous', steps };
      }

      // 4) Focus the chat if its tab is not already selected.
      if (!target.selected) {
        const clicked = await click(target.index);
        if (!clicked.ok) return { ok: false, code: clicked.code || 'focus-click-failed', steps };
        steps.push(`focus:${target.index}`);
        const after = treeFrom(clicked.result);
        if (!after) return { ok: false, code: 'focus-unverified', steps };
        elements = parseTree(after);
        const reselected = elements.filter(
          (element) =>
            element.selected &&
            (element.index === target.index || element.raw.toLowerCase().includes(title.toLowerCase())),
        );
        if (reselected.length !== 1) {
          return { ok: false, code: 'focus-unverified', steps };
        }
        // The app state must still show the coordinator chat as selected.
        ({ matches, tabbed } = findChatTab(elements, chat));
        pool = tabbed.length ? tabbed : matches;
        if (pool.length === 0 || !pool.some((element) => element.selected)) {
          return { ok: false, code: 'focus-unverified', steps };
        }
        target = pool.find((element) => element.selected) || target;
      } else {
        steps.push('already-focused');
      }

      // 5) Find exactly one composer dictation button in the focused chat.
      let buttons = findDictationButton(elements);
      if (buttons.length === 0) {
        return { ok: false, code: 'dictation-button-not-found', steps };
      }
      if (buttons.length > 1) {
        return { ok: false, code: 'dictation-button-ambiguous', steps };
      }
      const button = buttons[0];
      if (button.element.disabled) {
        return { ok: false, code: 'dictation-button-disabled', steps };
      }

      if (focusOnly) {
        const bundle = require('node:path').resolve(orcaPath, '../../..');
        if (process.platform === 'darwin' && bundle.endsWith('.app')) {
          await defaultRunCommand('/usr/bin/open', ['-a', bundle]);
        }
        return { ok: true, action: 'coordinator-focus', chat };
      }
      // 6) Click once, then verify the label toggled. No retries and no keys.
      const micClick = await click(button.element.index);
      if (!micClick.ok) return { ok: false, code: micClick.code || 'dictation-click-failed', steps };
      steps.push(`dictation:${button.element.index}`);
      const finalTree = treeFrom(micClick.result);
      if (!finalTree) return { ok: false, code: 'toggle-unverified', steps };
      const afterElements = parseTree(finalTree);
      const afterButtons = findDictationButton(afterElements);
      const toggled = button.state === 'on' ? 'off' : 'on';
      // After turning on, the button reads "Stop dictation"; after turning off, "Start dictation".
      const expected = toggled === 'on' ? STOP_LABELS : START_LABELS;
      const verified = afterButtons.some((item) => hasAny(`${item.element.text} ${item.element.raw}`, expected));
      if (!verified) return { ok: false, code: 'toggle-unverified', steps };

      lastResult = { ok: true, toggled, chat, steps, at: now() };
      return lastResult;
    } catch (error) {
      const code = error && error.code === 'ENOENT' ? 'cli-not-found' : 'command-failed';
      return { ok: false, code, error, steps };
    } finally {
      inFlight = false;
    }
  }

  return { press, lastResult: () => lastResult, parseTree };
}

module.exports = {
  createDictationController,
  parseTree,
  findChatTab,
  findDictationButton,
  START_LABELS,
  STOP_LABELS,
  DEFAULT_APP,
};
