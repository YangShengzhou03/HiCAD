/* 每帧渲染档的辅助步骤：settled 帧上下文、栅格宿主、扁平路径档、对比度强化、
 * still 捕获、refine 调度、测量叠加与 settled 批量绘制的转接。从 ViewerEngine 拆出
 * 以满足单文件 ≤500 行的约束；引擎状态仍是普通对象字段（engine-internal）。 */

import { dist, fmt } from '@shared/core';
import type { Entity, Pt } from '@shared/core';
import { paperScalePercent } from '../coords';
import type { ViewMapper } from '../coords';
import { cssPenUniform } from './pen';
import { buildFastPaths, warmFastPaths } from './fast-paths';
import { captureStill } from './gesture';
import type { RasterHost } from './gesture';
import { drawEntity, drawSettledEntities } from './settle';
import type { SettleFrame } from './settle';
import { drawMeasureGuide, drawMeasureLabel, drawMeasureMarker, drawOlePicture } from './overlay';
import { getGlyphDebug, getTextDebug, getTextOutlineRuns } from './text';
import type { ViewerEngine } from './engine';
import { i18n } from '../../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

const REFINE_MS = 130;

/** settled 帧的绘制上下文：引擎每帧构造一次。 */
export function settleFrameOf(e: ViewerEngine, ctx: CanvasRenderingContext2D, map: ViewMapper, dpr: number): SettleFrame {
  return {
    ctx, doc: e.doc, map, dpr, theme: e.theme,
    selection: e.selection,
    sheetExtent: e.sheetExtent,
    axisSnap: e.axisSnap,
    pen: e.penCtx(),
    text: {
      ctx, map, dpr,
      textNudge: e.textNudge,
      docName: e.doc.name,
      creo: e.drawingIsCreo(),
      textPen: e.opts.textPen,
      maxwOn: e.opts.maxwOn
    },
    requestDraw: () => e.requestDraw()
  };
}

/** 手势栅格的宿主：烘焙/重焙所需的全部环境。 */
export function rasterHostOf(e: ViewerEngine, ctx: CanvasRenderingContext2D, map: ViewMapper, dpr: number): RasterHost {
  return {
    ctx, dpr, view: e.view, cw: e.cw, ch: e.ch, theme: e.theme,
    penCss: cssPenUniform(e.penCtx()),
    ensureFastPaths: () => e.ensureFastPaths(),
    hasOle: e.hasOle(),
    drawOle: (target) => {
      for (const ent of e.doc.entities) {
        if ((ent as Entity & { ole?: string }).ole) drawOlePicture(ent, map, () => e.requestDraw(), target);
      }
    },
    scratch: e.gestureRaster?.canvas ?? null
  };
}

/** 扁平路径档：一次 CTM + 每墨色一次 stroke；粘贴图片跟随。 */
export function drawFastEntitiesOf(e: ViewerEngine, ctx: CanvasRenderingContext2D, map: ViewMapper, dpr: number): void {
  const paths = e.ensureFastPaths();
  const { cw, ch } = e;
  const s = e.view.scale, co = map.cos, si = map.sin;
  const vx = e.view.x, vy = e.view.y;
  ctx.save();
  ctx.setTransform(
    dpr * s * co, dpr * s * si, dpr * s * si, dpr * -s * co,
    dpr * (cw / 2 - s * co * vx - s * si * vy), dpr * (ch / 2 - s * si * vx + s * co * vy)
  );
  /* 与 settled 帧同一支笔，除以 CTM 缩放落到同一 CSS 像素宽；拖动路径按颜色分组，
   * 每实体笔宽丢失 —— 与过去拖动时的行为一致 */
  ctx.lineWidth = cssPenUniform(e.penCtx()) / s;
  for (const { color, path } of paths) { ctx.strokeStyle = color; ctx.stroke(path); }
  ctx.restore();
  /* 粘贴的图片跟随图纸；数量少，每个变换都便宜 */
  if (e.hasOle()) {
    for (const ent of e.doc.entities) {
      if ((ent as Entity & { ole?: string }).ole) drawOlePicture(ent, map, () => e.requestDraw());
    }
  }
}

/** 上一帧的对比度强化：半覆盖的边缘像素推向墨或纸，线条在 100% 缩放下读作实线，
 * 与 GDI/PDF 观察器的实线一致；文字先于它绘制，字形边缘得到同样处理。 */
export function hardenFrameOf(e: ViewerEngine): void {
  const canvas = e.canvas;
  const ctx = e.ctx;
  const strength = e.opts.harden;
  if (!(strength > 0) || !ctx || !canvas || !canvas.width || !canvas.height) return;
  const scratch = e.hardenScratch ?? document.createElement('canvas');
  if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
    scratch.width = canvas.width;
    scratch.height = canvas.height;
  }
  const g = scratch.getContext('2d');
  if (!g) return;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'copy';
  g.drawImage(canvas, 0, 0);
  e.hardenScratch = scratch;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'copy';
  ctx.filter = `contrast(${strength})`;
  ctx.drawImage(scratch, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}

/** 捕获下一手势要拖动的画面（叠加标记之前）。 */
export function captureStillOf(e: ViewerEngine): void {
  const out = captureStill({
    canvas: e.canvas!, dpr: e.dpr, view: e.view, cw: e.cw, ch: e.ch,
    doc: e.doc, epoch: e.baseEpoch, scratch: e.stillCanvas
  });
  if (out) {
    e.stillCanvas = out.scratch;
    e.still = out.frame;
  }
}

/** settled 视图的超采样重画：最后一次手势 130 ms 后。1x 屏上无需 refine。 */
export function scheduleRefineOf(e: ViewerEngine): void {
  if (e.refineTimer) return;
  if (e.settleDpr() <= 1) { e.refined = true; return; }
  e.refineTimer = window.setTimeout(() => {
    e.refineTimer = 0;
    e.refined = true;
    e.requestDraw();
  }, REFINE_MS);
}

