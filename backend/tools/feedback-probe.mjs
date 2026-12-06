#!/usr/bin/env node
/* Page check of 截图反馈: drive the real dialogs in a headless Chrome and prove the flow works.
 *
 *   node tools/feedback-probe.mjs [http://127.0.0.1:7899]
 *
 * The launcher's own capture is not used here - a headless browser has no app window to copy -
 * and the check hands the page a capture of itself (CDP Page.captureScreenshot, which is the same
 * viewport-only picture the host produces). Everything after that is the page's own code: point at
 * a dimension, write the phrase, submit, then read the report and its progress back in the list.
 *
 * Pictures it writes, to be looked at as well as asserted on:
 *   logs/feedback-probe/1-list.png      the dialog on an empty install
 *   logs/feedback-probe/2-annotate.png  a shot with one phrase and its arrow
 *   logs/feedback-probe/3-submitted.png the report opened again, with the marked picture
 *   logs/feedback-probe/4-progress.png  the same report after 处理中 -> 已解决
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const BASE = (process.argv[2] || process.env.HICAD_URL || 'http://127.0.0.1:7899').replace(/\/$/, '');
const OUT = resolve('logs/feedback-probe');
mkdirSync(OUT, { recursive: true });
const W = 1440, H = 900;
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
const browser = BROWSERS.find((p) => existsSync(p));
if (!browser) { console.error('no Chrome/Edge found'); process.exit(1); }

const proc = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', `--window-size=${W},${H}`,
  '--user-data-dir=' + join(OUT, 'profile'), '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--force-device-scale-factor=2', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = '';
  const timer = setTimeout(() => rej(new Error('devtools did not start: ' + buf.slice(-400))), 25000);
  proc.stderr.on('data', (d) => {
    buf += String(d);
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
    if (m) { clearTimeout(timer); res(m[1]); }
  });
});
const httpBase = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
const targets = await (await fetch(httpBase + '/json/list')).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  const ex = r.result?.exceptionDetails;
  if (ex) throw new Error(ex.exception?.description || ex.text || JSON.stringify(ex));
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('wrote', name);
};
const clickSel = async (sel) => {
  const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!box) throw new Error('no element ' + sel);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(250);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/?embed=1&feedback-probe=1&debug=1` });
await sleep(2600);

/* a drawing to point at: a box, a circle and a dimension-like text, placed by the page's own
 * embed hook (no fixture file needed) */
await evaluate(`(() => {
  const e = (t, o) => Object.assign({ id: 'p' + Math.random().toString(36).slice(2), type: t, layer: '0', color: '#e6edf5' }, o);
  window.HiCAD.loadData({ format: 'HiCAD', version: 1, name: 'probe.hcad', layers: [{ name: '0', color: '#e6edf5', visible: true }], currentLayer: '0', entities: [
    e('rect', { p1: { x: -80, y: -50 }, p2: { x: 80, y: 50 } }),
    e('circle', { c: { x: 0, y: 0 }, r: 30 }),
    e('line', { p1: { x: -80, y: -50 }, p2: { x: 80, y: 50 } }),
    e('text', { p: { x: 34, y: 6 }, text: 'R30', h: 8 }),
    e('text', { p: { x: -78, y: 56 }, text: 'PROBE SHEET 探针图纸', h: 7 })
  ] }, 'probe.hcad');
  return true;
})()`);
await sleep(800);

const ready = await evaluate(`!!window.HiCADFeedback`);
if (!ready) { console.error('FAIL: the probe API is not exposed (is ?feedback-probe=1 honoured?)'); process.exit(1); }

/* 0) the drawing opened 适合: the sheet fills the window with an even hairline margin, i.e. it is
 * centred, and the view stays in fit mode (a window resize re-fits). Read off the canvas itself -
 * the ink's bounding box inside the raster, not the numbers the fit computed. */
