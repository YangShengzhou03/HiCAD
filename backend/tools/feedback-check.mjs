#!/usr/bin/env node
/* Server-side check of the 截图反馈 store: post a report made of a synthetic capture, read the
 * cropped + painted picture back, and prove the mark landed where the phrase said.
 *
 *   node tools/feedback-check.mjs [http://127.0.0.1:7899]
 *
 * A code review cannot answer "is the arrow on the thing the user pointed at": that is geometry.
 * The capture drawn here has a known layout (a grid, a red-ish circle at a known place), the
 * report marks a known point, and the check reads the returned PNG's pixels at that point. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = (process.argv[2] || process.env.HICAD_URL || 'http://127.0.0.1:7899').replace(/\/$/, '');
const OUT = resolve('logs/feedback-check');
mkdirSync(OUT, { recursive: true });
const MARK = [255, 107, 91]; /* #ff6b5b, the dark theme's mark colour */

/* ---------------- a tiny PNG encoder: the check writes the "screen" itself ---------------- */
import { deflateSync, inflateSync } from 'node:zlib';
const T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
}
export function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function decodePng(png) {
  let pos = 8, width = 0, height = 0, colorType = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos), type = png.toString('latin1', pos + 4, pos + 8);
    const body = png.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); colorType = body[9]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
  }
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!ch) throw new Error(`unexpected colour type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const row = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? row[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = src[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, s = x * ch;
      if (ch === 4) { out[o] = row[s]; out[o + 1] = row[s + 1]; out[o + 2] = row[s + 2]; out[o + 3] = row[s + 3]; }
      else { out[o] = row[s]; out[o + 1] = row[s + 1]; out[o + 2] = row[s + 2]; out[o + 3] = 255; }
    }
    prev = row;
  }
  return { width, height, data: out };
}
const mean = (img, cx, cy, r) => {
  let R = 0, G = 0, B = 0, n = 0;
  for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(img.height, cy + r); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(img.width, cx + r); x++) {
      const o = (y * img.width + x) * 4; R += img.data[o]; G += img.data[o + 1]; B += img.data[o + 2]; n++;
    }
  }
  return { r: R / n, g: G / n, b: B / n };
};
const isMark = (c) => Math.abs(c.r - MARK[0]) < 70 && Math.abs(c.g - MARK[1]) < 70 && Math.abs(c.b - MARK[2]) < 70;

/* ---------------- the synthetic screen: 1440x900 CSS, DPR 2 ---------------- */
const CSS_W = 1440, CSS_H = 900, DPR = 2;
const W = CSS_W * DPR, H = CSS_H * DPR;
const px = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    /* dark paper with a faint grid, like the viewer's background */
    const grid = (x % 80 === 0 || y % 80 === 0) ? 14 : 0;
    px[o] = 11 + grid; px[o + 1] = 15 + grid; px[o + 2] = 20 + grid; px[o + 3] = 255;
  }
}
const fill = (x0, y0, w, h, col) => {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const o = (y * W + x) * 4; px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2]; px[o + 3] = 255;
  }
};
/* a white sheet with a black circle, at CSS (300,200,400,300) */
fill(300 * DPR, 200 * DPR, 400 * DPR, 300 * DPR, [250, 250, 248]);
for (let a = 0; a < 360; a += 1) {
  const rad = a * Math.PI / 180;
  for (let t = 0.98; t <= 1; t += 0.005) {
    const cx = (500 + Math.cos(rad) * 120 * t) * DPR, cy = (350 + Math.sin(rad) * 120 * t) * DPR;
    fill(Math.round(cx), Math.round(cy), 2, 2, [20, 20, 20]);
  }
}
/* the phrase's target: a dimension-like tick at CSS (700, 500) */
fill(700 * DPR - 2, 500 * DPR - 2, 4, 4, [20, 20, 20]);
const capture = encodePng(W, H, px);
writeFileSync(join(OUT, '0-capture.png'), capture);

/* ---------------- the report ---------------- */
const box = { x: 640, y: 470, w: 120, h: 22 };
const arrow = { from: { x: 760, y: 481 }, to: { x: 700, y: 500 } };
const report = {
  title: 'probe.dwg · 第 1 页',
  doc: 'probe.dwg',
  url: 'http://127.0.0.1:7899/',
  screen: { width: CSS_W, height: CSS_H, dpr: DPR, theme: 'dark', page: 1, pages: 1, zoom: 100 },
  spots: [{
    text: '这个尺寸标错了',
    anchor: { x: 700, y: 500 },
    box,
    arrow,
    answer: 'R120',
    shot: { x: 0, y: 0, w: CSS_W, h: CSS_H, capture: 'cap1', dpr: DPR }
  }],
  images: { cap1: `data:image/png;base64,${capture.toString('base64')}` }
};
const post = await fetch(`${BASE}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
const saved = await post.json();
if (!post.ok) { console.error('POST failed', post.status, saved); process.exit(1); }
const id = saved.item.id;
console.log('saved', id, 'shots', saved.item.shots, 'thumb', saved.item.thumb);

/* the list shows it */
const list = await (await fetch(`${BASE}/api/feedback/list`)).json();
const row = list.items.find((x) => x.id === id);
console.log('list row:', row && { title: row.title, status: row.status, spots: row.spots });

/* the picture is the capture, cropped to the shot, with the marks painted in */
const pngRes = await fetch(`${BASE}/api/feedback/png?id=${id}&f=${row && saved.item.shots[0].file}`);
const png = Buffer.from(await pngRes.arrayBuffer());
writeFileSync(join(OUT, '1-shot.png'), png);
const img = decodePng(png);
console.log('shot size', img.width, 'x', img.height, '(expected', W, 'x', H + ')');

/* geometry: the sample points are in picture px, which for a full-page shot is page x DPR -
 * note the host paints with the capture's own dpr, so the coordinates are scaled by the same
 * ratio the picture was cut at */
const shot = saved.item.shots[0];
const scale = img.width / shot.w;   /* picture px per CSS px */
const at = (p) => ({ x: p.x * scale, y: p.y * scale });
const tip = at(arrow.to);
const head = mean(img, tip.x, tip.y, 6);
const tail = mean(img, at(arrow.from).x, at(arrow.from).y, 4);
const far = mean(img, W - 30, 40, 6);
const frame = mean(img, at({ x: box.x, y: box.y }).x, at({ x: box.x, y: box.y }).y, 3);
const inside = mean(img, at({ x: box.x + box.w / 2, y: box.y + box.h / 2 }).x, at({ x: box.x + box.w / 2, y: box.y + box.h / 2 }).y, 4);
/* The arrow's real landing point: the red pixel of the head nearest the expected tip. A mean
 * round the tip would average the drawing underneath (the tip is antialiased), and the centroid
 * of the head sits ~2/3 of a head length back along the shaft on purpose - the point of an arrow
 * is its point. */
let nearest = Infinity;
let count = 0;
for (let y = Math.max(0, Math.floor(tip.y - 30 * scale)); y < Math.min(img.height, tip.y + 30 * scale); y++) {
  for (let x = Math.max(0, Math.floor(tip.x - 30 * scale)); x < Math.min(img.width, tip.x + 30 * scale); x++) {
    const o = (y * img.width + x) * 4;
    if (Math.abs(img.data[o] - MARK[0]) < 40 && Math.abs(img.data[o + 1] - MARK[1]) < 40 && Math.abs(img.data[o + 2] - MARK[2]) < 40) {
      count++;
      nearest = Math.min(nearest, Math.hypot(x + 0.5 - tip.x, y + 0.5 - tip.y));
    }
  }
}
const reach = count ? nearest / scale : Infinity;
console.log('arrow head near tip', head, count ? 'red pixels ✓' : 'no red ✗');
console.log('arrow tail', tail, isMark(tail) ? 'MARK ✓' : 'not mark ✗');
console.log('phrase frame', frame, isMark(frame) ? 'MARK ✓' : 'not mark ✗');
console.log('phrase inside (wash)', inside);
console.log('arrow tip reach', count ? `${reach.toFixed(2)} CSS px from the marked point (${count} red px)` : 'no arrow');
console.log('empty corner', far, isMark(far) ? 'unexpected mark ✗' : 'clean ✓');

/* the site appears to hold a real value the user typed: the phrase text is beside the picture */
const item = await (await fetch(`${BASE}/api/feedback/item?id=${id}`)).json();
console.log('item phrases:', item.spots.map((s) => s.text), '| answer:', item.spots.map((s) => s.answer), '| status:', item.status);

/* progress: 处理中 then 已解决, both visible on the next read */
for (const [status, note] of [['reviewing', '已确认，正在改'], ['fixed', '已修复，2026.1.1']]) {
  const r = await fetch(`${BASE}/api/feedback/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status, note }) });
  if (!r.ok) { console.error('status failed', r.status); process.exit(1); }
}
const after = await (await fetch(`${BASE}/api/feedback/item?id=${id}`)).json();
console.log('progress:', after.status, '| history:', after.entries.map((e) => `${e.status}${e.note ? ':' + e.note : ''}`).join(' > '));

const ok = count > 40 && reach < 3 && isMark(tail) && isMark(frame) && !isMark(far) && after.status === 'fixed';
console.log(ok ? 'CHECK OK' : 'CHECK FAILED');
process.exit(ok ? 0 : 1);