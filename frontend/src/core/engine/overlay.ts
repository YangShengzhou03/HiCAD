/* 叠加层：背景网格、粘贴的 OLE 位图、捕捉标记、选择框与测量标记/引导线。
 * 自 app.ts 1878-1962 与 2476-2992 段移植；视图与画布由参数传入，不依赖全局状态。
 * 叠加层从不进入手势捕获的画面：它画在 Whatever 帧之上，测量标记在平移中保持精确位置。 */

import type { Entity, Pt, SnapPoint } from '@shared/core';
import type { ViewMapper } from '../coords';
import type { Theme } from './pen';
import type { MeasureMark } from '../metrics';

/* 嵌入 OLE 对象里取出的位图：每个 URL 取一次，然后画进帧矩形里，矢量视图也看得到图片。 */
const oleBitmaps = new Map<string, HTMLImageElement>();
const olePending = new Set<string>();

/** 取（并在未取过时异步加载）一个 OLE 位图；未就绪返回 null。 */
export function ensureOle(url: string, requestDraw: () => void): HTMLImageElement | null {
  const img = oleBitmaps.get(url);
  if (img) return img;
  if (!olePending.has(url)) {
    olePending.add(url);
    const image = new Image();
    image.onload = () => { oleBitmaps.set(url, image); olePending.delete(url); requestDraw(); };
    image.onerror = () => { olePending.delete(url); };
    image.src = url;
  }
  return null;
}

/** 已就绪的 OLE 位图数（0 = 图上没有粘贴图片，跳过相关绘制）。 */
export function oleCount(): number {
  return oleBitmaps.size;
}

/** 画一个 OLE 实体的图片。`target` 让移动视图把这些图画到自己的（1x）画布上。 */
export function drawOlePicture(e: Entity, map: ViewMapper, requestDraw: () => void, target?: CanvasRenderingContext2D): boolean {
  const g = target as CanvasRenderingContext2D;
  const url = (e as Entity & { ole?: string }).ole;
  if (!url) return false;
  const img = ensureOle(url, requestDraw);
  if (!img) return false;
  const pts = (e as Entity & { pts?: Pt[] }).pts;
  if (!pts || pts.length < 4) return false;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) { x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y); }
  const a = map.w2s({ x: x1, y: y2 });
  const b = map.w2s({ x: x2, y: y1 });
  const w = b.x - a.x, h = b.y - a.y;
  if (w < 1 || h < 1 || !img.naturalWidth) return false;
  /* 直接画解码后的图：经中间画布缩放会改变 Chrome 选择的降采样核，明显恶化与
   * Capture 的 1:1 对比 */
  const src = img;
  g.save();
  /* 粘贴的图片平滑采样（它们是缩放过的图示），图纸其余部分保持锐利：嵌套绘制继承此
   * 标志，所以只在这里设置 */
  g.imageSmoothingEnabled = true;
  if ((e as Entity & { stretch?: boolean }).stretch) {
    /* 帧*就是*粘贴图片的矩形（OrCAD 任意缩放每张位图） */
    drawFlush(g, src, a.x, a.y, w, h);
  } else {
    /* 像 CAD 观察器那样保持图片纵横比并在框内居中 */
    const k = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * k, dh = img.naturalHeight * k;
    drawFlush(g, src, a.x + (w - dw) / 2, a.y + (h - dh) / 2, dw, dh);
  }
  g.restore();
  return true;
}

/** 把 src 画进矩形 (x, y, w, h)。矩形自身的边代表图片的那条边，所以最外圈的采样
 * 行/列直接取自图像而不是矩形后面的任何东西：Canvas 用双瓣滤波采样缩放图像，非整数
 * 框位下边缘像素否则会与框外的纸混合（每张粘贴 JPEG 边上的灰条纹）。 */
function drawFlush(target: CanvasRenderingContext2D, src: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  const sw = (src as HTMLImageElement).naturalWidth || (src as HTMLCanvasElement).width;
  const sh = (src as HTMLImageElement).naturalHeight || (src as HTMLCanvasElement).height;
  target.drawImage(src, x, y, w, h);
  if (!(sw > 4) || !(sh > 4) || !(w > 4) || !(h > 4)) return;
  const strip = (sx: number, sy: number, sWidth: number, sHeight: number,
                 dx: number, dy: number, dWidth: number, dHeight: number): void => {
    if (dWidth <= 0 || dHeight <= 0) return;
    target.drawImage(src, sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight);
  };
  const top = y, bottom = y + h, left = x, right = x + w;
  strip(0, 0, sw, 1, left, top, w, 0.5);                 /* 上缘 */
  strip(0, sh - 1, sw, 1, left, bottom - 0.5, w, 0.5);   /* 下缘 */
  strip(0, 0, 1, sh, left, top, 0.5, h);                 /* 左缘 */
  strip(sw - 1, 0, 1, sh, right - 0.5, top, 0.5, h);     /* 右缘 */
}

