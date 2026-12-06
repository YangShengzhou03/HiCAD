/* Server-side mark-up for the 截图反馈 shots: colour arrow heads, boxes and a crop.
 *
 * Why this is not drawn in the page: everything a report needs on the picture (a red box round
 * the wrong dimension, an arrow from the phrase to the place it is about) is already drawn by
 * the page while the user places it - the only thing the page cannot do is write the cropped,
 * marked picture back as one PNG. A canvas `toBlob` of the crop rectangle would need the source
 * image to be untainted and re-rastered at the zoom it was displayed at, and the stored file
 * would then differ from what the user saw.
 *
 * So the shot that is stored is the whole screen exactly as captured (annotate.ts draws into a
 * scratch copy on the user's screen and throws it away), and this module re-draws the same
 * marks on that copy, keeping colours and screen coordinates untouched even when the view on
 * screen was rotated or the paper was dark. Everything is written through zlib, the same way
 * the other image code in this project writes PNG, so the deploy package carries no image
 * dependency: an RGBA raster is filtered, deflated and wrapped in the PNG chunks below.
 *
 * Coordinates: every rectangle/point is in CSS pixels of the captured screen. `dpr` (the
 * device pixel ratio the page captured at) scales them onto the picture's own pixels. */
import { deflateSync, inflateSync } from 'node:zlib';

export interface Raster { width: number; height: number; data: Buffer }

export interface Rgba { r: number; g: number; b: number; a: number }

/* ---------------- PNG ---------------- */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** Encode an RGBA raster as a PNG (8-bit truecolour + alpha, one filter per row). */
export function encodePng(raster: Raster): Buffer {
  const { width, height, data } = raster;
  const stride = width * 4;
  /* Sub/Up pick the smaller of the two residuals per row, like the usual encoders: a screenshot
   * is mostly flat, so Up wins nearly everywhere and the file stays a few hundred KB. */
  const raw = Buffer.alloc((stride + 1) * height);
  let prev: Buffer = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * stride, y * stride + stride);
    let su = 0, up = 0;
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? row[i - 4] : 0;
      su += Math.abs(((row[i] - left) << 24) >> 24);
      up += Math.abs(((row[i] - prev[i]) << 24) >> 24);
    }
    const base = y * (stride + 1);
    if (up <= su) {
      raw[base] = 2;
      for (let i = 0; i < stride; i++) raw[base + 1 + i] = (row[i] - prev[i]) & 0xff;
    } else {
      raw[base] = 1;
      for (let i = 0; i < stride; i++) raw[base + 1 + i] = (row[i] - (i >= 4 ? row[i - 4] : 0)) & 0xff;
    }
    prev = row;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   /* bit depth */
  ihdr[9] = 6;   /* colour type: RGBA */
  ihdr[10] = 0;  /* deflate */
  ihdr[11] = 0;  /* adaptive filtering */
  ihdr[12] = 0;  /* no interlace */
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Parse the PNG a browser produced. Restricted to what `canvas.toBlob`/CDP capture emit:
 *  8-bit truecolour with or without alpha, no interlace. Throws on anything else, and the
 *  caller then keeps the picture unmarked rather than losing the report. */
