/* 截图反馈（src/web/feedback.ts 全量移植）：全屏截图 → 图上点出要说的位置 → 写一句话 →
 * 提交；报告存宿主（/api/feedback*），列表轮询处理进度（已提交 → 处理中 → 已解决/不处理）。
 * 宿主截图走 /api/capture/screen（应用窗口复制自己的客户区，无权限横幅），普通浏览器
 * 回退 getDisplayMedia。展示状态进 feedbackStore；栅格、坐标换算与提交编排在这里。 */

import { api } from '../api/client';
import { sample } from '@shared/core';
import type { Entity, Pt, TextEntity } from '@shared/core';
import { engine, urlParams } from './instance';
import { getOpenedName } from '../core/opener';
import { paperScalePercent } from '../core/coords';
import { useDocStore } from '../stores/doc';
import { useViewStore } from '../stores/view';
import { useFeedbackStore } from '../stores/feedback';
import type { FbCapture, FbRaster, FeedbackDetail, ScreenRect } from '../stores/feedback';
import { toast } from './useToast';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/* 报告保存截图时保持屏幕当时的尺寸。 */
const MAX_CAPTURE_EDGE = 4096;
const POLL_MS = 60000;
const TEXT_NEAR = 30;
const TEXT_APART = 96;

const sleep = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));

function clip(text: string, max = 80): string {
  const one = String(text).replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

function fmtTime(at: number): string {
  const d = new Date(at || Date.now());
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 详情行的相对时间文案（列表与详情共用）。 */
export { fmtTime };

/* ---------------- 截图 ---------------- */

function toCanvas(raster: FbRaster): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = raster.width;
  c.height = raster.height;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  const img = ctx.createImageData(raster.width, raster.height);
  img.data.set(raster.data);
  ctx.putImageData(img, 0, 0);
  return c;
}

function captureDataUrl(raster: FbRaster): string {
  const scale = Math.min(1, MAX_CAPTURE_EDGE / Math.max(raster.width, raster.height));
  if (scale >= 1) return toCanvas(raster).toDataURL('image/png');
  const full = toCanvas(raster);
  const c = document.createElement('canvas');
  c.width = Math.round(raster.width * scale);
  c.height = Math.round(raster.height * scale);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/* 截图的 devicePixelRatio 是截图宽度相对它所显示屏幕的 CSS 宽度：应从截图本身求取，
 * 而不是问 window.devicePixelRatio。 */
function dprOf(raster: FbRaster, cssWidth: number): number {
  const d = cssWidth > 0 ? raster.width / cssWidth : (window.devicePixelRatio || 1);
  return Math.max(0.25, Math.min(4, Number.isFinite(d) && d > 0 ? d : 1));
}

/* ---------------- 报告记录的应用状态 ---------------- */

function canvasOrigin(): Pt {
  const r = engine.canvas?.getBoundingClientRect();
  return { x: r?.left ?? 0, y: r?.top ?? 0 };
}

function appScreen(): Record<string, unknown> {
  const doc = useDocStore();
  const view = useViewStore();
  const total = doc.pageCount;
  const page = doc.pageIndex + 1;
  const b = engine.docExtents();
  return {
    width: Math.round(window.innerWidth),
    height: Math.round(window.innerHeight),
    dpr: Number((window.devicePixelRatio || 1).toFixed(2)),
    theme: view.bgTheme,
    page,
    pages: total,
    zoom: Math.round(paperScalePercent(engine.view.scale, engine.unitMm)),
    view: { ...engine.view },
    ...(b ? { extents: b } : {})
  };
}

async function hostShot(): Promise<FbRaster> {
  const blob = await api.captureScreen();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const c2d = canvas.getContext('2d') as CanvasRenderingContext2D;
  c2d.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const image = c2d.getImageData(0, 0, canvas.width, canvas.height);
  return { width: image.width, height: image.height, data: image.data };
}

/* ---------------- 抓取屏幕 ---------------- */

async function grabScreen(): Promise<FbRaster | null> {
  try {
    const raster = await hostShot();
    if (raster && raster.width > 0 && raster.height > 0) return raster;
  } catch { /* 落回浏览器自己的截图 */ }
  const media = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: (c: DisplayMediaStreamOptions) => Promise<MediaStream> };
  if (!media || typeof media.getDisplayMedia !== 'function') return null;
  let stream: MediaStream | null = null;
  try {
    stream = await media.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
    const track = stream.getVideoTracks()[0];
    if (!track) return null;
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await new Promise<void>((res) => {
      video.onloadedmetadata = () => res();
      video.onerror = () => res();
      window.setTimeout(() => res(), 1500);
    });
    try { await video.play(); } catch { /* 首帧已解码 */ }
    await sleep(180);
    const w = video.videoWidth, ht = video.videoHeight;
    if (!w || !ht) return null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = ht;
    const ctx = c.getContext('2d') as CanvasRenderingContext2D;
    ctx.drawImage(video, 0, 0, w, ht);
    return { width: w, height: ht, data: ctx.getImageData(0, 0, w, ht).data };
  } catch {
    return null;
  } finally {
    try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* 已停止 */ }
  }
}