/* ---------------- 背景网格 ---------------- */

export function drawGrid(ctx: CanvasRenderingContext2D, map: ViewMapper, step: number, theme: Theme): void {
  const s = step;
  const major = s * 5;
  const p0 = map.s2w({ x: 0, y: 0 }), p1 = map.s2w({ x: map.cw, y: map.ch });
  const wy1 = Math.min(p0.y, p1.y), wy2 = Math.max(p0.y, p1.y);
  const wx1 = Math.min(p0.x, p1.x), wx2 = Math.max(p0.x, p1.x);
  ctx.save();
  ctx.lineWidth = 1;
  const lines = (st: number, color: string): void => {
    ctx.strokeStyle = color; ctx.beginPath();
    const x1 = Math.floor(Math.min(p0.x, p1.x) / st) * st, x2 = Math.max(p0.x, p1.x);
    for (let x = x1; x <= x2; x += st) {
      const a = map.w2s({ x, y: wy1 }), b = map.w2s({ x, y: wy2 });
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    const y1 = Math.floor(wy1 / st) * st, y2 = wy2;
    for (let y = y1; y <= y2; y += st) {
      const a = map.w2s({ x: wx1, y }), b = map.w2s({ x: wx2, y });
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  };
  const light = theme === 'light';
  lines(s, light ? 'rgba(50,70,95,.09)' : 'rgba(120,140,170,.07)');
  lines(major, light ? 'rgba(50,70,95,.18)' : 'rgba(120,140,170,.15)');
  const ax = map.w2s({ x: wx1, y: 0 }), bx = map.w2s({ x: wx2, y: 0 });
  const ay = map.w2s({ x: 0, y: wy1 }), by = map.w2s({ x: 0, y: wy2 });
  ctx.strokeStyle = 'rgba(255,93,93,.35)'; ctx.beginPath(); ctx.moveTo(ax.x, ax.y); ctx.lineTo(bx.x, bx.y); ctx.stroke();
  ctx.strokeStyle = 'rgba(53,208,127,.32)'; ctx.beginPath(); ctx.moveTo(ay.x, ay.y); ctx.lineTo(by.x, by.y); ctx.stroke();
  ctx.restore();
}

/* ---------------- 捕捉标记 ---------------- */

export function drawSnap(ctx: CanvasRenderingContext2D, map: ViewMapper, snap: SnapPoint | null): void {
  if (!snap) return;
  const s = map.w2s(snap.p);
  ctx.save();
  ctx.strokeStyle = '#35d07f'; ctx.fillStyle = '#35d07f'; ctx.lineWidth = 1.6;
  const r = 6;
  if (snap.type === 'mid') {
    ctx.beginPath(); ctx.moveTo(s.x, s.y - r); ctx.lineTo(s.x + r, s.y); ctx.lineTo(s.x, s.y + r); ctx.lineTo(s.x - r, s.y); ctx.closePath(); ctx.stroke();
  } else if (snap.type === 'center') {
    ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
  } else {
    ctx.strokeRect(s.x - r, s.y - r, r * 2, r * 2);
  }
  ctx.restore();
}

/* ---------------- 选择框 ---------------- */

export interface SelectionBox { x1: number; y1: number; x2: number; y2: number }

export function drawSelectionBox(ctx: CanvasRenderingContext2D, box: SelectionBox | null): void {
  if (!box) return;
  const x = Math.min(box.x1, box.x2), y = Math.min(box.y1, box.y2), w = Math.abs(box.x2 - box.x1), h = Math.abs(box.y2 - box.y1);
  ctx.save();
  ctx.fillStyle = 'rgba(74,163,255,.10)'; ctx.strokeStyle = '#4aa3ff';
  ctx.lineWidth = 1; ctx.fillRect(x, y, w, h); ctx.strokeRect(x + .5, y + .5, w, h);
  ctx.restore();
}

/* ---------------- 测量标记 ---------------- */

export function drawMeasureMarks(ctx: CanvasRenderingContext2D, map: ViewMapper, marks: MeasureMark[]): void {
  if (!marks.length) return;
  const hair = 1;
  ctx.save();
  ctx.strokeStyle = '#ff9f43';
  ctx.fillStyle = '#ff9f43';
  ctx.lineWidth = Math.max(1, hair * 1.2);
  for (const m of marks) {
    if (m.kind === 'line') {
      const a = map.w2s(m.a), b = map.w2s(m.b);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      for (const p of [a, b]) {
        ctx.beginPath(); ctx.moveTo(p.x - nx * 5, p.y - ny * 5); ctx.lineTo(p.x + nx * 5, p.y + ny * 5); ctx.stroke();
      }
      drawMeasureLabel(ctx, m.label, (a.x + b.x) / 2, (a.y + b.y) / 2 - 4);
    } else if (m.kind === 'circle') {
      const c = map.w2s(m.c);
      ctx.beginPath(); ctx.arc(c.x, c.y, m.r * map.view.scale, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(c.x + m.r * map.view.scale, c.y); ctx.stroke();
      drawMeasureLabel(ctx, m.label, c.x, c.y - 8);
    } else if (m.kind === 'area') {
      ctx.beginPath();
      m.pts.forEach((p, i) => { const s = map.w2s(p); if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y); });
      ctx.closePath(); ctx.stroke();
      let cx = 0, cy = 0; m.pts.forEach((p) => { cx += p.x; cy += p.y; });
      const c = map.w2s({ x: cx / m.pts.length, y: cy / m.pts.length });
      drawMeasureLabel(ctx, m.label, c.x, c.y - 6);
    } else if (m.kind === 'angle') {
      const v = map.w2s(m.v), a = map.w2s(m.a), b = map.w2s(m.b);
      ctx.beginPath(); ctx.moveTo(v.x, v.y); ctx.lineTo(a.x, a.y); ctx.moveTo(v.x, v.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const r = Math.min(35, Math.hypot(a.x - v.x, a.y - v.y) * 0.4, Math.hypot(b.x - v.x, b.y - v.y) * 0.4);
      const a1 = Math.atan2(a.y - v.y, a.x - v.x), a2 = Math.atan2(b.y - v.y, b.x - v.x);
      ctx.beginPath(); ctx.arc(v.x, v.y, Math.max(10, r), Math.min(a1, a2), Math.max(a1, a2)); ctx.stroke();
      drawMeasureLabel(ctx, m.label, (a.x + b.x + v.x) / 3, (a.y + b.y + v.y) / 3 - 6);
    } else if (m.kind === 'arc') {
      let a1 = m.a1, a2 = m.a2;
      if (a2 < a1) a2 += Math.PI * 2;
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const a = a1 + (a2 - a1) * (i / 48);
        const p = map.w2s({ x: m.c.x + m.r * Math.cos(a), y: m.c.y + m.r * Math.sin(a) });
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      const mid = (a1 + a2) / 2;
      const lp = map.w2s({ x: m.c.x + m.r * Math.cos(mid), y: m.c.y + m.r * Math.sin(mid) });
      drawMeasureLabel(ctx, m.label, lp.x, lp.y - 6);
    } else if (m.kind === 'coord') {
      const p = map.w2s(m.p);
      ctx.beginPath(); ctx.moveTo(p.x - 6, p.y); ctx.lineTo(p.x + 6, p.y); ctx.moveTo(p.x, p.y - 6); ctx.lineTo(p.x, p.y + 6); ctx.stroke();
      drawMeasureLabel(ctx, m.label, p.x, p.y - 10);
    }
  }
  ctx.restore();
}

/** 测量端点的小十字/圆点标记。 */
export function drawMeasureMarker(ctx: CanvasRenderingContext2D, p: Pt): void {
  ctx.save();
  ctx.strokeStyle = '#ffd166';
  ctx.fillStyle = '#ffd166';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p.x - 6, p.y); ctx.lineTo(p.x + 6, p.y); ctx.moveTo(p.x, p.y - 6); ctx.lineTo(p.x, p.y + 6); ctx.stroke();
  ctx.restore();
}

/** 圆角气泡标签（黄字深底）。 */
export function drawMeasureLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  ctx.save();
  ctx.font = '12px "Segoe UI","Microsoft YaHei UI",sans-serif';
  const w = ctx.measureText(text).width + 12;
  ctx.fillStyle = 'rgba(20,26,36,.92)';
  ctx.strokeStyle = '#3a465c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const r = 5;
  const x0 = x - w / 2, y0 = y - 20;
  ctx.moveTo(x0 + r, y0); ctx.lineTo(x0 + w - r, y0); ctx.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + r);
  ctx.lineTo(x0 + w, y0 + 14 - r); ctx.quadraticCurveTo(x0 + w, y0 + 14, x0 + w - r, y0 + 14);
  ctx.lineTo(x0 + r, y0 + 14); ctx.quadraticCurveTo(x0, y0 + 14, x0, y0 + 14 - r);
  ctx.lineTo(x0, y0 + r); ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffd166';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y0 + 7);
  ctx.restore();
}

/** 两点之间的虚线引导（进行中的两点测距）。 */
export function drawMeasureGuide(ctx: CanvasRenderingContext2D, a: Pt, b: Pt): void {
  ctx.save();
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.restore();
}
