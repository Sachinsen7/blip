/* Generates the Blip icons as real PNGs — no image library, just zlib.
   Run:  node tools/make-icons.mjs                                      */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(OUT, { recursive: true });

const INK = [0x12, 0x10, 0x0e];
const YELLOW = [0xff, 0xd4, 0x00];

/* a lightning bolt in 0..1 space */
const BOLT = [
  [0.60, 0.05], [0.25, 0.56], [0.45, 0.56],
  [0.39, 0.95], [0.76, 0.42], [0.54, 0.42]
];

const inPoly = (x, y, poly) => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/** rounded-rect coverage test in 0..1 space */
const inTile = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
};

function render(size) {
  const S = 4;                       // supersampling for smooth edges
  const px = Buffer.alloc(size * size * 4);
  const r = 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let tile = 0, bolt = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const u = (x + (sx + 0.5) / S) / size;
          const v = (y + (sy + 0.5) / S) / size;
          if (inTile(u, v, r)) tile++;
          if (inPoly(u, v, BOLT)) bolt++;
        }
      }
      const n = S * S;
      const a = tile / n;
      const b = (bolt / n) * a;        // bolt clipped to the tile
      const mix = (i) => Math.round(INK[i] * (1 - b / (a || 1)) + YELLOW[i] * (b / (a || 1)));

      const o = (y * size + x) * 4;
      px[o] = a ? mix(0) : 0;
      px[o + 1] = a ? mix(1) : 0;
      px[o + 2] = a ? mix(2) : 0;
      px[o + 3] = Math.round(a * 255);
    }
  }
  return px;
}

/* ---------- minimal PNG writer ---------- */
const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(CRC(body));
  return Buffer.concat([len, body, crc]);
}

function png(size) {
  const px = render(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;                                     // filter: none
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(OUT, `icon${size}.png`), png(size));
  console.log(`icons/icon${size}.png`);
}
