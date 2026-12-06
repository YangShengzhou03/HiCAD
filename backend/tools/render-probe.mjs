#!/usr/bin/env node
/* Render probe: how sharp the drawing is, and how fluid panning and zooming are.
 *
 *   node tools/render-probe.mjs [--url=http://127.0.0.1:7899] [--file=/files/perf-big.dwg]
 *                              [--dpr=2] [--size=1440x900] [--shots]
 *
 * What it answers, in numbers a change can be judged against:
 *   sharpness  canvas.width / clientWidth - how many raster pixels one CSS pixel gets. Below the
 *              screen's own DPR the browser upscales the raster, which is the "看着糊" a user
 *              reports next to Creo View / miniCAD.
 *   pan        the rAF interval while the frame is being dragged (p95 and the share over 20 ms),
 *              and how long after the release the picture stops changing.
 *   zoom       the same for a wheel burst.
 *
 * It drives real input through CDP (a mouse drag, wheel notches), so what is measured is the
 * gesture the user makes, not a synthetic draw call. With --shots it also writes a PNG at the
 * gesture's end for eyeballing.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = new Map();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1], m[2] ?? 'true');
}
const BASE = String(args.get('url') || process.env.HICAD_URL || 'http://127.0.0.1:7899').replace(/\/$/, '');
const FILE = String(args.get('file') || '/files/perf-big.dwg');
const DPR = Number(args.get('dpr') || 1);
const [W, H] = String(args.get('size') || '1440x900').split('x').map(Number);
const SHOTS = args.has('shots');
/* A/B support: `--extra=raster=1` pins the old 1x rasterisation, and `--tag=before|after` names
 * the picture, so the same view can be captured by both builds and compared pixel for pixel. */
const EXTRA = String(args.get('extra') || '');
const TAG = String(args.get('tag') || `dpr${DPR}`);
const CLIP = args.get('clip') ? String(args.get('clip')).split(',').map(Number) : null;
const OUT = resolve('logs/render-probe');
mkdirSync(OUT, { recursive: true });

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
const browser = BROWSERS.find((p) => existsSync(p));
if (!browser) { console.error('no Chrome/Edge'); process.exit(1); }

const profile = join(OUT, `profile-${DPR}`);
const proc = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', `--window-size=${W},${H}`,
  `--force-device-scale-factor=${DPR}`,
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = '';
  const timer = setTimeout(() => rej(new Error('devtools did not start: ' + buf.slice(-300))), 25000);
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
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const ex = r.result?.exceptionDetails;
  if (ex) throw new Error(ex.exception?.description || ex.text || JSON.stringify(ex));
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('  wrote', join(OUT, name));
};

await send('Page.enable');
await send('Runtime.enable');
const pageUrl = `${BASE}/?embed=1&debug=1&file=${encodeURIComponent(FILE)}${EXTRA ? '&' + EXTRA : ''}`;
console.log('open', pageUrl);
await send('Page.navigate', { url: pageUrl });

/* wait for the drawing: entities > 0 and the first frame measured */
let stats = null;
for (let i = 0; i < 120; i++) {
  await sleep(500);
  stats = await evaluate(`window.HiCADDebug ? window.HiCADDebug.stats() : null`).catch(() => null);
  if (stats && stats.entities > 0 && stats.fullFrames > 0) break;
}
if (!stats || !stats.entities) { console.error('drawing did not open'); process.exit(1); }
await sleep(1500);

/* the recorder: every animation frame's interval, in ms */
const startRecorder = () => evaluate(`(() => {
  window.__frames = [];
  let last = 0;
  const tick = (t) => { if (last) window.__frames.push(t - last); last = t; window.__raf = requestAnimationFrame(tick); };
  window.__raf = requestAnimationFrame(tick);
  return true;
})()`);
const stopRecorder = () => evaluate(`(() => { cancelAnimationFrame(window.__raf); const f = window.__frames || []; window.__frames = []; return f; })()`);

/* A stable cost for one settled frame: five draws of the same view, median. One frame is too
 * noisy on a shared/headless GPU to judge a renderer change by. */
const benchFrames = await evaluate(`window.HiCADDebug.bench ? window.HiCADDebug.bench(5) : null`);
const benchMs = Array.isArray(benchFrames) ? [...benchFrames].sort((a, b) => a - b)[Math.floor(benchFrames.length / 2)] : null;
await sleep(300);

const canvasInfo = await evaluate(`(() => {
  const c = document.getElementById('canvas');
  const r = c.getBoundingClientRect();
  return { width: c.width, height: c.height, cssW: r.width, cssH: r.height, dpr: window.devicePixelRatio };
})()`);

const summarize = (frames) => {
  if (!frames.length) return { n: 0 };
  const sorted = [...frames].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    n: frames.length,
    avg: +(frames.reduce((a, b) => a + b, 0) / frames.length).toFixed(1),
    p50: +at(0.5).toFixed(1),
    p95: +at(0.95).toFixed(1),
    over20: +(frames.filter((f) => f > 20).length / frames.length * 100).toFixed(0)
  };
};

