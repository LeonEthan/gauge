#!/usr/bin/env node
/**
 * Pure Node.js PNG & SVG icon generator (zero native deps).
 * Renders the Inkline editorial paper-and-vermilion-hairline brand icon
 * at 16, 32, 48, 96, and 128 px into public/icon/.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const outDir = path.resolve(process.cwd(), 'public/icon');
fs.mkdirSync(outDir, { recursive: true });

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function blendPixel(buf, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const srcA = a / 255;
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function sdfRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size;
  const pad = s * 0.06;
  const hw = s / 2 - pad;
  const hh = s / 2 - pad;
  const radius = s * 0.22;

  // Warm paper background (#FAF8F5) with fine ink border (#E4DFD5)
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const d = sdfRoundedRect(px, py, s / 2, s / 2, hw, hh, radius);
      if (d <= 0.75) {
        const cov = Math.max(0, Math.min(1, 0.5 - d));
        const isBorder = d > -Math.max(1, s * 0.032);
        const r = isBorder ? 221 : 250;
        const g = isBorder ? 214 : 247;
        const b = isBorder ? 202 : 242;
        blendPixel(buf, s, x, y, r, g, b, Math.round(cov * 255));
      }
    }
  }

  // Draw rounded bars helper (anti-aliased)
  function drawBar(x0, y0, w, h, r, cr, cg, cb) {
    const cx = x0 + w / 2;
    const cy = y0 + h / 2;
    const xStart = Math.max(0, Math.floor(x0 - 2));
    const xEnd = Math.min(s - 1, Math.ceil(x0 + w + 2));
    const yStart = Math.max(0, Math.floor(y0 - 2));
    const yEnd = Math.min(s - 1, Math.ceil(y0 + h + 2));
    for (let y = yStart; y <= yEnd; y++) {
      for (let x = xStart; x <= xEnd; x++) {
        const d = sdfRoundedRect(x + 0.5, y + 0.5, cx, cy, w / 2, h / 2, r);
        if (d <= 0.75) {
          const cov = Math.max(0, Math.min(1, 0.5 - d));
          blendPixel(buf, s, x, y, cr, cg, cb, Math.round(cov * 255));
        }
      }
    }
  }

  // Deep ink source lines (top two lines) #1C1917
  const left = s * 0.22;
  const barH = Math.max(1.6, s * 0.085);
  const rad = barH / 2;
  drawBar(left, s * 0.26, s * 0.56, barH, rad, 28, 25, 23);
  drawBar(left, s * 0.41, s * 0.42, barH, rad, 68, 64, 60);

  // Vermilion hairline (#C84426) + translated interlinear lines (#57534E)
  const hairlineW = Math.max(1.5, s * 0.075);
  drawBar(left, s * 0.57, hairlineW, s * 0.21, hairlineW / 2, 200, 68, 38);
  const txLeft = left + hairlineW + s * 0.075;
  drawBar(txLeft, s * 0.585, s * 0.44, barH * 0.85, rad * 0.85, 168, 63, 38);
  drawBar(txLeft, s * 0.71, s * 0.30, barH * 0.85, rad * 0.85, 120, 113, 108);

  return encodePNG(s, s, buf);
}

for (const size of [16, 32, 48, 96, 128]) {
  fs.writeFileSync(path.join(outDir, `${size}.png`), renderIcon(size));
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="8" y="8" width="112" height="112" rx="28" fill="#FAF7F2" stroke="#DDD6CA" stroke-width="4"/>
  <rect x="28" y="33" width="72" height="11" rx="5.5" fill="#1C1917"/>
  <rect x="28" y="52" width="54" height="11" rx="5.5" fill="#44403C"/>
  <rect x="28" y="73" width="9.5" height="27" rx="4.75" fill="#C84426"/>
  <rect x="47" y="75" width="56" height="9.5" rx="4.75" fill="#A83F26"/>
  <rect x="47" y="91" width="38" height="9.5" rx="4.75" fill="#78716C"/>
</svg>
`;
fs.writeFileSync(path.join(outDir, 'icon.svg'), svg, 'utf8');
console.log('Generated icons in public/icon/');
