#!/usr/bin/env node
/* HiCAD launcher: local host + chromeless app window (single instance, ephemeral port). */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, appendFileSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHiCadServer } from './server.js';
import { ROOT } from './paths.js';
import { TRAY_SCRIPT, WIN_SCRIPT, AGENT_SCRIPT } from './tray.js';

const LOG_DIR = join(ROOT, 'logs');
const APP_DIR = parseArg('--app-dir', 'dist');
const SMOKE = process.argv.includes('--smoke-test');
/* Browser profiles belong to the machine, not to the checkout: keeping them under the project
 * folder littered it with hundreds of megabytes of Chrome cache after every launch. They live
 * in the user's local app data now (and are still safe to delete by hand). */
const DATA_DIR = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'HiCAD');
const PROFILE = join(DATA_DIR, 'browser-profile');
/* Fixture-free default: the app window always opens on the same origin. */
const STABLE_PORT = Number(parseArg('--port', '7891')) || 7891;
const CHROME_PROFILE = join(DATA_DIR, 'chrome-profile');
const LOCK_FILE = join(LOG_DIR, 'hicad.lock');
/* `--framed` keeps the Windows caption; the default is the frameless full-work-area window. */
const FRAMED = process.argv.includes('--framed');
/* A reload sends the close beacon before the new page has had time to ping, and a page that
 * is busy converting a big drawing may take a while to come back: only a window that is still
 * gone after this long is treated as closed. */
const CLOSE_GRACE = 20000;
/* Last resort for a window that died without a beacon (renderer crash, killed process): a
 * stalled page is not a closed one, so leave it ten minutes before tearing the host down. */
const STALL_LIMIT = 600000;
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

interface LockInfo { pid: number; url: string; build?: string }

/* Stamp of the host's own code, by content. Only the host has to be restarted to take a
 * server-side change: a web-only rebuild is picked up by the already-open window, which
 * reloads itself when /api/ping reports a newer build. Comparing mtimes started a second
 * host (and a second window) after every build, because tsc rewrites every output file;
 * comparing content keeps one window for web rebuilds and still restarts the host when the
 * server code really changed. */
