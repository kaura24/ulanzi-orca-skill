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
  alpha: inflateSync(Buffer.from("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", 'base64')),
};

const DATE_ATLAS = {
  chars: ["0","1","2","3","4","5","6","7","8","9","-"],
  cellW: 24,
  cellH: 34,
  advances: {"0":16,"1":16,"2":16,"3":16,"4":16,"5":16,"6":16,"7":16,"8":16,"9":16,"-":12},
  alpha: inflateSync(Buffer.from("eNrtmHlsFFUcx6cnN1ZuhHIolxwFESqKNrYURIwQQSQoWChQBQQFOYQgiBIBBUFE5HCh0KqAch8tlEBSpFAwkhYKAoVCC5giV1vAttvZj87Odue9mUkkxqTE7Pef/e1nd2d/8+b93u9QlP+3guOSsy+kjK9iws2zcetyWwnXzQVyzgLXmol8Gdzq6a9EXIH1Am7ghImaEQO0MXgMXArWDL9Mzxd0rYNNurUCdhl8PyzUrWmQYfBMGK9bg+GKwc/ACN3qB9cNngazdWscnDH4VlirWwvhoMGnQ5pu7fB6oOlJoLtmtCuDXgb3Owrp/oqiJMOZQGEhnnNBzodTtIXrKy3oKJe+zkw2PYCeRzR6vJ/1iTWKiAxVfKo4xTkcS620wW6gwIL7/YEdXwCuZBueQV50FzueEKLY8XBFseWKj/v0IKhu7MoTJ1ePrmvC7XP1Yy+nnYSfvQ2FKSlFUNBB5JmQVFVRGmbBXAG3hOJqmvEaZAo8bNu2eW6jA9y082oY7LfB1XNhiBUHJcEeKw74Ec7Ut+DADZBjPaGDNkPeoxZcaTtkN7PgykmQ9YgFV02BC3WsFzkAHF6lS8jYTRDU85+5TxWuJu8lZGUmTG5qwj2u6w/rRh8Jv1wGeVt25oMrSuR7YUGAolTfA8vFHFVGXoBmRMJFgdfs3FnfmeGQauOU3xqYYg7sqOixKZDob+IDNTcP9zZjnXN+QoCJVwltOmBlPnxvtxqt70GU3QcHYIbxbkZu7ge69St8KmWE/Baa0QsYJPz8JBR9GRvnKIPsIIGHppdHxaGGcpn82akycGbOC7LG5FNdK/v2bQUqaInD4Zhu5dO055hmwS3+pNiO78M11Ya/CSu7WXmd61wNseFrYYBi5T1gi2Lllc9R0MiGz4HRipW3LeWQnw0/SKk7j5p4ZSjL13QTcDpbCVxUa+9Cxnu09+/+Lj6+gWWJetqt27/gPlVUNebw6l1T6VyuXSLvDS5V1w6RD/U22LImwkt2fC50sePfQuNqw+ZP6xYo8224XnBnvKKBEk9DvcOVi9p2lj44B0fCFCV0FzjrCfybxNU13Mf3cRho58Bs+NqOj4KdwjSksPC3wPLwXiZ8LR2maq9Rd+FFgY8Btr49ZPk9SPETE+nM8n5/UyX5D185dA9K0z8KsNaTnbpX8e3cipJ//y0nL22f1cEcSMf0x1j8joRrnoayo0mX8Q6adM2Ha50UJWAmFD5s4NrFEKPPu1JTXzX465DuZ+PMGpin1Og7fUp4oLkaGtr/quZP4XCRn4D3VdQiQB0m8AvAnTdC/J9IBbWlNGejh2ZUOwlvGXwV4E1MQqE2FQp1a4R00kdCaXW3lQA/CH+sFYzaDu9TLNdjHVVImxKzugRSpVsbfscTLztMMdBqfzE4j34caC0HwiKq+vZthai7kV4ci+R226t8gcd4covqkrm4wTbb4Jo3cHW04bO882NJtQpwhdlnpZ9scP07uDrY8MWw0QY3LsbV3oYvhw02uHkpajsbHi+Pzr0dUBlqWxu+Xg4s7+TDhfq4Dd8K3/n25wOoVpMSs04kTHzMhGPu6tFSOEjCE4CMpcuykI5nRcmCpf6KEuCAY+LFQXVPixoDjQ3eDErddVEdFcTR3M8wzXPMp4jXb5oM2ydO2g3bG8mOxqqam87BMg1Z5fG/aFkNsdc/CBeHtw8beRn2BUthftHtRsPfQcioybDAU8hJkX0KvtCtFdINb4Q8d98emg9rDN5VhStjw7uNywenGNqRV8uPpdzu0g3UW3vOBepZRy3rkLBbuC+/VNx8LNZxOiM+zpz2o4v0x3hYnrAOKAFnWoYLd5ttzMFKYM9DitLklLRNtH143l2XNyhF7SQ19V/pVirMMfg677QJ6fQeCel6LQL8Iowe0H8QvBm4pUgX4tTyxMtsg3ti9Zmg31ZaBOTKZemSzEu74vyHyAHv1eew2HjXJiZGnxvWvw29hXFXKWqEZiTC6UC5LytZNCh2D3Jbo9RO8oSLa4xpQjg5W+tsUqOtroQ8/0x937716b/V9DlufWLmnjm5er+869O6fCt6f/oL9J54Sw==", 'base64')),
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
