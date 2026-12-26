'use strict';

/**
 * Generates crisp anti-aliased PNG icons for Shreeji Bava PWA
 * using only Node built-in zlib (no external image libraries needed).
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT_DIR = path.resolve(__dirname, '../../public/icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

// CRC32 helper for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  const c2 = vx * vx + vy * vy;
  const t = c2 > 0 ? Math.max(0, Math.min(1, c1 / c2)) : 0;
  const qx = ax + t * vx;
  const qy = ay + t * vy;
  return Math.hypot(px - qx, py - qy);
}

function sdArc(px, py, cx, cy, r, startRad, endRad) {
  // Approximate by polyline for clean rendering of Rupee/SB glyph strokes
  let minD = Infinity;
  const steps = 32;
  for (let i = 0; i < steps; i++) {
    const a1 = startRad + (endRad - startRad) * (i / steps);
    const a2 = startRad + (endRad - startRad) * ((i + 1) / steps);
    const d = sdSegment(
      px, py,
      cx + Math.cos(a1) * r, cy + Math.sin(a1) * r,
      cx + Math.cos(a2) * r, cy + Math.sin(a2) * r
    );
    if (d < minD) minD = d;
  }
  return minD;
}

function mix(a, b, t) {
  const ct = Math.max(0, Math.min(1, t));
  return a + (b - a) * ct;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  const inv = 1 - a;
  buf[idx] = Math.round(r * a + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * a + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * a + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Renders the Shreeji Bava emblem:
 * Soft warm cream-to-sand rounded card with a crisp dark-brown & bronze ₹ ledger symbol.
 */
function renderIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = maskable ? 0.72 : 0.88;
  const aa = 1.4 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const idx = (y * size + x) * 4;

      // Soft warm linen gradient (#EAE6DD -> #D8D2C5)
      const gT = u * 0.45 + v * 0.55;
      buf[idx] = Math.round(mix(0xEA, 0xD8, gT));
      buf[idx + 1] = Math.round(mix(0xE6, 0xD2, gT));
      buf[idx + 2] = Math.round(mix(0xDD, 0xC5, gT));
      buf[idx + 3] = 255;

      // Normalize coordinates relative to emblem center
      const nx = (u - 0.5) / scale;
      const ny = (v - 0.5) / scale;

      if (!maskable) {
        // Subtle inner rounded square card (#F4F1EA -> #DCEBE9)
        const cardDist = sdRoundedRect(nx, ny, 0, 0, 0.44, 0.44, 0.12);
        const cardAlpha = 1 - smoothstep(-aa, aa, cardDist);
        if (cardAlpha > 0) {
          const ct = (nx + 0.5) * 0.4 + (ny + 0.5) * 0.6;
          blendPixel(buf, idx, mix(0xF4, 0xDC, ct), mix(0xF1, 0xEB, ct), mix(0xEA, 0xE9, ct), cardAlpha);
        }
        // Soft teal outline ring (#1D6F6A)
        const borderDist = Math.abs(cardDist + 0.015) - 0.010;
        const borderAlpha = (1 - smoothstep(-aa, aa, borderDist)) * 0.65;
        if (borderAlpha > 0) {
          blendPixel(buf, idx, 0x1D, 0x6F, 0x6A, borderAlpha);
        }
      } else {
        // Circular teal-tinted medallion for maskable icon safe zone
        const ringDist = Math.hypot(nx, ny) - 0.44;
        const fillAlpha = 1 - smoothstep(-aa, aa, ringDist);
        if (fillAlpha > 0) {
          const ct = (nx + 0.5) * 0.4 + (ny + 0.5) * 0.6;
          blendPixel(buf, idx, mix(0xF4, 0xDC, ct), mix(0xF1, 0xEB, ct), mix(0xEA, 0xE9, ct), fillAlpha);
        }
        const strokeAlpha = (1 - smoothstep(-aa, aa, Math.abs(ringDist + 0.018) - 0.011)) * 0.65;
        if (strokeAlpha > 0) {
          blendPixel(buf, idx, 0x1D, 0x6F, 0x6A, strokeAlpha);
        }
      }

      // Stylized Rupee emblem (₹) in deep teal (#155551) + warm amber accent bar (#C26D2D)
      const sw = 0.036; // half stroke width
      const dTopBar = sdSegment(nx, ny, -0.17, -0.22, 0.19, -0.22);
      const dMidBar = sdSegment(nx, ny, -0.17, -0.09, 0.19, -0.09);
      const dCurve = sdArc(nx, ny, -0.02, -0.085, 0.135, -Math.PI * 0.5, Math.PI * 0.5);
      const dTopJoin = sdSegment(nx, ny, -0.17, -0.22, -0.02, -0.22);
      const dBotJoin = sdSegment(nx, ny, -0.16, 0.05, -0.02, 0.05);
      const dLeg = sdSegment(nx, ny, -0.14, 0.05, 0.14, 0.29);

      const rupeeDist = Math.min(dTopBar, dMidBar, dCurve, dTopJoin, dBotJoin, dLeg) - sw;
      const rupeeAlpha = 1 - smoothstep(-aa, aa, rupeeDist);
      if (rupeeAlpha > 0) {
        blendPixel(buf, idx, 0x15, 0x55, 0x51, rupeeAlpha);
      }

      // Warm amber accent underline (#C26D2D)
      const dAccent = sdSegment(nx, ny, -0.21, 0.36, 0.21, 0.36) - 0.018;
      const accentAlpha = 1 - smoothstep(-aa, aa, dAccent);
      if (accentAlpha > 0) {
        blendPixel(buf, idx, 0xC2, 0x6D, 0x2D, accentAlpha);
      }
    }
  }

  return encodePNG(size, size, buf);
}

fs.writeFileSync(path.join(OUT_DIR, 'icon-192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(OUT_DIR, 'icon-512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(OUT_DIR, 'icon-maskable-512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(OUT_DIR, 'apple-touch-icon.png'), renderIcon(180, false));

console.log('Generated Shreeji Bava PWA icons in:', OUT_DIR);
