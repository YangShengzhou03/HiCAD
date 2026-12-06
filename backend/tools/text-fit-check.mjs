#!/usr/bin/env node
/* Does a text run stay inside the width the drawing gives it?
 *
 *   node tools/text-fit-check.mjs [--url=http://127.0.0.1:7899]
 *
 * A DWG table cell (or a justified run, or an MTEXT box) carries a width. A substituted face is
 * often wider than the one the sheet was laid out with, and without a clamp the run spills over
 * the cell rule - "字体错位超过表格". The page draws the same string twice, once with `maxW` and
 * once without, and this reads the canvas back: the clamped run's ink must fit the box, the
 * unclamped one must not (otherwise the test is not exercising anything).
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
const OUT = resolve('logs/text-fit-check');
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
  `--user-data-dir=${join(OUT, 'profile')}`, '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', 'about:blank'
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
await send('Page.navigate', { url: `${BASE}/?embed=1&debug=1` });
await sleep(2200);

/* Two runs of the same string: one clamped to a 150-unit cell, one free. The string is ~230 units
 * wide at this size, so the clamp has something to do - the free run overflows by design. */
const setup = await evaluate(`(() => {
  const text = (x, extra) => Object.assign({
    id: 't' + Math.random().toString(36).slice(2), type: 'text', layer: '0', color: '#ffffff',
    p: { x, y: 0 }, text: '连接器 控制柜 J1 主回路 24V', h: 14, fontFamily: '"Microsoft YaHei",sans-serif'
  }, extra);
  window.HiCAD.loadData({
    format: 'HiCAD', version: 1, name: 'fit.hcad',
    layers: [{ name: '0', color: '#ffffff', visible: true }], currentLayer: '0',
    entities: [
      text(-200, { maxW: 150 }),
      text(-200, { p: { x: -200, y: -60 } })
    ]
  }, 'fit.hcad');
  return true;
})()`);
await sleep(1200);

const result = await evaluate(`(() => {
  const c = document.getElementById('canvas');
  const img = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const s = window.HiCADDebug.stats();
  const v = s.view, k = v.scale;
  const rect = c.getBoundingClientRect();
  const sx = c.width / rect.width, sy = c.height / rect.height;
  const toPx = (wx, wy) => ({ x: (rect.width / 2 + (wx - v.x) * k) * sx, y: (rect.height / 2 + (v.y - wy) * k) * sy });
  /* the ink extent of one row band of the drawing, in world units */
  const extent = (wy) => {
    const a = toPx(-320, wy), b = toPx(320, wy);
    const y0 = Math.round(Math.min(a.y, b.y)) - Math.round(8 * k), y1 = Math.round(Math.max(a.y, b.y)) + Math.round(8 * k);
    let x1 = 1e9, x2 = -1e9;
    for (let y = Math.max(0, y0); y < Math.min(c.height, y1); y++) {
      for (let x = Math.max(0, Math.round(Math.min(a.x, b.x))); x < Math.min(c.width, Math.round(Math.max(a.x, b.x))); x++) {
        const o = (y * c.width + x) * 4;
        const l = 0.2126 * img.data[o] + 0.7152 * img.data[o + 1] + 0.0722 * img.data[o + 2];
        if (l > 60) { if (x < x1) x1 = x; if (x > x2) x2 = x; }
      }
    }
    if (x2 < x1) return null;
    /* back to world units */
    return { x1: (x1 / sx - rect.width / 2) / k + v.x, x2: (x2 / sx - rect.width / 2) / k + v.x };
  };
  return { clamped: extent(6), free: extent(-54), view: { scale: k, x: v.x } };
})()`);

const width = (e) => (e ? +(e.x2 - e.x1).toFixed(1) : null);
const clamped = width(result.clamped);
const free = width(result.free);
console.log(JSON.stringify(result, null, 1));
console.log(`clamped run: ${clamped} units (limit 150)`, clamped !== null && clamped <= 152 ? 'FITS ✓' : 'OVERFLOWS ✗');
console.log(`free run:    ${free} units`, free !== null && free > 152 ? 'overflows by design ✓' : 'not wider than the cell (test not exercised) ✗');
const ok = clamped !== null && clamped <= 152 && free !== null && free > 152;
console.log(ok ? 'TEXT-FIT OK' : 'TEXT-FIT FAILED');
ws.close();
proc.kill();
process.exit(ok ? 0 : 1);