function serverStamp(): string {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: { name: string; isDirectory: () => boolean }[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(join(ROOT, APP_DIR, 'server'));
  if (!files.length) return '';
  files.sort();
  const hash = createHash('sha1');
  for (const file of files) {
    try { hash.update(file); hash.update(readFileSync(file)); } catch { /* skip unreadable */ }
  }
  return hash.digest('hex').slice(0, 16);
}

function parseArg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/* Ask the running window to load a file. Returns the token it registered, or '' when the
 * instance did not answer. */
async function askOpen(baseUrl: string, filePath: string): Promise<string> {
  try {
    const res = await fetch(new URL('api/open', baseUrl).href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath }),
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) { log(`open request failed: ${res.status}`); return ''; }
    const payload = await res.json() as { url?: string };
    const token = String(payload.url || '').split('/')[3] || '';
    log(`open ${filePath} -> ${payload.url}`);
    return token;
  } catch (err) {
    log(`open request error: ${err instanceof Error ? err.message : String(err)}`);
    return '';
  }
}
function log(line: string): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(join(LOG_DIR, 'launcher.log'), `${new Date().toISOString()} ${line}\n`);
  } catch { /* ignore */ }
}
function readLock(): LockInfo | null {
  try {
    const info = JSON.parse(readFileSync(LOCK_FILE, 'utf8')) as LockInfo;
    return Number.isInteger(info.pid) && typeof info.url === 'string' ? info : null;
  } catch {
    return null;
  }
}
function writeLock(url: string): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, url, build: serverStamp() }), 'utf8');
  } catch { /* ignore */ }
}
function clearLock(): void {
  try { unlinkSync(LOCK_FILE); } catch { /* ignore */ }
}
async function existingAlive(info: LockInfo): Promise<boolean> {
  try { process.kill(info.pid, 0); } catch { return false; }
  try {
    const res = await fetch(new URL('api/health', info.url).href, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}
/* The taskbar's strip, as "left,top,right,bottom". A kiosk window covers the whole screen and
 * refuses to be resized back to the work area, so the page is told how much to leave free and
 * draws its own bars above the taskbar instead of underneath it.
 * That value is only the first guess: the page reads the live strip back /api/window?action=
 * taskbar (server.ts) and moves its bars when the taskbar is auto-hidden, moved or restarted. */
async function displayInsets(): Promise<string> {
  if (process.platform !== 'win32') return '';
  /* the agent compiles its Win32 shim at launch: a click can arrive before it is ready */
  for (let attempt = 0; attempt < 8; attempt++) {
    const answer = (await agentAsk('workarea')).trim();
    const m = /^(\d+),(\d+),(\d+),(\d+)$/.exec(answer);
    if (m) {
      const [l, t, r, b] = m.slice(1).map(Number);
      return (l || t || r || b) ? `${l},${t},${r},${b}` : '';
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  /* No answer means the page would run without the reservation and end up under the taskbar -
   * the one thing the padding exists to prevent. Fall back to the taskbar height Windows uses
   * at the usual display scale instead of reserving nothing. */
  log('workarea: no answer from the window agent, assuming a 40 px taskbar');
  return '0,0,0,40';
}
/* The taskbar strip as the OS reports it now: "covers,left,top,right,bottom", where `covers`
 * says whether the app window currently runs past the work area. The taskbar is auto-hidden,
 * moved to another edge or restarted while the app runs, and the window itself can be snapped
 * away from fullscreen, so the reservation is re-measured instead of baked into the URL. */
async function taskbarStrip(): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = (await agentAsk('taskbarstrip')).trim();
    if (/^[01],\d+,\d+,\d+,\d+$/.test(answer)) return answer;
    await new Promise((r) => setTimeout(r, 150));
  }
  log('taskbar: no answer from the window agent');
  return '';
}
function withInset(url: string, inset: string): string {
  /* standalone=1: this is the app window (it carries the caption buttons, may quit, and keeps
   * its bars out of the taskbar strip). Framed windows are ordinary work-area windows and must
   * not reserve anything. */
  const tagged = url + (url.includes('?') ? '&' : '?') + 'standalone=1';
  if (!inset) return tagged;
  return tagged + `&inset=${inset}`;
}

async function openWindow(url: string): Promise<void> {
  const browser = BROWSERS.find((p) => existsSync(p));
  if (!browser) throw new Error('未找到 Chrome/Edge 浏览器');
  const isChrome = /chrome\.exe$/i.test(browser);
  /* Frameless (the default): kiosk mode is the only window Chrome/Edge can open without the
   * Windows caption - an app window keeps a title bar that cannot be removed with the Win32
   * style bits (Chrome on Windows 11 draws it itself), which left a strip above the drawing
   * that is pure chrome. Kiosk fills the screen, so the page owns every pixel; the toolbar's
   * 退出 button tells the host to quit and the host closes the window (see closeWindow).
   * `--framed` brings back the normal app window with --start-maximized. */
  /* No --window-size either way: Chrome applies it after creating the window, which undoes
   * --start-maximized and shows the resize the user sees (maximized -> 1500x940 -> maximized). */
  /* A kiosk window is sized to the whole screen, so it covers the taskbar; the launcher could only
   * reserve the taskbar strip *inside* the page, which leaves a blank band instead of showing the
   * taskbar. The app window below is a normal window maximised into the work area: Windows itself
   * keeps it clear of the taskbar, it appears in the taskbar and in Alt+Tab, and minimising it needs
   * no tray icon. The page draws its own toolbar either way, so what is on screen is the same. */
  const target = FRAMED ? url : withInset(url, await displayInsets());
  const chromeArgs = [`--app=${target}`, `--user-data-dir=${isChrome ? CHROME_PROFILE : PROFILE}`, '--start-maximized'];
  const args = chromeArgs.slice();
  args.push(
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--disable-background-mode',
    '--disable-extensions',
    '--disable-background-networking'
  );
  /* A hidden (SW_HIDE) window counts as occluded: Chrome freezes its renderer, the page's
   * heartbeat stops, and the host used to read that ten minutes later as "the window is gone"
   * and shut the server down - restoring from the tray then showed a dead page. Occlusion
   * detection and renderer/timer backgrounding are off so the drawing survives in the tray.
   * One --disable-features list: Chrome keeps only the last switch it sees. */
  const features = ['CalculateNativeWinOcclusion'];
  if (!isChrome) features.push('msEdgeSidebarV2');
  args.push(
    `--disable-features=${features.join(',')}`,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling'
  );
  const child = spawn(browser, args, { stdio: 'ignore' });
  child.unref();
  /* Safety net for a build or policy that ignores --start-maximized: only expand the
   * window when the placement says it is not maximized, so the normal case is silent. */
  for (const delay of [1200, 2600]) setTimeout(ensureMaximized, delay);
}

/* Bring an already running window to the front (a double-click on a second file must not
 * leave the new content hidden behind another window - or inside the tray, where a minimised
 * window waits). Returns false when no HiCAD window exists at all. */
async function focusWindow(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const state = await windowShownState();
  if (!state || state === 'no-window') return false;
  windowCommand('show');
  return true;
}

/* Maximize the HiCAD window only if it is still in a normal/restored state. */
function ensureMaximized(): void {
  if (process.platform !== 'win32') return;
  const script = [
    "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class HW{[StructLayout(LayoutKind.Sequential)]public struct P{public int X;public int Y;}[StructLayout(LayoutKind.Sequential)]public struct R{public int L;public int T;public int Rt;public int B;}[StructLayout(LayoutKind.Sequential)]public struct W{public int length;public int flags;public int showCmd;public P a;public P b;public R rc;}[DllImport(\"user32.dll\")]public static extern bool ShowWindow(IntPtr h,int n);[DllImport(\"user32.dll\")]public static extern bool GetWindowPlacement(IntPtr h,ref W p);}';",
    "Get-Process chrome,msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*HiCAD*' } | ForEach-Object { $w = New-Object HW+W; $w.length = [System.Runtime.InteropServices.Marshal]::SizeOf($w); $null = [HW]::GetWindowPlacement($_.MainWindowHandle, [ref]$w); if ($w.showCmd -ne 3) { $null = [HW]::ShowWindow($_.MainWindowHandle, 3) } }"
  ].join(' ');
  try {
    const p = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], { stdio: 'ignore', windowsHide: true });
    p.unref();
  } catch { /* ignore */ }
}