const cx = Math.round(W / 2), cy = Math.round(H / 2);
const drag = async (from, to, steps, holdMs = 16) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    const x = from.x + (to.x - from.x) * i / steps;
    const y = from.y + (to.y - from.y) * i / steps;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await sleep(holdMs);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
};

/* hover: a bare cursor move over the sheet. Before the hover fix this re-rendered the whole
 * sheet per mouse event (100 ms on this one); now it costs nothing. */
await startRecorder();
for (let i = 0; i < 40; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx - 200 + i * 10, y: cy + 40 });
  await sleep(16);
}
const hoverFrames = await stopRecorder();
await sleep(400);

/* a redraw that changes only an overlay (a selection highlight): the base picture is reused, so
 * this is the cost of drawing one frame on a sheet that is otherwise static */
const selectionBench = await evaluate(`(() => {
  const d = window.HiCADDebug;
  const e = d.state.doc.entities[Math.min(10, d.state.doc.entities.length - 1)];
  if (!e) return null;
  d.state.selection.add(e.id);
  const out = d.bench(3);
  d.state.selection.clear();
  return out;
})()`);

/* pan: a left-button drag across the sheet (the viewer pans with a drag, see bindCanvas) */await startRecorder();
await drag({ x: cx + 240, y: cy + 120 }, { x: cx - 240, y: cy - 120 }, 40, 16);
const panFrames = await stopRecorder();
await sleep(700);
const settled = await evaluate(`window.HiCADDebug.stats()`);

/* zoom: a burst of wheel notches, the way a user spins the wheel */
await startRecorder();
for (let i = 0; i < 12; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: i < 6 ? -120 : 120 });
  await sleep(40);
}
const zoomFrames = await stopRecorder();
await sleep(900);
const afterZoom = await evaluate(`window.HiCADDebug.stats()`);

if (SHOTS) {
  /* --center=x,y puts that drawing point in the middle of the canvas at --zooms scale, so a
   * specific label can be captured on its own (a text question needs the actual glyphs). */
  if (args.has('center')) {
    const [cx2, cy2] = String(args.get('center')).split(',').map(Number);
    const z = Number(args.get('zooms') || 6);
    await evaluate(`(() => { const d = window.HiCADDebug; d.state.view.x = ${cx2}; d.state.view.y = ${cy2}; d.state.view.scale = ${z}; d.state.fitMode = false; d.draw(); return true; })()`);
    await sleep(600);
  }
  if (!args.has('nofit') && !args.has('center')) await evaluate(`window.HiCAD.fit()`);
  await sleep(1200);
  /* the picture is captured after the refine pass, i.e. what the user reads - `--extra=raster=1`
   * pins the pre-change 1x raster so the two can be put side by side */
  const params = { format: 'png' };
  if (CLIP) params.clip = { x: CLIP[0], y: CLIP[1], width: CLIP[2], height: CLIP[3], scale: 1 };
  const capture = await send('Page.captureScreenshot', params);
  const name = `settled-${TAG}${CLIP ? '-clip' : ''}.png`;
  writeFileSync(join(OUT, name), Buffer.from(capture.result.data, 'base64'));
  console.log('  wrote', join(OUT, name));
}

const out = {
  file: FILE,
  displayDpr: canvasInfo.dpr,
  canvas: `${canvasInfo.width}x${canvasInfo.height}`,
  css: `${Math.round(canvasInfo.cssW)}x${Math.round(canvasInfo.cssH)}`,
  rasterPerCssPx: +(canvasInfo.width / canvasInfo.cssW).toFixed(2),
  entities: stats.entities,
  settledDrawMs: stats.fullDrawMs,
  benchMs,
  quickDrawMs: stats.quickDrawMs,
  rasterDpr: stats.rasterDpr,
  refined: stats.refined,
  textMs: stats.textMs,
  textRuns: stats.textRuns,
  textOutlines: stats.textOutlines,
  textDebug: stats.textDebug,
  glyphDebug: stats.glyphDebug,
  textPen: stats.textPen,
  harden: stats.harden,
  docName: stats.docName,
  buildMs: stats.buildMs,
  strokeMs: stats.strokeMs,
  geomMs: stats.textMs === undefined ? undefined : +(stats.fullDrawMs - stats.textMs).toFixed(1),
  rasterDpr: stats.rasterDpr,
  fastBuildMs: stats.fastBuildMs,
  fastFrames: settled.fastFrames,
  rasterBakes: settled.rasterBakes,
  pan: summarize(panFrames),
  zoom: summarize(zoomFrames),
  hover: summarize(hoverFrames),
  selectionRedrawMs: selectionBench,
  zoomEndScale: +afterZoom.view.scale.toFixed(2)
};
console.log(JSON.stringify(out, null, 1));

ws.close();
proc.kill();
