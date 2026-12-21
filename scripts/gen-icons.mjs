#!/usr/bin/env node
// Generates the PWA PNG icons with zero dependencies (zlib + CRC32).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'icons');

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
};
const png = (size, pixels) => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
};
const make = (size) => {
  const buf = Buffer.alloc(size * size * 4);
  const bg = [0x1c, 0x4e, 0x80, 255];
  const fg = [0xff, 0xff, 0xff, 255];
  const r = size * 0.18;
  const cx = size / 2, cy = size / 2;
  const insideRound = (x, y) => {
    const dx = Math.max(0, Math.abs(x - cx) - (cx - r));
    const dy = Math.max(0, Math.abs(y - cy) - (cy - r));
    return dx * dx + dy * dy <= r * r;
  };
  const headY = size * 0.37, headR = size * 0.11;
  const bodyTop = size * 0.55, bodyW = size * 0.26, bodyBottom = size * 0.80;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      let col = insideRound(x + 0.5, y + 0.5) ? bg : [0, 0, 0, 0];
      const dxh = x + 0.5 - cx, dyh = y + 0.5 - headY;
      let person = dxh * dxh + dyh * dyh <= headR * headR;
      if (!person && y + 0.5 >= bodyTop && y + 0.5 <= bodyBottom) {
        const t = (y + 0.5 - bodyTop) / (bodyBottom - bodyTop);
        const half = bodyW * Math.sqrt(Math.max(0, 1 - Math.pow(t, 2) * 0.78));
        person = Math.abs(x + 0.5 - cx) <= half;
      }
      if (person) col = fg;
      buf[i] = col[0]; buf[i + 1] = col[1]; buf[i + 2] = col[2]; buf[i + 3] = col[3];
    }
  }
  return png(size, buf);
};
fs.mkdirSync(OUT, { recursive: true });
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(OUT, `icon-${size}.png`), make(size));
  console.log(`icon-${size}.png`);
}