/* ---------------- window actions and the tray icon ----------------
 * The caption buttons of the frameless window are performed by the OS: the page asks the host
 * (/api/window), the host performs one Win32 action. Minimise hides the window (SW_HIDE) into
 * the notification area, because a hidden frameless window has no other way back: the tray
 * icon's double click and its 打开 item restore it. ✕ really quits.
 *
 * Two processes serve the window for the life of the host, both started at launch:
 *  - `agent` compiles the Win32 shim once and then answers one command per stdin line, so a
 *    caption button acts in ~1 ms instead of the 0.3-0.8 s a fresh PowerShell needs;
 *  - `tray` owns the notification icon, already visible by the time the window is hidden.
 * The scripts live in a file under %TEMP% and run with -File, not -Command: the C# P/Invoke
 * source loses its quotes on the way through -Command, and the type then fails to compile. */
function scriptFile(name: string, body: string): string {
  const dir = join(tmpdir(), 'hicad-window');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, '\uFEFF' + body, 'utf8');
  return file;
}

/* The persistent window agent. Commands are lines; the answer to each is a line, so callers
 * that need one (the status query) get a promise and everyone else fires and forgets. */
let agent: ChildProcess | null = null;
let agentReady = false;
const agentWaiters: Array<(line: string) => void> = [];
/* serialises agentAsk: see the comment there */
let agentQueue: Promise<string> = Promise.resolve('');
function startAgent(): void {
  if (agent || process.platform !== 'win32') return;
  try {
    const file = scriptFile('agent.ps1', AGENT_SCRIPT);
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    agent = child;
    child.unref();
    /* A compile error in the Win32 shim used to kill the helper silently, which then showed up
     * only as "the caption buttons are slow again". Say it in the launcher log. */
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      const text = String(chunk).trim();
      if (text) log(`agent stderr: ${text.slice(0, 300)}`);
    });
    child.stdout?.setEncoding('utf8');
    let buffer = '';
    child.stdout?.on('data', (chunk: string) => {
      buffer += chunk;
      /* One line per answer. The index is re-read every round: 'ready' and blank lines are
       * consumed without an answer, and a stale index would spin here forever on the rest. */
      for (;;) {
        const nl = buffer.indexOf('\n');
        if (nl < 0) break;
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line === 'ready') { agentReady = true; continue; }
        if (!line) continue;
        agentWaiters.shift()?.(line);
      }
    });
    child.on('exit', () => {
      if (agent === child) { agent = null; agentReady = false; }
      while (agentWaiters.length) agentWaiters.shift()?.('agent-gone');
    });
    child.stdin?.on('error', () => { /* the process died; the exit handler covers it */ });
    log('window agent starting');
  } catch (err) {
    log(`window agent failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
function stopAgent(): void {
  const child = agent;
  agent = null;
  agentReady = false;
  if (!child) return;
  try { child.stdin?.end(); } catch { /* ignore */ }
  try { child.kill(); } catch { /* already gone */ }
}

/** Send one action to the agent. Resolves with its answer, or '' when the agent is unusable.
 *  The screenshot action carries its output path, so it is the one that is not a bare verb. */
function agentAsk(action: 'minimize' | 'show' | 'close' | 'status' | 'workarea' | 'taskbarstrip' | `shot ${string}`): Promise<string> {
  const child = agent;
  if (!child || !agentReady || !child.stdin?.writable) return Promise.resolve('');
  /* One command at a time. The answers are plain lines with no id, so a command written while
   * another was still running would take the earlier command's answer - and the late command's
   * own answer would end up in front of the next waiter. The launcher's tray timer, the page's
   * taskbar poll and a caption button all arrive on their own schedule; a queue keeps them
   * paired. A busy agent answers in about a millisecond, so the queue is never long (the
   * screenshot is the one slow one: it waits a frame and copies the screen, under 100 ms). */
  const run = (): Promise<string> => new Promise((resolve) => {
    let settled = false;
    const done = (line: string): void => {
      if (settled) return;
      settled = true;
      resolve(line);
    };
    agentWaiters.push(done);
    try { child.stdin?.write(`${action}\n`); } catch { done(''); }
    /* an answer that never comes must not leak the waiter into the next command */
    setTimeout(() => {
      const i = agentWaiters.indexOf(done);
      if (i >= 0) agentWaiters.splice(i, 1);
      done('');
    }, 4000).unref?.();
  });
  const next = agentQueue.then(run);
  agentQueue = next.catch(() => '');
  return next;
}

/* One-off fallback for a click that arrives before the agent finished compiling (or when
 * PowerShell is unavailable): slow, but the button still works. */
function windowActionNow(action: 'minimize' | 'show' | 'close' | 'status'): string {
  if (process.platform !== 'win32') return '';
  try {
    const file = scriptFile('win.ps1', WIN_SCRIPT);
    const p = spawnSync('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file, '-Action', action],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 8000, encoding: 'utf8' });
    return String(p.stdout || '').trim();
  } catch {
    return '';
  }
}

/* The notification icon. Started with the app so it is already there when the window first
 * hides; it exits by itself when the host is gone, and the host kills it on quit. */
let tray: ChildProcess | null = null;
function startTray(baseUrl: string): void {
  if (tray || process.platform !== 'win32') return;
  const icon = join(ROOT, 'resources', 'HiCAD.ico');
  if (!existsSync(icon)) return;
  try {
    const file = scriptFile('tray.ps1', TRAY_SCRIPT);
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', file, '-Icon', icon, '-BaseUrl', baseUrl, '-ParentPid', String(process.pid), '-Quiet'],
    { stdio: 'ignore', windowsHide: true });
    child.on('exit', () => { if (tray === child) tray = null; });
    child.unref();
    tray = child;
    log('tray icon started');
  } catch (err) {
    log(`tray failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
function stopTray(): void {
  if (!tray) return;
  const child = tray;
  tray = null;
  try { child.kill(); } catch { /* already gone */ }
}

/* Caption buttons of the frameless window (the page draws them, the OS has to perform them).
 * Maximise has no OS side: a kiosk window ignores SetWindowPos (Chrome re-applies its own
 * fullscreen geometry), so the page's □ hides the app's own bars and lets the drawing take the
 * window - see winMax in app.ts. Minimise is the one that needs the OS: the window hides into
 * the notification area, and the tray icon brings it back. */
let hostUrl = '';
/* Last minimise/show we performed: lets the stop logic treat a hidden window as alive without
 * asking the OS on every tick. */
let windowHidden = false;
/* The request reaches this function twice (the server hook and its 500 ms poll); hiding a
 * window twice is harmless but the log then shows two actions for one click. */
let lastAction = '';
let lastActionAt = 0;
function windowCommand(action: string): void {
  if (process.platform !== 'win32') return;
  const now = Date.now();
  if (action === lastAction && now - lastActionAt < 300) return;
  lastAction = action;
  lastActionAt = now;
  const started = now;
  if (action === 'minimize') {
    /* the icon must exist by the time the window is gone: a hidden frameless window with no
     * tray icon would be unreachable */
    startTray(hostUrl);
    windowHidden = true;
    /* tell the tray to say where the window went (one balloon, first minimise) */
    try {
      const dir = join(tmpdir(), 'hicad-window');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'balloon.flag'), String(Date.now()), 'utf8');
    } catch { /* the balloon is a courtesy, not a requirement */ }
    void agentAsk('minimize').then((answer) => {
      if (!answer) { windowActionNow('minimize'); return; }
      log(`window minimize -> ${answer} (${Date.now() - started} ms)`);
    });
    return;
  }
  if (action === 'show') {
    windowHidden = false;
    void agentAsk('show');
    return;
  }
  if (action === 'close') {
    windowHidden = false;
    void agentAsk('close');
  }
}
/** Ask the OS whether the app window is there; falls back to the one-off script. */
async function windowShownState(): Promise<'visible' | 'hidden' | 'no-window' | ''> {
  const answer = await agentAsk('status');
  const state = answer || windowActionNow('status');
  if (state === 'visible' || state === 'hidden' || state === 'no-window') return state;
  return '';
}

