'use strict';
/**
 * Adjusted dynamic time & date renderer for the D200 bottom 458x196 wide LCD.
 * Preserves exact API ({ UUID, frame, createWideStatus }) and base.rgb.z RGB24 format
 * from d200-live-status/plugin/wide-status.cjs while alpha-blending crisp SF Pro digits.
 */
const fs = require('node:fs');
const path = require('node:path');
const { deflateSync, inflateSync } = require('node:zlib');

const UUID = 'com.kbax.orca.deck.statuswide';
const width = 458;
const height = 196;

const assetDirs = [
  path.join(__dirname, '../resources/wide-status'),
  __dirname,
];
const assets = assetDirs.find((dir) => fs.existsSync(path.join(dir, 'base.rgb.z'))) || assetDirs[0];
const base = inflateSync(fs.readFileSync(path.join(assets, 'base.rgb.z')));

const TIME_COLOR = [152, 228, 206];
const DATE_COLOR = [180, 198, 202];

const TIME_ATLAS = {
  chars: ["0","1","2","3","4","5","6","7","8","9",":","-"],
  cellW: 52,
  cellH: 72,
  advances: {"0":41,"1":41,"2":41,"3":41,"4":41,"5":41,"6":41,"7":41,"8":41,"9":41,":":22,"-":32},
  alpha: fs.readFileSync(path.join(assets, 'time-glyphs.alpha')),
};

const DATE_ATLAS = {
  chars: ["0","1","2","3","4","5","6","7","8","9","-"],
  cellW: 24,
  cellH: 34,
  advances: {"0":16,"1":16,"2":16,"3":16,"4":16,"5":16,"6":16,"7":16,"8":16,"9":16,"-":12},
  alpha: fs.readFileSync(path.join(assets, 'date-glyphs.alpha')),
};

function chunk(name, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  data.copy(result, 8);
  let crc = 0xffffffff;
  for (const value of result.subarray(4, -4)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  result.writeUInt32BE((~crc) >>> 0, result.length - 4);
  return result;
}

const clockFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Seoul',
});

const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Seoul',
});

function drawText(pixels, text, atlas, y0, color) {
  if (!text) return;
  const glyphs = Array.from(text);
  let totalW = 0;
  for (const ch of glyphs) {
    totalW += atlas.advances[ch] || Math.round(atlas.cellW * 0.7);
  }
  let cursorX = Math.round((width - totalW) / 2);
  const { cellW, cellH, chars, alpha } = atlas;
  const cellArea = cellW * cellH;
  const [cr, cg, cb] = color;

  for (const ch of glyphs) {
    const adv = atlas.advances[ch] || Math.round(cellW * 0.7);
    const idx = chars.indexOf(ch);
    if (idx >= 0) {
      const dstLeft = Math.round(cursorX + (adv - cellW) / 2);
      const maskStart = idx * cellArea;
      for (let sy = 0; sy < cellH; sy++) {
        const dy = y0 + sy;
        if (dy < 0 || dy >= height) continue;
        for (let sx = 0; sx < cellW; sx++) {
          const dx = dstLeft + sx;
          if (dx < 0 || dx >= width) continue;
          const a = alpha[maskStart + sy * cellW + sx];
          if (a === 0) continue;
          const off = (dy * width + dx) * 3;
          if (a === 255) {
            pixels[off] = cr;
            pixels[off + 1] = cg;
            pixels[off + 2] = cb;
          } else {
            const sa = a / 255;
            const inv = 1 - sa;
            pixels[off] = Math.round(cr * sa + pixels[off] * inv);
            pixels[off + 1] = Math.round(cg * sa + pixels[off + 1] * inv);
            pixels[off + 2] = Math.round(cb * sa + pixels[off + 2] * inv);
          }
        }
      }
    }
    cursorX += adv;
  }
}

function frame(time, date = '') {
  const pixels = Buffer.from(base);
  const hasDate = typeof date === 'string' && date.trim().length > 0;
  const timeY = hasDate ? 82 : 100;
  drawText(pixels, time, TIME_ATLAS, timeY, TIME_COLOR);
  if (hasDate) {
    drawText(pixels, date, DATE_ATLAS, 152, DATE_COLOR);
  }

  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function createWideStatus(studio, now = () => new Date()) {
  const contexts = new Map();
  let lastTime;
  let data;
  function draw(context) {
    const instant = now();
    const time = clockFormat.format(instant);
    const date = dateFormat.format(instant);
    const stamp = date + time;
    if (contexts.get(context) === stamp) return;
    if (stamp !== lastTime) {
      data = 'data:image/png;base64,' + frame(time, date).toString('base64');
      lastTime = stamp;
    }
    if (studio.setWideImage(context, data)) contexts.set(context, stamp);
  }
  return {
    bind(message) {
      if (message?.uuid !== UUID || message.key !== '3_2' || !message.context) return false;
      if (!contexts.has(message.context)) contexts.set(message.context, null);
      draw(message.context);
      return true;
    },
    clear(context) {
      contexts.delete(context);
    },
    update() {
      for (const context of contexts.keys()) draw(context);
    },
  };
}

module.exports = { UUID, frame, createWideStatus };
