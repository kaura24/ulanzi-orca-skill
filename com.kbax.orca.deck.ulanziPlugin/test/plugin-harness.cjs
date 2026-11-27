#!/usr/bin/env node
'use strict';

/**
 * Test harness: runs the real plugin app against a fake Orca adapter and the
 * real Studio WebSocket protocol (pointed at the fake server from
 * protocol.smoke.cjs). Never contacts Orca or Ulanzi Studio.
 */
const { createApp } = require('../plugin/app.js');

const [address = '127.0.0.1', port = '3906'] = process.argv.slice(2);

const snapshot = {
  panels: [
    { key: 'codex', handle: 'term_codex', status: 'done' },
    { key: 'claude', handle: 'term_claude', status: 'needs-input' },
    { key: 'deepseek', handle: 'term_deepseek', status: 'working' },
    { key: 'hydrogen', handle: 'term_hydrogen', status: 'working' },
    { key: 'mimo', handle: 'term_mimo', status: 'offline' },
  ],
  approvals: [
    {
      worker: { handle: 'term_claude', dispatchId: 'D1' },
      approvalId: 'A1',
      state: 'open',
      allowedActions: ['allow', 'deny'],
      summary: { title: 'Allow build.sh?' },
    },
  ],
  canApprove: true,
};

const orca = {
  async getSnapshot() {
    return JSON.parse(JSON.stringify(snapshot));
  },
  async openPanel(handle) {
    return { ok: true, handle };
  },
  async approve() {
    return { ok: true };
  },
};

const app = createApp({
  config: { pollMs: 60000, blinkMs: 120, addRefreshMs: 10 },
  orca,
  permissions: { enabled: () => true },
  url: `ws://${address}:${port}`,
  log: (...parts) => console.error('[harness]', ...parts),
  onClose: () => process.exit(0),
});

app.start();