/* ---------------- 报告列表与处理进度 ---------------- */

let pollTimer = 0;
let detailSeq = 0;

export async function openList(): Promise<void> {
  const fb = useFeedbackStore();
  fb.listOpen = true;
  fb.shotOpen = false;
  fb.detail = null;
  fb.detailNote = '';
  fb.statusLine = t('feedback.readingList');
  fb.statusBad = false;
  await refreshList(false);
  window.clearInterval(pollTimer);
  /* “查看解决进度”：列表在屏上期间会再次询问。 */
  pollTimer = window.setInterval(() => { void refreshList(false); }, POLL_MS);
}

export function closeFeedback(): void {
  const fb = useFeedbackStore();
  fb.listOpen = false;
  fb.detail = null;
  fb.openItemId = '';
  window.clearInterval(pollTimer);
  pollTimer = 0;
}

async function refreshList(force: boolean): Promise<void> {
  const fb = useFeedbackStore();
  try {
    const res = await fetch('/api/feedback/list', { cache: 'no-store' });
    const payload = await res.json() as { items?: typeof fb.items; statusText?: Record<string, string>; host?: string };
    if (!res.ok || !Array.isArray(payload.items)) throw new Error(`HTTP ${res.status}`);
    fb.items = payload.items || [];
    if (payload.statusText) fb.statusTexts = payload.statusText;
    fb.hostLabel = payload.host ? t('feedback.hostConnected', { host: payload.host }) : t('feedback.hostLocal');
    fb.statusLine = fb.items.length
      ? t('feedback.listSummary', { count: fb.items.length, seconds: Math.round(POLL_MS / 1000) })
      : t('feedback.noItems');
    fb.statusBad = false;
    if (fb.openItemId && fb.detail) await openDetail(fb.openItemId);
  } catch (err) {
    fb.statusLine = force ? t('feedback.readFailed', { message: err instanceof Error ? err.message : String(err) }) : t('feedback.readFailedHint');
    fb.statusBad = true;
  }
}

export async function refreshListManual(): Promise<void> { await refreshList(true); }

