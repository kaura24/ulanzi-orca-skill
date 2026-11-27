'use strict';

/**
 * Minimal WebSocket client for the Ulanzi Studio plugin process.
 *
 * Studio launches `node plugin/app.js 127.0.0.1 3906 <lang>` and speaks JSON on
 * localhost:3906. This implements just what Studio needs (HTTP upgrade, text
 * frames, ping/pong, close, continuation) with no npm dependency.
 */
const net = require('node:net');
const crypto = require('node:crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const length = payload.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const body = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

function decodeFrame(buffer) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const fin = (first & 0x80) !== 0;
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
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('frame too large');
    length = Number(big);
    offset = 10;
  }
  let mask = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask) {
    for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
  }
  return { fin, opcode, payload, consumed: offset + length };
}

/**
 * connectWebSocket(url, { onOpen, onMessage, onClose, onError }) -> { send, close }
 */
function connectWebSocket(url, handlers = {}) {
  const target = new URL(url);
  const host = target.hostname;
  const port = Number(target.port || 80);
  const resource = `${target.pathname || '/'}${target.search || ''}`;
  const key = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto.createHash('sha1').update(key + GUID).digest('base64');

  const socket = net.connect({ host, port });
  let buffer = Buffer.alloc(0);
  let upgraded = false;
  let closed = false;
  let fragments = [];

  function fail(error) {
    if (closed) return;
    closed = true;
    handlers.onError?.(error);
    socket.destroy();
  }

  function writeControl(opcode, payload) {
    if (socket.writable) socket.write(encodeFrame(opcode, payload));
  }

  function handleControl(opcode, payload) {
    if (opcode === 0x8) {
      writeControl(0x8, Buffer.alloc(0));
      closed = true;
      handlers.onClose?.();
      socket.end();
      return;
    }
    if (opcode === 0x9) writeControl(0xa, payload);
  }

  socket.on('connect', () => {
    socket.write(
      `GET ${resource} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n',
    );
  });

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = buffer.subarray(0, end).toString('latin1');
      buffer = buffer.subarray(end + 4);
      const statusLine = head.split('\r\n')[0] || '';
      const accept = /sec-websocket-accept:\s*(\S+)/i.exec(head)?.[1];
      if (!/ 101 /.test(statusLine) || accept !== expectedAccept) {
        fail(new Error('websocket upgrade rejected'));
        return;
      }
      upgraded = true;
      handlers.onOpen?.();
    }

    while (buffer.length > 0) {
      let frame;
      try {
        frame = decodeFrame(buffer);
      } catch (error) {
        fail(error);
        return;
      }
      if (!frame) return;
      buffer = buffer.subarray(frame.consumed);

      if (frame.opcode === 0x1 || frame.opcode === 0x0) {
        if (frame.opcode === 0x0) {
          fragments.push(frame.payload);
          if (!frame.fin) continue;
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          handlers.onMessage?.(text);
          continue;
        }
        if (!frame.fin) {
          fragments = [frame.payload];
          continue;
        }
        handlers.onMessage?.(frame.payload.toString('utf8'));
      } else {
        handleControl(frame.opcode, frame.payload);
      }
    }
  });

  socket.on('error', (error) => fail(error));
  socket.on('close', () => {
    if (closed) return;
    closed = true;
    handlers.onClose?.();
  });

  return {
    send(text) {
      if (!upgraded || closed) return false;
      socket.write(encodeFrame(0x1, Buffer.from(text, 'utf8')));
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      writeControl(0x8, Buffer.alloc(0));
      socket.end();
    },
  };
}

module.exports = { connectWebSocket };
