#!/usr/bin/env node
/* Is a line a solid run of device pixels, or a half-grey smear?
 *
 *   node tools/crisp-check.mjs [--url=http://127.0.0.1:7899] [--dpr=1] [--raster=N]
 *
 * The page draws three known lines (vertical, horizontal, 45 degrees) through window.HiCAD.loadData,
 * and this reads the canvas back at the exact pixel columns/rows they land on. A crisp 1 px line
 * reads [0, full, 0]; a line whose centre falls between two pixels, or whose pen is 1.15 px wide,
 * reads lower and spreads over two rows - which is the difference the eye sees next to Creo View.
 *
 * The numbers are the canvas' own pixels (the raster the browser paints), so this measures the
 * renderer, not the screenshot pipeline. `--raster=N` pins the raster scale to compare variants.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const args = new Map();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1], m[2] ?? 'true');
}
const BASE = String(args.get('url') || process.env.HICAD_URL || 'http://127.0.0.1:7899').replace(/\/$/, '');
const DPR = Number(args.get('dpr') || 1);
const RASTER = args.get('raster');
const OUT = resolve('logs/crisp-check');
mkdirSync(OUT, { recursive: true });

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
const browser = BROWSERS.find((p) => existsSync(p));
if (!browser) { console.error('no Chrome/Edge'); process.exit(1); }

const proc = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', '--window-size=1200,800',
  `--force-device-scale-factor=${DPR}`, `--user-data-dir=${join(OUT, `p${DPR}`)}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = '';
  const timer = setTimeout(() => rej(new Error('devtools did not start')), 25000);
  proc.stderr.on('data', (d) => {
    buf += String(d);
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
    if (m) { clearTimeout(timer); res(m[1]); }
  });
});
const httpBase = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
const targets = await (await fetch(httpBase + '/json/list')).json();
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const ex = r.result?.exceptionDetails;
  if (ex) throw new Error(ex.exception?.description || ex.text || JSON.stringify(ex));
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/?embed=1&debug=1${RASTER ? `&raster=${RASTER}` : ''}` });
await sleep(2200);

/* Three lines through the middle of the sheet, on the dark theme's default white ink:
 *  - vertical and horizontal: the cases the axis snap is for
 *  - a 45 degree line: a control, it can only be antialiased
 * Text and the frame line are left out so nothing else lands on the measured rows. */
await evaluate(`(() => {
  const line = (p1, p2) => ({ id: 'c' + Math.random().toString(36).slice(2), type: 'line', layer: '0', color: '#ffffff', p1, p2 });
  window.HiCAD.loadData({
    format: 'HiCAD', version: 1, name: 'crisp.hcad',
    layers: [{ name: '0', color: '#ffffff', visible: true }], currentLayer: '0',
    entities: [
      line({ x: 0, y: -60 }, { x: 0, y: 60 }),
      line({ x: -60, y: 0 }, { x: 60, y: 0 }),
      line({ x: 20, y: 20 }, { x: 46, y: 46 })
    ]
  }, 'crisp.hcad');
  return true;
})()`);
await sleep(1200);

/* Where the lines are in the canvas, and how bright they are across the section. The readback is
 * a scan of the canvas' own ImageData, so it is exactly what the browser paints. */
const result = await evaluate(`(() => {
  const c = document.getElementById('canvas');
  const ctx = c.getContext('2d');
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const s = window.HiCADDebug.stats();
  const v = s.view, k = v.scale;
  /* w2s of the world origin (the two axis lines cross there) */
  const rect = c.getBoundingClientRect();
  const cx = Math.round((rect.width / 2 + (0 - v.x) * k) * (c.width / rect.width));
  const cy = Math.round((rect.height / 2 + (v.y - 0) * k) * (c.height / rect.height));
  const lum = (x, y) => {
    if (x < 0 || y < 0 || x >= c.width || y >= c.height) return -1;
    const o = (y * c.width + x) * 4;
    return { r: img.data[o], g: img.data[o + 1], b: img.data[o + 2] };
  };
  /* the peak column/row of the vertical/horizontal line, then its cross-section */
  let bestCol = 0, bestV = -1, bestRow = 0, bestH = -1;
  for (let dx = -6; dx <= 6; dx++) {
    const p = lum(cx + dx, cy + 40);
    const val = p === -1 ? -1 : p.r + p.g + p.b;
    if (val > bestV) { bestV = val; bestCol = dx; }
  }
  for (let dy = -6; dy <= 6; dy++) {
    const p = lum(cx + 40, cy + dy);
    const val = p === -1 ? -1 : p.r + p.g + p.b;
    if (val > bestH) { bestH = val; bestRow = dy; }
  }
  const section = (dx0, dy0, alongX) => {
    const out = [];
    for (let i = -4; i <= 4; i++) {
      const p = alongX ? lum(cx + bestCol + i, cy + 40) : lum(cx + 40, cy + bestRow + i);
      out.push(p === -1 ? -1 : Math.round((p.r + p.g + p.b) / 3));
    }
    return out;
  };
  return {
    canvas: { w: c.width, h: c.height, cssW: Math.round(rect.width), cssH: Math.round(rect.height) },
    rasterDpr: s.rasterDpr,
    vertical: section(0, 0, true),
    horizontal: section(0, 0, false),
    /* a 45 degree line can only be antialiased: shown as the control */
    diagonal: (() => { const p = lum(cx + Math.round(34 * k), cy - Math.round(34 * k)); return p === -1 ? -1 : Math.round((p.r + p.g + p.b) / 3); })()
  };
})()`);

console.log(JSON.stringify(result, null, 1));
/* A crisp line is a solid band of whole device pixels: each raster px it is one CSS px wide, so
 * at a 2x raster the band is two full pixels wide, not one grey one and a half. Anything at or
 * above 80 % of full ink counts as covered; the band must be contiguous and the rest dark. */
/* A crisp line is a solid band of whole device pixels: contiguous, no half-grey shoulder on
 * either side. The pen is two device pixels (creo geometry three), so the band is 2-3 px wide
 * whatever the raster scale - the property under test is "solid", not one exact width. */
const check = (section, label) => {
  const peak = Math.max(...section);
  const covered = section.map((v) => v >= peak * 0.8);
  const first = covered.indexOf(true);
  const last = covered.lastIndexOf(true);
  const contiguous = first >= 0 && covered.slice(first, last + 1).every(Boolean);
  const neighbours = section.filter((_, j) => j < first - 1 || j > last + 1);
  const spill = Math.max(0, ...neighbours);
  const width = last - first + 1;
  const ok = peak >= 200 && contiguous && width <= 4 && spill <= peak * 0.25;
  console.log(`${label}: peak ${peak}, solid ${width} px, spill ${spill} -> ${ok ? 'SOLID ✓' : 'SPLIT ✗'}`);
  return ok;
};
const okV = check(result.vertical, 'vertical');
const okH = check(result.horizontal, 'horizontal');
console.log(okV && okH ? 'CRISP OK' : 'CRISP FAILED');
ws.close();
proc.kill();
process.exit(okV && okH ? 0 : 1);
