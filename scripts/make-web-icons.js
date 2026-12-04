// Resizes assets/icon.png into the PWA icon sizes using only Node (nearest-neighbour is fine for a flat icon).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function decodePng(buf) {
  let pos = 8; let w; let h; let ct; const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('ascii', pos + 4, pos + 8); const d = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8) throw new Error('8-bit PNG expected'); }
    if (type === 'IDAT') idat.push(d);
    pos += 12 + len;
  }
  const bpp = { 2: 3, 6: 4 }[ct];
  if (!bpp) throw new Error('RGB/RGBA PNG expected');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp; const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0; const b = y ? px[(y - 1) * stride + x] : 0; const c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, px };
}
const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) { const t = Buffer.from(type); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); }
function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function resize(src, size) {
  const out = Buffer.alloc(size * size * 4);
  const k = 4; // 4x4 supersampling for smoother edges
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0; let g = 0; let b = 0; let a = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const sx = Math.min(src.w - 1, Math.floor(((x + (i + 0.5) / k) / size) * src.w));
      const sy = Math.min(src.h - 1, Math.floor(((y + (j + 0.5) / k) / size) * src.h));
      const o = (sy * src.w + sx) * src.bpp; const al = src.bpp === 4 ? src.px[o + 3] : 255;
      r += src.px[o] * al; g += src.px[o + 1] * al; b += src.px[o + 2] * al; a += al;
    }
    const o2 = (y * size + x) * 4;
    out[o2] = a ? r / a : 0; out[o2 + 1] = a ? g / a : 0; out[o2 + 2] = a ? b / a : 0; out[o2 + 3] = a / (k * k);
  }
  return out;
}
function write(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const src = decodePng(fs.readFileSync(path.join(__dirname, '..', 'assets', 'icon.png')));
  for (const s of [192, 512]) fs.writeFileSync(path.join(dir, `icon-${s}.png`), encodePng(s, resize(src, s)));
}
module.exports = { write };
if (require.main === module) write(path.join(__dirname, '..', 'public', 'icons'));