const fit = await evaluate(`(() => {
  const c = document.getElementById('canvas');
  const img = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let x1 = 1e9, y1 = 1e9, x2 = -1, y2 = -1;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const o = (y * c.width + x) * 4;
      /* the paper is #0b0f14-ish; the sheet's ink is bright */
      if (img[o] + img[o + 1] + img[o + 2] > 260) {
        if (x < x1) x1 = x; if (x > x2) x2 = x;
        if (y < y1) y1 = y; if (y > y2) y2 = y;
      }
    }
  }
  return { cw: c.width, ch: c.height, box: x2 < 0 ? null : { x1, y1, x2, y2 }, fitMode: window.HiCADDebug.stats().fitMode };
})()`);
if (!fit.box) { console.error('FAIL: nothing drawn on the canvas'); process.exit(1); }
const left = fit.box.x1, right = fit.cw - 1 - fit.box.x2;
const top = fit.box.y1, bottom = fit.ch - 1 - fit.box.y2;
console.log('opened:', {
  canvas: `${fit.cw}x${fit.ch}`,
  ink: `${fit.box.x2 - fit.box.x1}x${fit.box.y2 - fit.box.y1}`,
  margins: { left, right, top, bottom }, fitMode: fit.fitMode
});
const centred = Math.abs(left - right) <= 6 && Math.abs(top - bottom) <= 6;
const filled = Math.min(left, right, top, bottom) <= 12;
console.log(centred ? 'centred ✓' : 'NOT centred ✗', filled ? 'fills the window ✓' : 'margins too wide ✗', fit.fitMode ? 'fit mode ✓' : 'fit mode off ✗');
if (!centred || !filled || !fit.fitMode) { console.error('FAIL: the sheet does not open 适合/centred'); }

/* 1) the dialog on an empty install */
await evaluate(`window.HiCADFeedback.open()`);
await sleep(700);
await shot('1-list.png');
const empty = await evaluate(`({ empty: !document.getElementById('fbEmpty').hidden, rows: document.querySelectorAll('#fbList .fb-row').length, host: document.getElementById('fbHost').textContent })`);
console.log('list at start:', empty);

/* 2) a capture of the page itself, then a phrase with an arrow at the circle's dimension */
/* through CDP, so it is literally the viewport: the same picture the host's CopyFromScreen of the
 * window's client area produces (page only, no window frame). The list is hidden first, because
 * that is what startShot does before asking the host - the dialog must not be in its own shot. */
await evaluate(`(document.getElementById('feedbackModal').hidden = true)`);
await sleep(300);
const cap = await send('Page.captureScreenshot', { format: 'png' });
const b64 = cap.result.data;
await evaluate(`window.__probeShot = 'data:image/png;base64,${b64}'`);
const size = await evaluate(`window.HiCADFeedback.useCapture(window.__probeShot)`);
console.log('annotator opened on', size);

/* where the drawing's text is on the page: the app's own view mapping (w2s), read back through
 * the debug stats, so the probe clicks the R30 text rather than guessing a fraction of the picture */
const geo = await evaluate(`(() => {
  const s = window.HiCADDebug.stats();
  const v = s.view;
  const c = document.getElementById('canvas').getBoundingClientRect();
  const w2s = (p) => ({ x: c.width / 2 + (p.x - v.x) * v.scale, y: c.height / 2 + (v.y - p.y) * v.scale });
  return { view: v, canvas: { w: c.width, h: c.height, left: c.left, top: c.top }, map: [w2s({ x: 34, y: 6 }), w2s({ x: 0, y: 0 })] };
})()`);
console.log('view map:', JSON.stringify(geo));
/* The page's CSS px of the text's anchor: the app centres the drawing in the canvas, so the
 * drawing point maps inside the canvas, which starts at the canvas element's own left/top. */
const textAt = {
  x: (geo.canvas.left || 0) + geo.map[0].x,
  y: (geo.canvas.top || 0) + geo.map[0].y
};
console.log('text on the page at', textAt);

await shot('2-annotate-before.png');

/* click the picture at the text's position: a point with a printed dimension next to it. The
 * dialog's picture is the page itself, so page CSS px are picture CSS px. */
