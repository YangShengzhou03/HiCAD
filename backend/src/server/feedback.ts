/* 截图反馈: the reports a user sends about a drawing that looks wrong.
 *
 * A report is a screenshot of the whole screen, the phrases the user placed on it (each one an
 * arrow to the thing that is wrong), and what was on screen when it was taken - the drawing's
 * name, sheet, zoom and theme. It is stored under `feedback/` next to the program plus a few
 * fields that let the report read as a support ticket:
 *
 *   feedback/<id>/<n>.png     one shot, already cropped and marked (see markup.ts)
 *   feedback/<id>/item.json   the report; `status` and `entries` are its progress
 *
 * "Content uploaded to the service" and "progress viewable": a deployment can point
 * `feedback.host` at an HTTP service that keeps the reports (POST /api/feedback with the same
 * JSON, pictures included as base64, header X-Api-Key). When one is configured, every new
 * report and every change of progress goes there as well, and reading a report asks that
 * service first, so the progress its support staff typed in IS what the user sees. Without a
 * host the folder above is the service: the report opens again on the same machine, and the
 * progress is the status the report was given (`/api/feedback/status`).
 *
 * Layout on disk:
 *   feedback/config.json  { host, key }  (optional; also read from the environment)
 *   feedback/index.json   [{ id, title, createdAt, status, ... }] - the list, newest first
 *   feedback/<id>/...     the report itself
 *
 * Environment: HICAD_FEEDBACK_HOST, HICAD_FEEDBACK_KEY, HICAD_FEEDBACK_DIR.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './paths.js';
import { areaMean, cropRaster, decodePng, encodePng, paintMarks, parseColor } from './markup.js';
import type { Raster } from './markup.js';

export type FeedbackStatus = 'submitted' | 'reviewing' | 'fixed' | 'rejected';

export const STATUS_TEXT: Record<FeedbackStatus, string> = {
  submitted: '已提交',
  reviewing: '处理中',
  fixed: '已解决',
  rejected: '不处理'
};
const STATUS_ORDER: FeedbackStatus[] = ['submitted', 'reviewing', 'fixed', 'rejected'];

/** Where one phrase points on the screen; all numbers are CSS pixels of the captured page. */
export interface FeedbackSpot {
  /** the phrase itself */
  text: string;
  /** the point the user clicked, CSS px of the page: the dot the phrase hangs off */
  anchor?: { x: number; y: number } | null;
  /** a frame round an area the phrase quotes (start, size); omitted for a point */
  box?: { x: number; y: number; w: number; h: number } | null;
  /** the arrow: where it starts (by the phrase) and the point it marks */
  arrow: { from: { x: number; y: number }; to: { x: number; y: number } } | null;
  /** one shot: the area the report keeps, CSS px, and which capture it was cut from */
  shot: {
    x: number; y: number; w: number; h: number;
    /** the capture this was cut from (the page names it) */
    capture?: string;
    /** picture pixels per CSS px of that capture: a 2x screen's capture is 2x its CSS size */
    dpr?: number;
  };
  /** what `to` points at, read from the drawing under the arrow when the phrase was placed */
  answer?: string;
}

/** One shot of a report: a screen capture cropped to the area its phrases are in. */
export interface FeedbackShot {
  /** id of the capture this was cut from (one capture can yield several crops) */
  capture: string;
  /** the area kept, in CSS px of the capture */
  rect: { x: number; y: number; w: number; h: number };
  /** the crop's size in CSS px, so the reader can scale the phrases' boxes onto it */
  w: number;
  h: number;
  /** picture pixels per CSS px of the capture (2 on a 2x screen) */
  dpr: number;
  /** where the shot is drawn on the reader's screen (CSS px of that screen), from the report */
  at?: { x: number; y: number };
  /** file name under the report's folder */
  file: string;
}

export interface FeedbackScreen {
  width: number;
  height: number;
  dpr: number;
  theme: 'dark' | 'light';
  page: string;
  pages: number;
  format?: string;
  zoom?: number;
  /** where the drawing's extents are on the captured screen (CSS px): lets the host locate
   *  geometry under an arrow when the phrase is placed (see locate) */
  view?: { x: number; y: number; scale: number; rot: number };
  extents?: { x1: number; y1: number; x2: number; y2: number };
}

export interface FeedbackCreate {
  title?: string;
  phrase?: string;
  url?: string;
  doc?: string;
  user?: string;
  screen?: FeedbackScreen;
  spots?: FeedbackSpot[];
  images?: Record<string, string>;
}