/** 进行中的测量：命中的实体高亮 + 两点虚线与长度气泡。 */
export function drawMeasureOverlayOf(e: ViewerEngine, ctx: CanvasRenderingContext2D, map: ViewMapper, sf: SettleFrame): void {
  if (e.measureHit) {
    const ent = e.doc.byId(e.measureHit);
    if (ent) drawEntity(sf, ent, '#ffd166');
  }
  const pts = e.measurePoints;
  if (!pts.length) return;
  const a: Pt = map.w2s(pts[0]);
  drawMeasureMarker(ctx, a);
  let b: Pt | null = null;
  if (pts.length > 1) b = map.w2s(pts[1]);
  /* e.cursor 已经是屏幕坐标（usePointerTools 的 screenPt），不能再过一次 w2s ——
   * 二次映射会把虚线端点甩到屏幕外。 */
  else if (e.cursor) b = e.cursor;
  if (!b) return;
  drawMeasureGuide(ctx, a, b);
  drawMeasureMarker(ctx, b);
  if (pts.length > 1) {
    drawMeasureLabel(ctx, t('measure.lenMark', { value: fmt(dist(pts[0], pts[1])) }), (a.x + b.x) / 2, (a.y + b.y) / 2 - 6);
  }
}

/** settled 批量绘制的转接（引擎的 draw 使用），并把分项耗时写回引擎。 */
export function drawSettledOf(e: ViewerEngine, sf: SettleFrame): void {
  const stats = drawSettledEntities(sf, e.layers);
  e.lastBuildMs = stats.buildMs;
  e.lastStrokeMs = stats.strokeMs;
  e.lastTextMs = stats.textMs;
  e.lastTextRuns = stats.textRuns;
}

/** draw() 的尾部：打开耗时结算、settled 帧的预算记账与扁平路径预热、refine 打断。 */
export function finishFrameOf(e: ViewerEngine, startedAt: number, moving: boolean): void {
  e.lastDrawMs = performance.now() - startedAt;
  if (e.openMark && !moving) {
    e.lastOpen = {
      name: e.doc.name,
      convertMs: Math.round(e.openConvertMs),
      drawMs: Math.round(e.lastDrawMs),
      totalMs: Math.round(performance.now() - e.openMark),
      entities: e.doc.entities.length
    };
    e.openMark = 0;
  }
  if (!moving) {
    const spent = performance.now() - startedAt;
    e.fullDrawMs = e.fullDrawMs ? e.fullDrawMs * 0.7 + spent * 0.3 : spent;
    if (!e.refined) e.lastQuickMs = spent;
    /* 快速（1x）帧回答手势；超采样那帧才是眼睛读的。视图静默片刻后画它。 */
    if (!e.refined) scheduleRefineOf(e);
    warmFastPaths({
      ready: !!e.fastPaths,
      busy: e.isInteracting(),
      fullDrawMs: e.fullDrawMs,
      raf: (cb) => requestAnimationFrame(cb),
      build: () => {
        const started = performance.now();
        e.fastPaths = buildFastPaths({ doc: e.doc, theme: e.theme, selection: e.selection });
        e.fastBuildMs = performance.now() - started;
      }
    });
  } else if (e.refineTimer) {
    clearTimeout(e.refineTimer);
    e.refineTimer = 0;
    e.refined = false;
  }
}

/** HiCADDebug.stats() 的形状（tools/*.mjs 依赖）。pages/page 由 store 同步。 */
export function statsOf(e: ViewerEngine): Record<string, unknown> {
  return {
    entities: e.doc.entities.length,
    pages: e.pageCount,
    page: e.pageIndex,
    view: { ...e.view },
    fitMode: e.fitMode,
    fastPaths: e.fastPaths ? e.fastPaths.length : -1,
    fastBuildMs: Math.round(e.fastBuildMs * 10) / 10,
    fastFrames: e.fastFrames,
    fullFrames: e.fullFrames,
    fullDrawMs: Math.round(e.fullDrawMs * 10) / 10,
    movingFullMs: Math.round(e.movingFullMs * 10) / 10,
    forceLod: e.forceLod,
    lastOpen: e.lastOpen,
    movingFastMs: Math.round(e.movingFastMs * 10) / 10,
    rasterFrames: e.rasterFrames,
    rasterBakes: e.rasterBakes,
    textMs: Math.round(e.lastTextMs * 10) / 10,
    textRuns: e.lastTextRuns,
    textOutlines: getTextOutlineRuns(),
    glyphDebug: getGlyphDebug(),
    textDebug: getTextDebug(),
    textPen: e.opts.textPen,
    harden: e.opts.harden,
    docName: e.doc.name,
    buildMs: Math.round(e.lastBuildMs * 10) / 10,
    strokeMs: Math.round(e.lastStrokeMs * 10) / 10,
    rasterDpr: e.dpr,
    refined: e.refined,
    quickDrawMs: Math.round(e.lastQuickMs * 10) / 10,
    drawLog: e.drawLog.slice(),
    unitMm: e.unitMm,
    paperScale: Math.round(paperScalePercent(e.view.scale, e.unitMm))
  };
}

/** 一份可重复的 settled 帧测量（tools/render-probe.mjs）：先丢缓存画面，量真实渲染。 */
export function benchOf(e: ViewerEngine, times = 5): number[] {
  const out: number[] = [];
  e.refined = true;
  for (let i = 0; i < times; i++) {
    e.still = null;
    const t = performance.now();
    e.draw();
    out.push(Math.round((performance.now() - t) * 10) / 10);
  }
  return out;
}