const boxAt = await evaluate(`(() => { const img = document.querySelector('#fbShotWrap img'); if (!img) return null; const b = img.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
if (!boxAt) { console.error('FAIL: no picture in the annotator'); process.exit(1); }
const clickAt = async (x, y) => {
  await evaluate(`(() => { const img = document.querySelector('#fbShotWrap img'); const b = img.getBoundingClientRect(); const ev = new MouseEvent('click', { bubbles: true, clientX: b.left + (${x}) * (b.width / ${geo.canvas.w}), clientY: b.top + (${y}) * (b.height / ${geo.canvas.h}) }); document.getElementById('fbShotWrap').dispatchEvent(ev); return true; })()`);
  await sleep(300);
};
await clickAt(textAt.x, textAt.y + 4);
const placed = await evaluate(`window.HiCADFeedback.state()`);
console.log('placed:', JSON.stringify(placed.spots));
if (!placed.spots.length) { console.error('FAIL: the click did not place a phrase'); process.exit(1); }
await evaluate(`window.HiCADFeedback.write(0, '这个圆的尺寸标得不对')`);
/* the arrow ends on the circle's edge: a point on the drawing, not on the text */
await evaluate(`window.HiCADFeedback.arrow(0)`);
await clickAt(geo.canvas.left + geo.map[1].x + 30, geo.canvas.top + geo.map[1].y);
const withArrow = await evaluate(`window.HiCADFeedback.state()`);
console.log('arrow:', JSON.stringify(withArrow.spots[0] && withArrow.spots[0].arrow), '| answer:', withArrow.spots[0] && withArrow.spots[0].answer);
await shot('2-annotate.png');

/* 3) submit and read the stored report back */
const before = await evaluate(`(async () => (await (await fetch('/api/feedback/list')).json()).items.length)()`);
await evaluate(`window.HiCADFeedback.submit()`);
await sleep(2000);
const after = await evaluate(`(async () => (await (await fetch('/api/feedback/list')).json()).items.length)()`);
if (!(after > before)) { console.error('FAIL: the report was not stored'); process.exit(1); }
const id = await evaluate(`(async () => (await (await fetch('/api/feedback/list')).json()).items[0].id)()`);
console.log('stored report', id, `(${before} -> ${after})`);
/* the page opens it after submitting; assert the picture resolved and the phrase is there */
const detail = await evaluate(`(() => ({
  title: document.querySelector('#fbDetail .fd-title')?.textContent || '',
  status: document.querySelector('#fbDetail .fb-tag')?.textContent || '',
  phrases: [...document.querySelectorAll('#fbDetail .fd-phrases li')].map((li) => li.textContent),
  picture: (() => { const i = document.querySelector('#fbDetail .fd-shot img'); return i ? { ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth, h: i.naturalHeight } : null; })()
}))()`);
console.log('detail:', JSON.stringify(detail));
await shot('3-submitted.png');

/* 4) progress: the support side moves the report, the list shows it after a refresh */
for (const [status, note] of [['reviewing', '已确认，正在改'], ['fixed', '已修复，下个版本']]) {
  await evaluate(`(async () => { await fetch('/api/feedback/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ${JSON.stringify(id)}, status: ${JSON.stringify(status)}, note: ${JSON.stringify(note)} }) }); })()`);
}
await evaluate(`document.getElementById('fbRefresh').click()`);
await sleep(900);
const progressed = await evaluate(`(() => ({
  tag: document.querySelector('#fbList .fb-row .fb-tag')?.textContent || '',
  detail: document.querySelector('#fbDetail .fb-tag')?.textContent || '',
  timeline: [...document.querySelectorAll('#fbDetail .fd-timeline li')].map((li) => li.textContent)
}))()`);
console.log('progress:', JSON.stringify(progressed));
await shot('4-progress.png');

const okPicture = detail.picture && detail.picture.ok && detail.picture.w > 0;
const okPhrase = detail.phrases.some((t) => t.includes('这个圆'));
const okProgress = progressed.tag.includes('已解决') && progressed.timeline.some((t) => t.includes('已修复'));
console.log(okPicture ? 'picture ✓' : 'picture ✗', okPhrase ? 'phrase ✓' : 'phrase ✗', okProgress ? 'progress ✓' : 'progress ✗');
console.log(okPicture && okPhrase && okProgress ? 'PROBE OK' : 'PROBE FAILED');

ws.close();
proc.kill();
process.exit(okPicture && okPhrase && okProgress ? 0 : 1);