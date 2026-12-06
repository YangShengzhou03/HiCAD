#!/usr/bin/env node
/* Drag a drawing from "Explorer" onto the window and check it opens.
 *
 *   node tools/drop-check.mjs [--url=http://127.0.0.1:7899] [--file=E:\path\to\a.dwg]
 *
 * A real Explorer drag is a CDP drag event carrying a file path, which is what the page's drop
 * handler receives. The check asserts: the overlay appears while the file is over the window, the
 * drawing is converted and shown after the drop, and the title/status bar carry its name. It also
 * writes the overlay screenshot (logs/drop-check/over.png) so the hint can be looked at.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const args = new Map();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1], m[2] ?? 'true');
}
const BASE = String(args.get('url') || 'http://127.0.0.1:7899').replace(/\/$/, '');
const FILE = resolve(String(args.get('file') || 'backend/public/files/perf-reach.dwg'));
const OUT = resolve('logs/drop-check');
mkdirSync(OUT, { recursive: true });
if (!existsSync(FILE)) { console.error('no such file:', FILE); process.exit(1); }

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
const browser = BROWSERS.find((p) => existsSync(p));
if (!browser) { console.error('no Chrome/Edge'); process.exit(1); }

const proc = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', '--window-size=1280,820',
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
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('  wrote', join(OUT, name));
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/?embed=1&debug=1` });
await sleep(2200);

const W = 1280, H = 820;
const dragData = { items: [], files: [FILE], dragOperationsMask: 1 };
const at = (x, y) => ({ x, y, modifiers: 0 });

/* over the window: the page's dragenter handler must show the hint */
await send('Input.dispatchDragEvent', { type: 'dragEnter', ...at(640, 400), data: dragData });
await sleep(120);
await send('Input.dispatchDragEvent', { type: 'dragOver', ...at(640, 400), data: dragData });
await sleep(400);
const hint = await evaluate(`({
  visible: !document.getElementById('dropHint').hidden,
  dropping: document.body.classList.contains('dropping')
})`);
console.log('overlay:', hint);
await shot('over.png');

/* drop it */
await send('Input.dispatchDragEvent', { type: 'drop', ...at(640, 400), data: dragData });
await sleep(500);
const afterHint = await evaluate(`!document.getElementById('dropHint').hidden`);
console.log('overlay after drop:', afterHint);

/* the conversion runs on the host: wait for the drawing */
let stats = null;
for (let i = 0; i < 90; i++) {
  await sleep(500);
  stats = await evaluate(`window.HiCADDebug ? window.HiCADDebug.stats() : null`).catch(() => null);
  if (stats && stats.entities > 0) break;
}
const name = await evaluate(`document.getElementById('docNameFoot').textContent`);
console.log('after drop:', { entities: stats && stats.entities, pages: stats && stats.pages, foot: name });
await sleep(800);
await shot('opened.png');

const expected = basename(FILE);
const ok = hint.visible && hint.dropping && !afterHint && stats && stats.entities > 0 && String(name).includes(expected);
console.log(ok ? 'DROP OK' : 'DROP FAILED');
ws.close();
proc.kill();
process.exit(ok ? 0 : 1);
