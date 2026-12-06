/* Settled 帧的实体绘制：每帧的图层表、逐实体绘制与按（墨色, 笔宽）归批的批量 stroke。
 * 自 app.ts 的 frameLayerTables / drawSettledEntities / drawEntity / drawEntityRaw 移植；
 * 状态由 SettleFrame 参数传入。 */

import type { BBox, Doc, Entity } from '@shared/core';
import { sample } from '@shared/core';
import type { ViewMapper } from '../coords';
import { adaptColor, cssPen, devPenFor, SELECT_INK } from './pen';
import type { PenContext, Theme } from './pen';
import { snapAxis } from './axis-snap';
import { appendEntityPath } from './fast-paths';
import { drawOlePicture } from './overlay';
import { drawText } from './text';
import type { TextFrame } from './text';

/* settled 帧的绘制上下文：引擎每帧构造一次。 */
export interface SettleFrame {
  ctx: CanvasRenderingContext2D;
  doc: Doc;
  map: ViewMapper;
  dpr: number;
  theme: Theme;
  selection: Set<string>;
  /** 图纸范围，每帧刷新：penWidth 用它区分图框线与几何。 */
  sheetExtent: BBox | null;
  /** 半像素吸附总开关（state.axisSnap 且 rot === 0）。 */
  axisSnap: boolean;
  /** pen 上下文（doc/dpr/geoBold/extent/creo）。 */
  pen: PenContext;
  /** 文字绘制上下文（text.ts）。 */
  text: TextFrame;
  /** OLE 位图就绪回调（首见时异步加载）。 */
  requestDraw: () => void;
}

/* 每帧一次的图层查询表。Doc.layer() 是线性查找，settled 帧对每个实体问它两三次 ——
 * 31 000 实体对 32 个图层就是一百万次字符串比较，而答案在帧内不可能变。 */
interface LayerClass { ann: boolean; geo: boolean; zero: boolean }
const CREO_GEOMETRY_LAYER = /(ALL_FEATURES|ALL_DETAILS|ALL_CHAMFER|ALL_PLANES|DRFT_GEOM|^CURVE$|^SURFACE$|^DEFAULT_)/i;
const CREO_ANNOTATION_LAYER = /(DRAFT_DIMS|NOTES|GTOLS|TABLES)/i;

export class FrameLayers {
  visibleAll = true;
  private vis = new Map<string, boolean>();
  private ink = new Map<string, string>();
  private cls = new Map<string, LayerClass>();

  build(doc: Doc, theme: Theme): void {
    this.vis.clear();
    this.ink.clear();
    this.cls.clear();
    this.visibleAll = true;
    for (const l of doc.layers) {
      const name = String(l.name);
      const visible = l.visible !== false;
      this.vis.set(name, visible);
      if (!visible) this.visibleAll = false;
      this.ink.set(name, adaptColor(l.color, theme));
      this.cls.set(name, {
        ann: CREO_ANNOTATION_LAYER.test(name),
        geo: CREO_GEOMETRY_LAYER.test(name),
        zero: /^0$/.test(name)
      });
    }
  }

  visible(e: Entity): boolean {
    if (this.visibleAll) return true;
    return this.vis.get(String(e.layer)) !== false;
  }

  inkOf(e: Entity, theme: Theme, fallback: string): string {
    if (theme === 'light') {
      const paper = (e as Entity & { paperColor?: string }).paperColor;
      if (paper) return paper;
    }
    if (e.color) return adaptColor(e.color, theme);
    return this.ink.get(String(e.layer)) || adaptColor(fallback, theme);
  }
}

export interface SettleStats { buildMs: number; strokeMs: number; textMs: number; textRuns: number }