export async function openDetail(id: string, focus = false): Promise<void> {
  const fb = useFeedbackStore();
  const same = fb.openItemId === id && !!fb.detail;
  fb.openItemId = id;
  if (focus) fb.detailNote = '';
  if (!same) { fb.detail = null; fb.detailNote = t('feedback.readingDetail'); }
  const seq = ++detailSeq;
  try {
    const res = await fetch(`/api/feedback/item?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
    const payload = await res.json() as FeedbackDetail;
    if (seq !== detailSeq) return;
    if (!res.ok || payload.error) throw new Error(payload.error || `HTTP ${res.status}`);
    if (payload.statusText) fb.statusTexts = payload.statusText;
    fb.detail = payload;
    fb.detailNote = '';
    const row = fb.items.find((x) => x.id === id);
    if (row && row.status !== payload.status) row.status = payload.status;
  } catch (err) {
    if (seq !== detailSeq) return;
    fb.detail = null;
    fb.detailNote = t('feedback.readFailed', { message: err instanceof Error ? err.message : String(err) });
  }
}

/* ---------------- 放置批注 ---------------- */

/** 屏幕点上的印出文字：先取点下的字符串，再取同一张图上最近的（尺寸数字就在箭头旁
 * 几个像素处）。 */
function readingAt(p: Pt): string {
  const texts = engine.doc.entities.filter((e) => e.type === 'text') as TextEntity[];
  let near: { text: string; d: number } | null = null;
  let apart: { text: string; d: number } | null = null;
  const o = canvasOrigin();
  const k = Math.max(1e-9, engine.view.scale);
  for (const t of texts) {
    const s0 = w2sOf(t.p);
    const s = { x: s0.x + o.x, y: s0.y + o.y };
    const height = t.h / k;
    const width = Math.max(1, (t.text || '').length * t.h * 0.62 * (t.xScale || 1) / k);
    const box = { x1: s.x, y1: s.y - height, x2: s.x + width, y2: s.y };
    const dx = p.x < box.x1 ? box.x1 - p.x : p.x > box.x2 ? p.x - box.x2 : 0;
    const dy = p.y < box.y1 ? box.y1 - p.y : p.y > box.y2 ? p.y - box.y2 : 0;
    const d = Math.hypot(dx, dy);
    const text = clip(t.text || '');
    if (!text) continue;
    if (d <= TEXT_NEAR && (!near || d < near.d)) near = { text, d };
    else if (d <= TEXT_APART && (!apart || d < apart.d)) apart = { text, d };
  }
  if (near) return near.text;
  return apart ? t('feedback.nearText', { text: apart.text }) : '';
}

/** canvas 内部坐标的 w2s（engine.view + cw/ch）。 */
function w2sOf(p: Pt): Pt {
  const t = engine.view.rot || 0;
  const cos = Math.cos(t), sin = Math.sin(t);
  const dx = (p.x - engine.view.x) * engine.view.scale;
  const dy = (engine.view.y - p.y) * engine.view.scale;
  return { x: engine.cw / 2 + dx * cos - dy * sin, y: engine.ch / 2 + dx * sin + dy * cos };
}

/** 点下最近的直线/圆/弧，按图纸习惯的叫法命名。 */
function nearestLine(p: Pt): string {
  const o = canvasOrigin();
  const w = { x: 0, y: 0 };
  {
    const t = engine.view.rot || 0;
    const cos = Math.cos(t), sin = Math.sin(t);
    const X = p.x - o.x - engine.cw / 2, Y = p.y - o.y - engine.ch / 2;
    const dx = X * cos + Y * sin, dy = -X * sin + Y * cos;
    w.x = dx / engine.view.scale + engine.view.x;
    w.y = engine.view.y - dy / engine.view.scale;
  }
  const tol = 8 / Math.max(1e-9, engine.view.scale);
  let best: { e: Entity; d: number } | null = null;
  for (const e of engine.doc.entities) {
    if (e.type === 'text') continue;
    let d = Infinity;
    for (const seg of sample(e)) {
      const pts = seg.pts;
      const n = pts.length;
      if (n === 1) { d = Math.min(d, Math.hypot(w.x - pts[0].x, w.y - pts[0].y)); continue; }
      for (let i = 0; i < (seg.closed ? n : n - 1); i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const ex = b.x - a.x, ey = b.y - a.y;
        const l2 = ex * ex + ey * ey || 1e-12;
        const tt = Math.max(0, Math.min(1, ((w.x - a.x) * ex + (w.y - a.y) * ey) / l2));
        d = Math.min(d, Math.hypot(w.x - (a.x + ex * tt), w.y - (a.y + ey * tt)));
      }
    }
    if (d <= tol && (!best || d < best.d)) best = { e, d };
  }
  if (!best) return '';
  const e = best.e;
  if (e.type === 'circle') return t('feedback.circleAnswer', { d: Math.round(e.r * 200) / 100 });
  if (e.type === 'line') return t('feedback.lineAnswer');
  if (e.type === 'rect') return t('feedback.rectAnswer');
  if (e.type === 'polyline') return e.closed ? t('feedback.polylineClosed') : t('feedback.polyline');
  return '';
}

/** 在一点放置批注：趁页面仍是截图的那一页时读取该处绘制的内容。 */
export function placeSpot(x: number, y: number): void {
  const fb = useFeedbackStore();
  const shot = fb.shot;
  if (!shot) return;
  let answer = readingAt({ x, y });
  if (!answer) answer = nearestLine({ x, y });
  fb.spots.push({
    text: '',
    anchor: { x, y },
    answer,
    captureId: shot.id,
    arrow: null
  });
  setShotStatus(t('feedback.spotHint'));
}

export function setShotStatus(text: string, bad = false): void {
  const fb = useFeedbackStore();
  fb.shotStatus = text;
  fb.shotStatusBad = bad;
}

/* ---------------- 全屏截图 ---------------- */

export async function startShot(): Promise<void> {
  const fb = useFeedbackStore();
  if (fb.busy) return;
  fb.busy = true;
  /* 截图前两个对话框都收起——宿主按窗口绘制原样复制。 */
  fb.listOpen = false;
  fb.shotOpen = false;
  fb.spots = [];
  fb.pendingArrowFor = -1;
  try {
    const raster = await grabScreen();
    fb.shotOpen = true;
    if (!raster) {
      setShotStatus(t('feedback.shotFailed'), true);
      return;
    }
    showCapture(raster);
    setShotStatus(t('feedback.spotHint'));
  } finally {
    fb.busy = false;
  }
}

export function showCapture(raster: FbRaster): void {
  const fb = useFeedbackStore();
  const cssWidth = Math.max(1, window.innerWidth);
  const capture: FbCapture = { id: `c${Date.now().toString(36)}`, raster, dpr: dprOf(raster, cssWidth), cssWidth };
  fb.shot = {
    id: capture.id,
    dataUrl: captureDataUrl(raster),
    cssWidth,
    dpr: capture.dpr,
    rasterW: raster.width,
    rasterH: raster.height
  };
  fb.spots = [];
  fb.pendingArrowFor = -1;
}

/** 一次点击在截图上的落点（组件把点击换算成页面 CSS px 后交到这里）。 */
/* ---------------- 提交 ---------------- */

/** 报告保留的截图部分（页面 CSS px）：整页。 */
function shotRectOf(capture: FbCapture): ScreenRect {
  return {
    x: 0, y: 0,
    w: Math.round(capture.cssWidth),
    h: Math.round(capture.cssWidth * (capture.raster.height / Math.max(1, capture.raster.width)))
  };
}

export async function submit(): Promise<void> {
  const fb = useFeedbackStore();
  if (fb.busy || !fb.shot) return;
  const written = fb.spots.filter((s) => s.text.trim());
  if (!written.length) { setShotStatus(t('feedback.needSpot'), true); return; }
  fb.busy = true;
  setShotStatus(t('feedback.submitting'));
  try {
    const capture: FbCapture = {
      id: fb.shot.id,
      raster: { width: fb.shot.rasterW, height: fb.shot.rasterH, data: new Uint8ClampedArray() },
      dpr: fb.shot.dpr,
      cssWidth: fb.shot.cssWidth
    };
    const area = shotRectOf(capture);
    const payload = fb.spots.map((s) => ({
      text: s.text.trim(),
      anchor: { x: s.anchor.x, y: s.anchor.y },
      arrow: s.arrow,
      answer: s.answer,
      shot: { ...area, capture: s.captureId, dpr: fb.shot?.dpr ?? 1 }
    })).filter((s) => s.text);
    const screen = appScreen();
    const docName = useDocStore().docName || getOpenedName() || '';
    const page = Number((screen as { page?: unknown }).page) || 0;
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: [docName || t('feedback.titleFallback'), page ? t('feedback.page', { page }) : ''].filter(Boolean).join(' · '),
        doc: docName,
        url: location.href,
        screen,
        spots: payload,
        images: { [capture.id]: fb.shot.dataUrl }
      })
    });
    const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as { item?: { id: string }; error?: string };
    if (!res.ok || !body.item) throw new Error(body.error || `HTTP ${res.status}`);
    const id = body.item.id;
    toast(t('feedback.submitted'), 5000);
    fb.shot = null;
    fb.spots = [];
    fb.shotOpen = false;
    await openList();
    await openDetail(id, true);
  } catch (err) {
    setShotStatus(t('feedback.submitFailed', { message: err instanceof Error ? err.message : String(err) }), true);
  } finally {
    fb.busy = false;
  }
}

/* ---------------- 探测 ---------------- */

/* 页面检查（tools/feedback-probe.mjs）无人工驱动整个流程：?feedback-probe=1 暴露它
 * 需要的步骤，并允许它提交自己的截图。 */
export interface FeedbackProbe {
  open: () => Promise<void>;
  useCapture: (dataUrl: string) => Promise<{ width: number; height: number; dpr: number }>;
  place: (x: number, y: number) => void;
  write: (i: number, text: string) => boolean;
  arrow: (i: number) => boolean;
  submit: () => Promise<void>;
  state: () => Record<string, unknown>;
}

export function feedbackProbeApi(): FeedbackProbe | null {
  if (urlParams.get('feedback-probe') !== '1') return null;
  return {
    open: openList,
    useCapture: async (dataUrl: string) => {
      const blob = await (await fetch(dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
      ctx.drawImage(bitmap, 0, 0);
      const raster = { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
      const fb = useFeedbackStore();
      fb.listOpen = false;
      fb.shotOpen = true;
      showCapture(raster);
      setShotStatus(t('feedback.spotHint'));
      return { width: raster.width, height: raster.height, dpr: fb.shot?.dpr ?? 1 };
    },
    place: (x: number, y: number) => { placeSpot(x, y); },
    write: (i: number, text: string) => {
      const fb = useFeedbackStore();
      const s = fb.spots[i];
      if (!s) return false;
      s.text = text;
      return true;
    },
    arrow: (i: number) => {
      const fb = useFeedbackStore();
      const s = fb.spots[i];
      if (!s) return false;
      fb.pendingArrowFor = i;
      setShotStatus(t('feedback.arrowHint'));
      return true;
    },
    submit: async () => { await submit(); },
    state: () => {
      const fb = useFeedbackStore();
      return {
        shot: fb.shot ? { w: fb.shot.cssWidth, h: fb.shot.cssWidth * (fb.shot.rasterH / Math.max(1, fb.shot.rasterW)), dpr: fb.shot.dpr } : null,
        spots: fb.spots.map((s) => ({ ...s })),
        ready: fb.spots.some((s) => s.text.trim()),
        list: fb.items.length,
        detail: fb.detail ? fb.detail.title : ''
      };
    }
  };
}