export function decodePng(png: Buffer): Raster {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 图片');
  let pos = 8;
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idat: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString('latin1', pos + 4, pos + 8);
    const body = png.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === 'PLTE') palette = Buffer.from(body);
    else if (type === 'tRNS') trns = Buffer.from(body);
    else if (type === 'IDAT') idat.push(Buffer.from(body));
    else if (type === 'IEND') break;
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR');
  if (interlace) throw new Error('PNG 为隔行扫描，暂不支持标注');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : colorType === 3 ? 1 : 0;
  if (!channels) throw new Error(`不支持的 PNG 颜色类型 ${colorType}`);
  if (depth === 16) throw new Error('16 位 PNG 暂不支持标注');
  if (depth !== 8) throw new Error(`不支持的 PNG 位深 ${depth}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('PNG 数据不完整');
  const px = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const row = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = src[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`PNG 过滤器 ${filter} 无效`);
      row[i] = v & 0xff;
    }
    prev = row;
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    if (channels === 4) {
      data[o] = px[o]; data[o + 1] = px[o + 1]; data[o + 2] = px[o + 2]; data[o + 3] = px[o + 3];
    } else if (channels === 3) {
      data[o] = px[i * 3]; data[o + 1] = px[i * 3 + 1]; data[o + 2] = px[i * 3 + 2]; data[o + 3] = 255;
    } else if (colorType === 3) {
      const idx = px[i];
      const p = palette || Buffer.alloc(0);
      data[o] = p[idx * 3] || 0; data[o + 1] = p[idx * 3 + 1] || 0; data[o + 2] = p[idx * 3 + 2] || 0;
      data[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (channels === 2) {
      const g = px[i * 2];
      data[o] = g; data[o + 1] = g; data[o + 2] = g; data[o + 3] = px[i * 2 + 1];
    } else {
      const g = px[i];
      data[o] = g; data[o + 1] = g; data[o + 2] = g; data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

/* ---------------- drawing ---------------- */
function blend(raster: Raster, x: number, y: number, color: Rgba, cov: number): void {
  if (x < 0 || y < 0 || x >= raster.width || y >= raster.height) return;
  const a = Math.max(0, Math.min(1, cov)) * (color.a / 255);
  if (a <= 0) return;
  const o = (y * raster.width + x) * 4;
  const d = raster.data;
  d[o] = Math.round(color.r * a + d[o] * (1 - a));
  d[o + 1] = Math.round(color.g * a + d[o + 1] * (1 - a));
  d[o + 2] = Math.round(color.b * a + d[o + 2] * (1 - a));
  d[o + 3] = Math.max(d[o + 3], Math.round(255 * a));
}

/** Fill the region of pixels within `pad` of the segment a-b (an antialiased thick line). */
function thickLine(raster: Raster, ax: number, ay: number, bx: number, by: number, width: number, color: Rgba): void {
  const half = width / 2;
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy || 1;
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - half - 1));
  const x1 = Math.min(raster.width - 1, Math.ceil(Math.max(ax, bx) + half + 1));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by) - half - 1));
  const y1 = Math.min(raster.height - 1, Math.ceil(Math.max(ay, by) + half + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let t = ((px - ax) * vx + (py - ay) * vy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - (ax + vx * t), dy = py - (ay + vy * t);
      const d = Math.sqrt(dx * dx + dy * dy);
      const cov = half + 0.5 - d;
      if (cov > 0) blend(raster, x, y, color, Math.min(1, cov));
    }
  }
}

/** A solid filled triangle (the arrow head): half-plane coverage per pixel. */
function triangle(raster: Raster, p: Array<{ x: number; y: number }>, color: Rgba): void {
  const xs = p.map((q) => q.x), ys = p.map((q) => q.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - 1));
  const x1 = Math.min(raster.width - 1, Math.ceil(Math.max(...xs) + 1));
  const y0 = Math.max(0, Math.floor(Math.min(...ys) - 1));
  const y1 = Math.min(raster.height - 1, Math.ceil(Math.max(...ys) + 1));
  const edge = (a: { x: number; y: number }, b: { x: number; y: number }, x: number, y: number): number =>
    (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
  const area = edge(p[0], p[1], p[2].x, p[2].y);
  if (Math.abs(area) < 1e-9) return;
  const s = area > 0 ? 1 : -1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const cx = x + 0.5, cy = y + 0.5;
      const e0 = edge(p[0], p[1], cx, cy) * s;
      const e1 = edge(p[1], p[2], cx, cy) * s;
      const e2 = edge(p[2], p[0], cx, cy) * s;
      /* distance to the nearest edge, in pixels: the smallest barycentric height */
      const area2 = Math.abs(area);
      const dist = Math.min(e0, e1, e2) / Math.sqrt(area2);
      if (dist > -0.5) blend(raster, x, y, color, Math.min(1, dist + 0.5));
    }
  }
}

/** Crop the raster to `rect` (CSS px * dpr, clipped to the picture) and return the new raster
 *  together with the origin it was cut from, so marks can be shifted into it. */
export function cropRaster(raster: Raster, rect: { x: number; y: number; w: number; h: number }): { raster: Raster; origin: { x: number; y: number } } {
  const x0 = Math.max(0, Math.min(raster.width - 1, Math.floor(rect.x)));
  const y0 = Math.max(0, Math.min(raster.height - 1, Math.floor(rect.y)));
  const x1 = Math.max(x0 + 1, Math.min(raster.width, Math.ceil(rect.x + rect.w)));
  const y1 = Math.max(y0 + 1, Math.min(raster.height, Math.ceil(rect.y + rect.h)));
  const w = x1 - x0, h = y1 - y0;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    raster.data.copy(data, y * w * 4, ((y0 + y) * raster.width + x0) * 4, ((y0 + y) * raster.width + x0 + w) * 4);
  }
  return { raster: { width: w, height: h, data }, origin: { x: x0, y: y0 } };
}

export interface MarkStyle { color: Rgba; lineWidth: number }

/** Draw the marks of one report onto a raster (coordinates already in the picture's pixels).
 *  A phrase is a dot where the user clicked, an arrow to what it is about, and - when the phrase
 *  quotes an area - a washed frame round that area. */
export function paintMarks(raster: Raster, marks: Array<{
  box?: { x: number; y: number; w: number; h: number } | null;
  anchor?: { x: number; y: number } | null;
  arrow: { from: { x: number; y: number }; to: { x: number; y: number } } | null;
}>, style: MarkStyle): void {
  const { color } = style;
  const lw = Math.max(2, style.lineWidth);
  for (const m of marks) {
    /* the phrase's frame: a hairline wash so the box reads as a highlight, plus a crisp rule */
    if (m.box && m.box.w > 1 && m.box.h > 1) {
      const x0 = m.box.x, y0 = m.box.y, x1 = m.box.x + m.box.w, y1 = m.box.y + m.box.h;
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(raster.height, Math.ceil(y1)); y++) {
        for (let x = Math.max(0, Math.floor(x0)); x < Math.min(raster.width, Math.ceil(x1)); x++) {
          blend(raster, x, y, { ...color, a: 42 }, 1);
        }
      }
      thickLine(raster, x0, y0, x1, y0, lw, color);
      thickLine(raster, x1, y0, x1, y1, lw, color);
      thickLine(raster, x1, y1, x0, y1, lw, color);
      thickLine(raster, x0, y1, x0, y0, lw, color);
    }
    /* the dot: an open ring, so the drawing under it is still readable */
    if (m.anchor) {
      const r = Math.max(5, lw * 2.2);
      const steps = Math.max(24, Math.round(r * 8));
      let px = m.anchor.x + r, py = m.anchor.y;
      for (let i = 1; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const nx = m.anchor.x + Math.cos(a) * r, ny = m.anchor.y + Math.sin(a) * r;
        thickLine(raster, px, py, nx, ny, lw, color);
        px = nx; py = ny;
      }
    }
    if (!m.arrow) continue;
    const { from, to } = m.arrow;
    const vx = to.x - from.x, vy = to.y - from.y;
    const len = Math.hypot(vx, vy);
    if (len < 4) continue;
    const ux = vx / len, uy = vy / len;
    const head = Math.min(18, Math.max(9, len * 0.28));
    const spread = head * 0.46;
    /* the shaft stops at the base of the head so the head stays solid */
    thickLine(raster, from.x, from.y, to.x - ux * head * 0.8, to.y - uy * head * 0.8, lw, color);
    triangle(raster, [
      { x: to.x, y: to.y },
      { x: to.x - ux * head - uy * spread, y: to.y - uy * head + ux * spread },
      { x: to.x - ux * head + uy * spread, y: to.y - uy * head - ux * spread }
    ], color);
  }
}

/** Mean colour of a square of the raster: what a test reads to prove a mark is where it says. */
export function areaMean(raster: Raster, cx: number, cy: number, radius: number): { r: number; g: number; b: number } {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(raster.height - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(raster.width - 1, Math.ceil(cx + radius)); x++) {
      const o = (y * raster.width + x) * 4;
      r += raster.data[o]; g += raster.data[o + 1]; b += raster.data[o + 2]; n++;
    }
  }
  return n ? { r: r / n, g: g / n, b: b / n } : { r: 0, g: 0, b: 0 };
}

/** "rgba(r,g,b,a)" -> Rgba, for the mark colour the page sends along with the report. */
export function parseColor(value: string | undefined, fallback: Rgba): Rgba {
  const text = String(value || '').trim();
  let m = /^#([0-9a-f]{6})$/i.exec(text);
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 255 };
  }
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 255 : Math.round(Math.max(0, Math.min(1, Number(m[4]))) * 255) };
  return fallback;
}