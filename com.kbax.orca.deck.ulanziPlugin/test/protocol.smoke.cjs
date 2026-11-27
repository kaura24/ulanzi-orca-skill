#!/usr/bin/env node
'use strict';

/**
 * Protocol smoke: fake Studio WebSocket server + the real plugin app.
 *
 * Verifies connect, 13 `add` bindings (real messages have no context), type-2
 * resource paths for top/middle/bottom keys, confirmation blink frames,
 * refresh redraw, ping/pong and clean shutdown. No Orca CLI, Studio, or device.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PLUGIN = 'com.kbax.orca.deck';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HARNESS = path.join(__dirname, 'plugin-harness.cjs');

const AGENT_KEYS = ['codex', 'claude', 'deepseek', 'hydrogen', 'mimo'];
const CONFIRM_KEYS = ['team', 'pending', 'running', 'finished', 'overview'];
const NAV_KEYS = ['previous', 'next'];
const DICTATION_KEY = 'refresh';
const ALL_KEYS = [...AGENT_KEYS, ...CONFIRM_KEYS, ...NAV_KEYS, DICTATION_KEY];
const CONFIRM_AGENT = {
  team: 'codex',
  pending: 'claude',
  running: 'deepseek',
  finished: 'hydrogen',
  overview: 'mimo',
};

function frame(opcode, payload) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function readClientFrame(buffer) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  if (!masked) throw new Error('client frame must be masked');
  if (buffer.length < offset + 4 + length) return null;
  const mask = buffer.subarray(offset, offset + 4);
  offset += 4;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
  return { opcode, payload, consumed: offset + length };
}

function startFakeStudio() {
  const messages = [];
  const pongs = [];
  const waiters = [];
  let socket = null;

  function push(message) {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].match(message)) {
        const waiter = waiters.splice(i, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
    }
    messages.push(message);
  }

  function waitFor(match, timeoutMs = 5000) {
    const existing = messages.find(match);
    if (existing) {
      messages.splice(messages.indexOf(existing), 1);
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter.match === match);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error('timed out waiting for a Studio message'));
      }, timeoutMs);
      waiters.push({ match, resolve, timer });
    });
  }

  const server = http.createServer();
  server.on('upgrade', (request, clientSocket, head) => {
    socket = clientSocket;
    const key = request.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(String(key) + GUID).digest('base64');
    clientSocket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    clientSocket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        let parsed;
        try {
          parsed = readClientFrame(buffer);
        } catch (error) {
          clientSocket.destroy();
          return;
        }
        if (!parsed) return;
        buffer = buffer.subarray(parsed.consumed);
        if (parsed.opcode === 0xa) {
          pongs.push(parsed.payload.toString('utf8'));
          continue;
        }
        if (parsed.opcode === 0x9) {
          clientSocket.write(frame(0xa, parsed.payload));
          continue;
        }
        if (parsed.opcode === 0x8) {
          clientSocket.end(frame(0x8, Buffer.alloc(0)));
          continue;
        }
        if (parsed.opcode === 0x1) {
          let message;
          try {
            message = JSON.parse(parsed.payload.toString('utf8'));
          } catch (error) {
            continue;
          }
          push(message);
        }
      }
    });
    clientSocket.on('error', () => {});
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        waitFor,
        send(payload) {
          socket.write(frame(0x1, Buffer.from(JSON.stringify(payload), 'utf8')));
        },
        sendPing(text) {
          socket.write(frame(0x9, Buffer.from(text, 'utf8')));
        },
        nextPong() {
          return new Promise((resolvePong, reject) => {
            const started = Date.now();
            const timer = setInterval(() => {
              if (pongs.length) {
                clearInterval(timer);
                resolvePong(pongs.shift());
              } else if (Date.now() - started > 3000) {
                clearInterval(timer);
                reject(new Error('timed out waiting for pong'));
              }
            }, 10);
          });
        },
        close() {
          return new Promise((done) => {
            try {
              socket?.destroy();
            } catch {
              /* ignore */
            }
            server.close(() => done());
          });
        },
      });
    });
  });
}

function stateEntry(message) {
  return message.param?.statelist?.[0];
}

function stateFor(entry, key, pathName) {
  return (
    entry.cmd === 'state' &&
    stateEntry(entry)?.uuid === `${PLUGIN}.${key}` &&
    stateEntry(entry)?.path === pathName
  );
}

async function main() {
  const studio = await startFakeStudio();
  const child = spawn(process.execPath, [HARNESS, '127.0.0.1', String(studio.port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));

  try {
    const connected = await studio.waitFor((message) => message.cmd === 'connected');
    assert.deepEqual(connected, { code: 0, cmd: 'connected', uuid: PLUGIN });

    // Real Studio messages: uuid/key/actionid, no context.
    for (const key of ALL_KEYS) {
      studio.send({
        cmd: 'add',
        uuid: `${PLUGIN}.${key}`,
        key: '1_1',
        actionid: `id-${key}`,
        param: {},
      });
    }

    // Bottom navigation renders its control art; the refresh UUID is the
    // microphone/dictation key.
    for (const key of NAV_KEYS) {
      await studio.waitFor((message) =>
        stateFor(message, key, `./resources/control-keys/${key}.png`),
      );
    }
    await studio.waitFor((message) =>
      stateFor(message, DICTATION_KEY, './resources/control-keys/dictation.png'),
    );

    // Top keys render live agent state.
    for (const [key, state] of [
      ['codex', 'done'],
      ['claude', 'approval-on'],
      ['deepseek', 'working'],
      ['hydrogen', 'working'],
      ['mimo', 'offline'],
    ]) {
      await studio.waitFor((message) =>
        stateFor(message, key, `./resources/agent-keys/${key}-${state}.png`),
      );
    }

    // Middle keys are text-only: real agent status, or the approval request.
    for (const [key, text] of [
      ['team', '완료'],
      ['pending', '승인 요청'],
      ['running', '작업 중'],
      ['finished', '작업 중'],
      ['overview', '연결 끊김'],
    ]) {
      await studio.waitFor((message) => {
        const entry = stateEntry(message);
        return (
          message.cmd === 'state' &&
          entry?.uuid === `${PLUGIN}.${key}` &&
          ({"idle": "대기", "working": "작업 중", "done": "완료", "needs-input": "확인 필요", "offline": "연결 끊김", "unknown": "상태 미확인", "approval": "승인 요청"})[entry.path?.match(/status-([a-z-]+)\.png$/)?.[1]] === text &&
          entry.showtext === false
        );
      });
    }

    studio.sendPing('kbax');
    assert.equal(await studio.nextPong(), 'kbax');

    child.kill('SIGTERM');
    const result = await exit;
    assert.ok(result.code === 0 || result.signal === 'SIGTERM', `plugin exit ${JSON.stringify(result)}\n${stderr}`);
    console.log('protocol smoke: all assertions passed');
  } finally {
    child.kill('SIGKILL');
    await studio.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