/* 按（墨色, 笔宽）一条路径，代替每实体一次 stroke()。 */
export function drawSettledEntities(f: SettleFrame, layers: FrameLayers): SettleStats {
  interface Batch { color: string; width: number; path: Path2D }
  const batches = new Map<string, Batch>();
  let textSpent = 0;
  let textRuns = 0;
  layers.build(f.doc, f.theme);
  const buildStart = performance.now();
  for (const e of f.doc.entities) {
    if (!layers.visible(e)) continue;
    const ole = (e as Entity & { ole?: string }).ole;
    const clip = (e as Entity & { clip?: unknown }).clip;
    const filled = e.type === 'polyline' && e.filled;
    if (e.type === 'text' || ole || clip || filled) {
      /* 文字是不随像素缩放的那部分 —— 每个 run 都设字体、量墨水 —— 所以 settled 帧
       * 单独报告字形对线稿的花费 */
      if (e.type === 'text') {
        const t0 = performance.now();
        drawEntity(f, e, f.selection.has(e.id) ? SELECT_INK : layers.inkOf(e, f.theme, f.doc.layerColor(e)), false, false);
        textSpent += performance.now() - t0;
        textRuns++;
      } else {
        drawEntity(f, e, f.selection.has(e.id) ? SELECT_INK : layers.inkOf(e, f.theme, f.doc.layerColor(e)), false, false);
      }
      continue;
    }
    const color = f.selection.has(e.id) ? SELECT_INK : layers.inkOf(e, f.theme, f.doc.layerColor(e));
    const width = cssPen(e, f.pen);
    const key = `${color}|${width.toFixed(3)}`;
    let batch = batches.get(key);
    if (!batch) { batch = { color, width, path: new Path2D() }; batches.set(key, batch); }
    appendEntityPathInto(batch.path, e, f);
  }
  const buildMs = performance.now() - buildStart;
  for (const b of batches.values()) {
    f.ctx.strokeStyle = b.color;
    f.ctx.lineWidth = b.width;
    f.ctx.stroke(b.path);
  }
  return { buildMs, strokeMs: performance.now() - buildStart - buildMs, textMs: textSpent, textRuns };
}

/* 单实体路径追加（复用 fast-paths 的快速追加，吸附开关取帧上下文）。 */
function appendEntityPathInto(path: Path2D, e: Entity, f: SettleFrame): void {
  appendEntityPath(path, e, { map: f.map, dpr: f.dpr, axisSnap: f.axisSnap, pen: f.pen });
}

/** 一个实体的绘制（含 OLE 与裁剪矩形）。 */
export function drawEntity(f: SettleFrame, e: Entity, color: string, dashed = false, fast = false): void {
  let clipped = false;
  const clip = (e as Entity & { clip?: { x1: number; y1: number; x2: number; y2: number } }).clip;
  if (clip) {
    const pts = [
      f.map.w2s({ x: clip.x1, y: clip.y1 }), f.map.w2s({ x: clip.x2, y: clip.y1 }),
      f.map.w2s({ x: clip.x2, y: clip.y2 }), f.map.w2s({ x: clip.x1, y: clip.y2 })
    ];
    f.ctx.save();
    f.ctx.beginPath();
    f.ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) f.ctx.lineTo(pts[i].x, pts[i].y);
    f.ctx.closePath();
    f.ctx.clip();
    clipped = true;
  }
  if (drawOlePicture(e, f.map, f.requestDraw, f.ctx)) { if (clipped) f.ctx.restore(); return; }
  drawEntityRaw(f, e, color, dashed, fast);
  if (clipped) f.ctx.restore();
}

/* 只有未旋转的矢量线稿被吸附：旋转视图把每条轴边变成斜边，弧/圆没有轴边可吸。
 * ?nosnap=1（或半像素开关）关掉它，以便与调准过的参照图做像素级对比。 */
export function axisSnapOn(axisSnap: boolean, map: ViewMapper, e: Entity): boolean {
  return axisSnap && map.view.rot === 0
    && (e.type === 'line' || e.type === 'rect' || e.type === 'polyline');
}

export function drawEntityRaw(f: SettleFrame, e: Entity, color: string, dashed = false, fast = false): void {
  if (e.type === 'text') { if (!fast) drawText(e, color, f.text); return; }
  const ctx = f.ctx;
  ctx.save();
  ctx.strokeStyle = color;
  /* 每实体的笔宽：OrCAD 图框的外框比行分隔线印得重，没有这个每条线都一样粗。'hair'
   * 要求观察器能画的最细的笔（一设备像素）：打印的图框是实心一像素，默认笔下同一个
   * 框出两像素。 */
  const devW = devPenFor(e, f.pen);
  ctx.lineWidth = devW / (f.dpr || 1);
  if (dashed) ctx.setLineDash([6, 4]);
  ctx.beginPath();
  const snap = axisSnapOn(f.axisSnap, f.map, e);
  for (const seg of sample(e)) {
    if (!seg.pts.length) continue;
    const screen = seg.pts.map((p) => f.map.w2s(p));
    const pts = snap ? snapAxis(screen, seg.closed, devW, f.dpr) : screen;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    if (seg.closed && pts.length > 2) ctx.closePath();
  }
  if (e.type === 'polyline' && e.filled) {
    if (e.holes && e.holes.length) {
      for (const hole of e.holes) {
        if (!hole.length) continue;
        const screen = hole.map((p) => f.map.w2s(p));
        const pts = snap ? snapAxis(screen, true, devW, f.dpr) : screen;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
      }
    }
    ctx.fillStyle = color;
    ctx.fill('evenodd');
  }
  ctx.stroke();
  ctx.restore();
}