/* 截图反馈: the app window's client area as PNG bytes. The page asks for this when the user takes
 * a full-screen shot for a report - a page cannot read its own window without a screen-capture
 * permission prompt, and the helper that already knows which window is HiCAD's can copy it.
 * null means "no window to read" (a plain browser tab, a non-Windows host, or a helper that has
 * not compiled yet); the page then falls back to getDisplayMedia. */
async function screenShot(): Promise<Buffer | null> {
  if (process.platform !== 'win32') return null;
  const dir = join(tmpdir(), 'hicad-window');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `shot-${process.pid}-${Date.now()}.png`);
  const answer = await agentAsk(`shot ${file}`);
  if (answer !== 'ok') {
    log(`screenshot: ${answer || 'no answer'}`);
    return null;
  }
  try {
    const png = readFileSync(file);
    unlinkSync(file);
    return png;
  } catch (err) {
    log(`screenshot read failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function main(): Promise<void> {
  /* Path of a drawing handed over by Explorer ("open with" / double-click). */
  const openArg = parseArg('--open', '');
  const openPath = openArg && existsSync(openArg) ? resolve(openArg) : '';

  const existing = readLock();
  const stamp = serverStamp();
  if (existing && existing.build === stamp && await existingAlive(existing)) {
    log(`reuse running instance ${existing.url}`);
    if (openPath) {
      /* Send the file to the window that is already open instead of starting another. */
      const sent = await askOpen(existing.url, openPath);
      if (sent) { await focusWindow(); return; }
      await openWindow(`${existing.url}?file=${encodeURIComponent(`/api/local/${sent}`)}`);
      return;
    }
    /* A second launch without a file brings the running window back - also when it is waiting
     * in the tray - instead of opening a duplicate window for the same URL. */
    if (await focusWindow()) return;
    await openWindow(existing.url);
    return;
  }
  if (existing) {
    /* Only the host's own code changed: the old instance keeps its window until the user
     * closes it, the new host and window take over. */
    log(`new host: server build ${existing.build || '?'} -> ${stamp || '?'} (${existing.url})`);
    clearLock();
  }

  /* A stable port keeps the page origin stable, and the browser keys localStorage and
   * IndexedDB (the remembered output folder, per-drawing font choice, window state) by origin:
   * on an ephemeral port every launch looked like a brand-new site and forgot everything.
   * When the port is taken (a dev server, another copy) fall back to an ephemeral one. */
  /* Both window helpers start here, not on the first click: the agent needs ~0.3 s to compile
   * the Win32 shim, so paying that while Chrome opens the window keeps the first minimise as
   * fast as the hundredth. The tray icon is already visible by the time the window hides. */
  startAgent();

  let stopHost: (reason: string) => void = () => { /* replaced once the host exists */ };
  const stop = (reason: string): void => stopHost(reason);
  let host: Awaited<ReturnType<typeof createHiCadServer>>;
  try {
    host = await createHiCadServer({
      dir: APP_DIR,
      port: STABLE_PORT,
      hooks: {
        /* The page's caption buttons and 退出 reach the OS as the request arrives instead of
         * on the next poll - that poll was the 1-2 s a minimise or a close used to take. */
        onWindowCommand: (action) => windowCommand(action),
        taskbarStrip: () => taskbarStrip(),
        captureScreen: () => screenShot(),
        onQuit: () => stop('client quit'),
        onClose: () => { /* decided by the timer: a reload cancels a beacon */ }
      }
    });
  } catch (err) {
    /* The host refused to start (a stale lock, an occupied port, a missing page): falling
     * through to a bare host without the window hooks used to be invisible, and then the
     * caption buttons, the taskbar strip and quit all stopped working with nothing in the log. */
    log(`server start with hooks failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    host = await createHiCadServer({ dir: APP_DIR });
  }
  log(`server ${host.url} dir=${host.appDir}`);
  console.log(`HiCAD 服务已启动: ${host.url}`);

  if (SMOKE) {
    const res = await fetch(`${host.url}api/health`);
    console.log('SMOKE_OK', host.url);
    console.log(await res.text());
    await host.close();
    return;
  }
  /* The host's own diagnostics (data dropped by skipped fields, a taskbar answer, ...) go to
   * stdout, which is invisible when Explorer started this process without a console. */
  ([] as Array<"log" | "warn" | "error">).forEach((level) => {
    const write = console[level].bind(console);
    console[level] = (...args: unknown[]): void => {
      write(...args);
      log(`${level}: ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ').slice(0, 800)}`);
    };
  });

  writeLock(host.url);
  hostUrl = host.url;
  startTray(host.url);
  /* the taskbar's strip is measured through the agent: say at launch whether it answered, so a
   * missing reservation is one log line instead of a guess */
  setTimeout(() => { void taskbarStrip().then((strip) => log(`taskbar strip: ${strip || 'unavailable'}`)); }, 8000).unref?.();
  process.on('exit', () => { clearLock(); stopTray(); stopAgent(); });
  if (openPath) {
    const { url } = host.openFile(openPath);
    await openWindow(`${host.url}?file=${encodeURIComponent(url)}`);
  } else {
    await openWindow(host.url);
  }

  stopHost = (reason: string): void => {
    clearInterval(timer);
    clearLock();
    log(reason);
    /* the page asked to quit (its 退出 button) or the window already went away: a frameless
     * window has no close button of its own, so the host closes it - from the tray as well,
     * because a hidden window still has to go, and its icon with it */
    stopTray();
    void agentAsk('close').then((answer) => {
      /* the agent is about to be killed with this process: only a timeout needs the slow path */
      if (!answer) windowActionNow('close');
    });
    void host.close().then(() => process.exit(0));
    /* The window is closed by the OS asynchronously; a quit the user asked for must not wait
     * for a socket or a helper that is already gone. */
    setTimeout(() => process.exit(0), 700).unref();
  };
  /* Is the app window waiting in the tray? `windowHidden` answers the common case without
   * touching the OS; the query is what catches a window restored or closed by another process
   * (a second launch from Explorer). It is only consulted for stop decisions, so an occasional
   * ~1 ms round trip is free. */
  let trayCheckedAt = 0;
  let trayHidden = false;
  const hiddenInTray = async (now: number): Promise<boolean> => {
    if (windowHidden) return true;
    if (now - trayCheckedAt > 60000) {
      trayHidden = (await windowShownState()) === 'hidden';
      trayCheckedAt = now;
    }
    return trayHidden;
  };
  /* One tick may not overlap the next: a status query is asynchronous. */
  let busy = false;
  const timer = setInterval(() => {
    void (async () => {
      if (busy) return;
      busy = true;
      try {
        const now = Date.now();
        /* caption buttons of the frameless window (the hooks act at once; this is the net) */
        const cmd = host.takeWindowCommand();
        if (cmd && cmd !== 'close') windowCommand(cmd);
        /* the page's 退出 button: stop at once, the window is closed by stop() */
        if (host.quitRequested()) {
          stop('client quit');
          return;
        }
        const requested = host.closeRequested();
        /* A close beacon is only a hint: the page pings again after a reload (which clears the
         * request) and the reloaded page needs the host, so wait the grace period, and stop
         * only when no window has pinged since - another window may still be using this host. */
        if (requested && now - requested > CLOSE_GRACE && now - host.lastSeen() > CLOSE_GRACE && !host.liveClients()) {
          /* A window waiting in the tray must not be ended by a beacon: Chrome can drop a long
           * hidden page (memory saver) or a reload can send one, and both would look exactly like
           * "the user closed it" - which is the one thing a minimise to the tray must not do. */
          if (await hiddenInTray(now)) {
            host.clearCloseRequest();
            log('close beacon ignored: window is in the tray');
            return;
          }
          stop('client closed, stopping host');
          return;
        }
        if (now - host.lastSeen() > STALL_LIMIT) {
          /* a stalled page is not a closed window: only stop when the window is really gone */
          const state = await windowShownState();
          if (state !== 'no-window') {
            if (state === 'hidden') windowHidden = true;
            return;
          }
          stop('client heartbeat lost and window gone, stopping host');
        }
      } finally {
        busy = false;
      }
    })();
  }, 500);
}

main().catch((err: unknown) => {
  clearLock();
  stopTray();
  console.error(`HiCAD 启动失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