export interface FeedbackEntry {
  at: number;
  by: string;
  status: FeedbackStatus;
  note: string;
}

export interface FeedbackItem {
  id: string;
  /** the report is about one drawing: its name, sheet and what was on screen */
  title: string;
  doc: string;
  url: string;
  user: string;
  createdAt: number;
  updatedAt: number;
  status: FeedbackStatus;
  /** the user's summary of what is wrong */
  phrase: string;
  screen: FeedbackScreen | null;
  /** phrases placed on the shots, in the order they were placed */
  spots: FeedbackSpot[];
  shots: FeedbackShot[];
  /** the shots' capture as one thumbnail (CSS px wide) */
  thumb: string;
  /** progress: one entry per change, the newest last */
  entries: FeedbackEntry[];
  /** where the report lives remotely when a support host is configured */
  remote?: string;
}

export interface FeedbackListItem {
  id: string;
  title: string;
  status: FeedbackStatus;
  createdAt: number;
  updatedAt: number;
  thumb: string;
  spots: number;
  remote?: string;
}

export interface FeedbackConfig { host: string; key: string }

export interface FeedbackStore {
  dir: string;
  config: () => FeedbackConfig;
  list: () => FeedbackListItem[];
  get: (id: string) => FeedbackItem | null;
  create: (body: FeedbackCreate) => Promise<FeedbackItem>;
  setStatus: (id: string, status: FeedbackStatus, note: string) => FeedbackItem | null;
  /** the crop of a shot, marked, ready to be served as PNG */
  picture: (id: string, file: string) => Buffer | null;
  /** ask the support host for a report and the progress it collected there */
  remoteItem: (id: string) => Promise<FeedbackItem | null>;
}

/* The picture a report is read at: wide enough to read a dimension, small enough to post. */
const MAX_IMAGES = 8;

function safeId(id: string): boolean { return /^[A-Za-z0-9_-]{6,40}$/.test(id); }
const IMAGE_KEY = /^[A-Za-z0-9_-]{1,40}$/;

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}
/* Write through a temporary file: the host may be killed mid-count (a rebuild restarts it),
 * and a truncated index would lose every report's progress at once. */
function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8');
  renameSync(tmp, file);
}

function decodeImage(dataUrl: string): Buffer {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  if (comma < 0 || !/^data:image\/(png|jpeg);base64,/i.test(text.slice(0, comma + 1))) {
    throw new Error('截图数据无效');
  }
  return Buffer.from(text.slice(comma + 1), 'base64');
}

function fmtTimestamp(at: number): string {
  const d = new Date(at);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
/* Shown next to a report's progress: one line of local time. */
export function fmtTime(at: number): string {
  const d = new Date(at);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function createFeedbackStore(options: { dir?: string } = {}): FeedbackStore {
  const dir = options.dir || process.env.HICAD_FEEDBACK_DIR || join(ROOT, 'feedback');
  const indexPath = join(dir, 'index.json');
  let index: FeedbackListItem[] | null = null;

  const ensureDir = (): void => { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); };

  const loadIndex = (): FeedbackListItem[] => {
    if (index) return index;
    const raw = readJson<unknown>(indexPath, null);
    index = Array.isArray(raw) ? (raw as FeedbackListItem[]) : [];
    /* a folder that fell behind its index (a report copied in by hand, an index deleted with
     * the rest kept) still shows up: the list is rebuilt from the report files */
    if (!existsSync(indexPath)) {
      const found: FeedbackListItem[] = [];
      try {
        for (const name of readdirSync(dir)) {
          const item = safeId(name) ? readJson<FeedbackItem | null>(join(dir, name, 'item.json'), null) : null;
          if (item) found.push(listOf(item));
        }
      } catch { /* nothing on disk yet */ }
      index = found.sort((a, b) => b.createdAt - a.createdAt);
    }
    return index;
  };
  const saveIndex = (): void => {
    ensureDir();
    writeJsonAtomic(indexPath, index || []);
  };
  const listOf = (item: FeedbackItem): FeedbackListItem => ({
    id: item.id, title: item.title, status: item.status, createdAt: item.createdAt,
    updatedAt: item.updatedAt, thumb: item.thumb, spots: item.spots.length,
    ...(item.remote ? { remote: item.remote } : {})
  });
  const itemDir = (id: string): string => join(dir, id);
  const readItem = (id: string): FeedbackItem | null => {
    if (!safeId(id)) return null;
    return readJson<FeedbackItem | null>(join(itemDir(id), 'item.json'), null);
  };
  const writeItem = (item: FeedbackItem): void => {
    ensureDir();
    const folder = itemDir(item.id);
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
    writeJsonAtomic(join(folder, 'item.json'), item);
    const list = loadIndex();
    const at = list.findIndex((x) => x.id === item.id);
    const row = listOf(item);
    if (at >= 0) list[at] = row; else list.unshift(row);
    list.sort((a, b) => b.createdAt - a.createdAt);
    saveIndex();
  };

  const config = (): FeedbackConfig => {
    const file = readJson<{ host?: string; key?: string }>(join(dir, 'config.json'), {});
    return {
      host: String(process.env.HICAD_FEEDBACK_HOST || file.host || '').trim().replace(/\/+$/, ''),
      key: String(process.env.HICAD_FEEDBACK_KEY || file.key || '')
    };
  };

  /* ---------------- the shots ----------------
   * The marks are painted HERE, on the server, from the stored capture and the stored
   * coordinates. The page's own annotated copy is only what the user looked at while placing
   * the phrases; it is not the file that is kept, because one crop is painted in the capture's
   * pixel space, and that same pixel of a capture can land in the drawing, outside it, or in
   * another shot. Painting from the coordinates keeps every mark exactly where the user put
   * it, whatever was on screen (a rotated view, a dark theme) when the report was written.
   * `capture` lives on the spot's shot; it is read through captureOf so the page's JSON keeps
   * the shape it was written in. */
  const captureOf = (s: FeedbackSpot): string => String(s.shot?.capture || '');
  function paintAll(raw: Map<string, Raster>, spots: FeedbackSpot[], theme: 'dark' | 'light'): Map<string, Raster> {
    const color = parseColor(theme === 'light' ? '#b91c1c' : '#ff6b5b', { r: 255, g: 107, b: 91, a: 255 });
    const painted = new Map<string, Raster>();
    for (const [capture, raster] of raw) {
      const mine = spots.filter((s) => captureOf(s) === capture);
      if (!mine.length) continue;
      const k = dprFor(mine[0], raster);
      const copy: Raster = { width: raster.width, height: raster.height, data: Buffer.from(raster.data) };
      /* the marks are computed in CSS px and painted in the capture's own pixels */
      paintMarks(copy, mine.map((s) => ({
        anchor: s.anchor ? { x: s.anchor.x * k, y: s.anchor.y * k } : null,
        box: s.box ? { x: s.box.x * k, y: s.box.y * k, w: s.box.w * k, h: s.box.h * k } : null,
        arrow: s.arrow ? {
          from: { x: s.arrow.from.x * k, y: s.arrow.from.y * k },
          to: { x: s.arrow.to.x * k, y: s.arrow.to.y * k }
        } : null
      })), { color, lineWidth: Math.max(2, 3 * k) });
      painted.set(capture, copy);
    }
    return painted;
  }

  /* Picture pixels per CSS px of a capture. The page says it (it captured the window); when it
   * did not, the shot's own width is the CSS width and the capture's width is the rest. */
  function dprFor(spot: FeedbackSpot | undefined, raster: Raster): number {
    const said = Number(spot?.shot?.dpr);
    if (Number.isFinite(said) && said >= 0.25 && said <= 4) return said;
    return Math.max(0.25, Math.min(4, raster.width / Math.max(1, Number(spot?.shot?.w) || raster.width)));
  }

  function buildShots(images: Record<string, string>, spots: FeedbackSpot[], theme: 'dark' | 'light'): { shots: FeedbackShot[]; files: Map<string, Buffer>; thumb: Buffer } {
    const names = Object.keys(images || {}).filter((k) => IMAGE_KEY.test(k)).slice(0, MAX_IMAGES);
    const raw = new Map<string, Raster>();
    for (const name of names) {
      try { raw.set(name, decodePng(decodeImage(images[name]))); } catch { /* an unusable capture is skipped */ }
    }
    const painted = paintAll(raw, spots, theme);
    const files = new Map<string, Buffer>();
    const shots: FeedbackShot[] = [];
    let thumb: Buffer = Buffer.alloc(0);
    let n = 0;
    for (const spot of spots) {
      const capture = captureOf(spot);
      const full = raw.get(capture);
      const source = painted.get(capture);
      if (!full || !source) continue;
      /* the rectangle is CSS px of the capture; the file is the capture's own pixels */
      const k = dprFor(spot, full);
      const cut = cropRaster(source, {
        x: spot.shot.x * k,
        y: spot.shot.y * k,
        w: spot.shot.w * k,
        h: spot.shot.h * k
      });
      const file = `${++n}.png`;
      files.set(file, encodePng(cut.raster));
      shots.push({
        capture,
        rect: { x: spot.shot.x, y: spot.shot.y, w: spot.shot.w, h: spot.shot.h },
        w: cut.raster.width / k,
        h: cut.raster.height / k,
        dpr: k,
        file
      });
      if (!thumb.length) thumb = encodePng(downscale(cut.raster, 220));
    }
    if (!thumb) {
      for (const raster of painted.values()) { thumb = encodePng(downscale(raster, 220)); break; }
    }
    return { shots, files, thumb };
  }

  /* ---------------- creating a report ---------------- */
  async function create(body: FeedbackCreate): Promise<FeedbackItem> {
    ensureDir();
    const screen = body.screen && typeof body.screen === 'object' ? body.screen : null;
    const theme = screen?.theme === 'light' ? 'light' : 'dark';
    const spots: FeedbackSpot[] = (Array.isArray(body.spots) ? body.spots : [])
      .filter((s) => s && typeof s.text === 'string')
      .map((s) => ({
        text: String(s.text).slice(0, 2000),
        anchor: s.anchor && isPoint(s.anchor) ? { x: Number(s.anchor.x), y: Number(s.anchor.y) } : null,
        box: s.box && numRect(s.box).w > 1 && numRect(s.box).h > 1 ? numRect(s.box) : null,
        arrow: s.arrow && isPoint(s.arrow.from) && isPoint(s.arrow.to) ? { from: s.arrow.from, to: s.arrow.to } : null,
        /* the area the report keeps and the capture it was cut from: the page sends them with
         * the shot, and `capture` is what ties a phrase to the picture it was placed on */
        shot: { ...numRect(s.shot), capture: String(s.shot?.capture || ''), dpr: Number(s.shot?.dpr) || 0 },
        ...(s.answer ? { answer: String(s.answer).slice(0, 2000) } : {})
      }))
      .filter((s) => s.text.trim() && s.shot.w > 1 && s.shot.h > 1);
    if (!spots.length) throw new Error('请至少指定一处问题：在截图上点一下，写一句话');
    if (!body.images || !Object.keys(body.images).length) throw new Error('截图数据缺失，请重新截图');
    const id = `${fmtTimestamp(Date.now())}-${randomUUID().slice(0, 6)}`;
    const { shots, files, thumb } = buildShots(body.images, spots, theme);
    if (!shots.length) throw new Error('截图数据无法使用，请重新截图');
    const docName = String(body.doc || '').trim();
    const now = Date.now();
    const title = String(body.title || '').trim() || [docName, screen?.page ? `第 ${screen.page} 页` : ''].filter(Boolean).join(' · ') || '图纸问题反馈';
    const item: FeedbackItem = {
      id,
      title: title.slice(0, 160),
      doc: docName,
      url: String(body.url || '').slice(0, 2000),
      user: String(body.user || '').slice(0, 80),
      createdAt: now,
      updatedAt: now,
      status: 'submitted',
      phrase: String(body.phrase || '').slice(0, 4000),
      screen,
      spots,
      shots,
      thumb: `thumb.png`,
      entries: [{ at: now, by: 'user', status: 'submitted', note: '已提交' }]
    };
    writeItem(item);
    const folder = itemDir(id);
    for (const [file, data] of files) writeFileSync(join(folder, file), data);
    if (thumb.length) writeFileSync(join(folder, 'thumb.png'), thumb);
    await pushRemote(item, itemDir(id));
    /* the stored copy: pushRemote may have recorded where the report lives remotely */
    return readItem(id) || item;
  }

  /* ---------------- the support host ----------------
   * Optional, configured in feedback/config.json or the environment. Nothing here may make a
   * report fail: a host that is down, slow or wrong keeps the report local, and the status the
   * list shows is the local one until the host answers. */
  function remoteFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
    const cfg = config();
    if (!cfg.host) return Promise.resolve(null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) };
    if (cfg.key) headers['X-Api-Key'] = cfg.key;
    return fetch(cfg.host + path, { ...init, headers, signal: AbortSignal.timeout(15000) })
      .catch(() => null);
  }
  async function pushRemote(item: FeedbackItem, folder: string): Promise<void> {
    const cfg = config();
    if (!cfg.host) return;
    const images: Record<string, string> = {};
    for (const file of [...item.shots.map((s) => s.file), 'thumb.png']) {
      try { images[file] = `data:image/png;base64,${readFileSync(join(folder, file)).toString('base64')}`; } catch { /* optional */ }
    }
    const res = await remoteFetch('/api/feedback', {
      method: 'POST',
      body: JSON.stringify({ ...item, update: item.status !== 'submitted', images })
    });
    if (!res || !res.ok) {
      item.remote = item.remote || 'pending';
      console.warn(JSON.stringify({ event: 'feedback-remote-failed', id: item.id, status: res ? res.status : 'unreachable' }));
      writeItem(item);
      return;
    }
    item.remote = `${cfg.host}/api/feedback/${item.id}`;
    writeItem(item);
  }
  async function remoteItem(id: string): Promise<FeedbackItem | null> {
    if (!safeId(id) || !config().host) return null;
    const res = await remoteFetch(`/api/feedback/${encodeURIComponent(id)}`, { method: 'GET' });
    if (!res || !res.ok) return null;
    let remote: FeedbackItem;
    try { remote = await res.json() as FeedbackItem; } catch { return null; }
    if (!remote || remote.id !== id) return null;
    const local = readItem(id);
    if (!local) return remote;
    /* the host is where the progress is typed, so its status and history win; the pictures stay
     * local (they are the same files the host was sent) */
    return {
      ...local,
      status: STATUS_ORDER.includes(remote.status) ? remote.status : local.status,
      entries: Array.isArray(remote.entries) && remote.entries.length ? remote.entries : local.entries,
      updatedAt: Number(remote.updatedAt) || local.updatedAt,
      remote: `${config().host}/api/feedback/${id}`
    };
  }

  /* ---------------- progress ---------------- */
  function setStatus(id: string, status: FeedbackStatus, note: string): FeedbackItem | null {
    const item = readItem(id);
    if (!item) return null;
    if (!STATUS_ORDER.includes(status)) throw new Error('状态必须是 submitted / reviewing / fixed / rejected');
    const now = Date.now();
    item.status = status;
    item.updatedAt = now;
    item.entries.push({ at: now, by: 'support', status, note: String(note || '').slice(0, 2000) });
    writeItem(item);
    /* the progress goes to the support host too, so the same report opened anywhere shows it */
    void remoteFetch('/api/feedback/status', {
      method: 'POST',
      body: JSON.stringify({ id, status, note: String(note || '') })
    });
    return item;
  }

  return {
    dir,
    config,
    list: () => loadIndex().slice(),
    get: readItem,
    create,
    setStatus,
    remoteItem,
    picture: (id, file) => {
      if (!safeId(id) || !/^(\d+|thumb)\.png$/.test(file)) return null;
      try { return readFileSync(join(itemDir(id), file)); } catch { return null; }
    }
  };
}

function isPoint(p: unknown): p is { x: number; y: number } {
  const q = p as { x?: unknown; y?: unknown } | null;
  return !!q && Number.isFinite(Number(q.x)) && Number.isFinite(Number(q.y));
}
function numRect(r: { x: number; y: number; w: number; h: number } | undefined): { x: number; y: number; w: number; h: number } {
  const q = (r || {}) as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  const n = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  return { x: n(q.x), y: n(q.y), w: Math.max(0, n(q.w)), h: Math.max(0, n(q.h)) };
}
/** Box-average downscale to `width` (never enlarging): the list's thumbnail. */
function downscale(raster: Raster, width: number): Raster {
  const scale = Math.min(1, width / raster.width);
  if (scale >= 1) return raster;
  const w = Math.max(1, Math.round(raster.width * scale));
  const h = Math.max(1, Math.round(raster.height * scale));
  const data = Buffer.alloc(w * h * 4);
  const sx = raster.width / w, sy = raster.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = Math.floor(y * sy); yy < Math.min(raster.height, Math.ceil((y + 1) * sy)); yy++) {
        for (let xx = Math.floor(x * sx); xx < Math.min(raster.width, Math.ceil((x + 1) * sx)); xx++) {
          const o = (yy * raster.width + xx) * 4;
          r += raster.data[o]; g += raster.data[o + 1]; b += raster.data[o + 2]; a += raster.data[o + 3]; n++;
        }
      }
      const o = (y * w + x) * 4;
      data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = a / n;
    }
  }
  return { width: w, height: h, data };
}

/* Exposed for the probe tool and the header of the report view: the same mark check the server
 * uses on its own pictures, so a tool can read a stored shot without a PNG decoder of its own. */
export { areaMean, decodePng, encodePng, paintMarks, parseColor };