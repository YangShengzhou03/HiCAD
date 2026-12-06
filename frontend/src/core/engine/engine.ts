/* ViewerEngine：Canvas 2D 渲染内核。以 src/web/app.ts 的 HEAD 行为为基准移植：
 * 主渲染循环（still frame 三档：blit / 扁平路径或烘焙栅格 / settled 实体）、渲染预算的
 * 自测量与逐级降级、settleDpr 的整设备像素栅格、对比度强化（harden）、半像素吸附、
 * 平滑缩放与叠加层。引擎持有 canvas、doc 引用与普通对象状态；Vue 侧经 setDoc 等方法
 * 注入，绝不把响应式对象塞进引擎。 */

import { Doc } from '@shared/core';
import type { BBox, Entity, Pt, SnapPoint } from '@shared/core';
import {
  MAX_SCALE, MIN_SCALE, fitViewOf, gridStep, inferUnitMm, pannedView,
  rotatedView, scaleAt100, stepZoomOnce, viewMapper, wheelZoomTarget,
  zoomAnimAt, clampView, DEFAULT_FIT_PAD
} from '../coords';
import type { View, ZoomAnim } from '../coords';
import { isCreoDrawing, creoPenSheet, SELECT_INK } from './pen';
import type { PenContext, Theme } from './pen';
import { buildFastPaths, FAST_DRAW_MS } from './fast-paths';
import type { FastPath } from './fast-paths';
import { drawGestureRaster, drawStill, RASTER_MS, RASTER_SETTLE_MS, sameViewStill, usableStill } from './gesture';
import type { GestureRaster, StillCurrent, StillFrame } from './gesture';
import { drawEntity, FrameLayers } from './settle';
import { drawGrid, drawMeasureMarks, drawSelectionBox, drawSnap, oleCount } from './overlay';
import type { SelectionBox } from './overlay';
import type { MeasureInfo, MeasureMark } from '../metrics';
import {
  benchOf, captureStillOf, drawFastEntitiesOf, drawMeasureOverlayOf, drawSettledOf,
  finishFrameOf, hardenFrameOf, rasterHostOf, settleFrameOf, statsOf
} from './tiers';

export interface EngineStats { [key: string]: unknown }

export interface EngineOptions {
  /** 适合留下的边距（?fitpad=，默认 8 px）。 */
  fitPad?: number;
  /** 对比度强化强度（?harden=，默认 1.4；0 关闭）。 */
  harden?: number;
  /** DWG/DXF 文字的补墨笔（?textpen=，默认 0.2）。 */
  textPen?: number;
  /** maxW 宽度钳制开关（?maxw=0 关闭，默认开）。 */
  maxwOn?: boolean;
  /** 强制栅格比例（?raster=N）。 */
  forcedRaster?: number;
  /** 帧耗时日志（?debug=1）。 */
  debug?: boolean;
  /** 关闭半像素吸附（?nosnap=1）。 */
  nosnap?: boolean;
  /** 设备像素比取值（默认 window.devicePixelRatio；测试注入）。 */
  devicePixelRatio?: () => number;
}

/** 渲染预算常量（与 app.ts 一致）。 */
const RASTER_BUDGET_PX = 24e6;
const INTERACT_MS = 220;

export class ViewerEngine {
  /* ---- 注入的引用 ---- */
  doc: Doc = new Doc();
  /* 以下字段为 engine-internal：tiers.ts 的每帧渲染档会读写它们，Vue 侧不应触碰。 */
  canvas: HTMLCanvasElement | null = null;
  ctx: CanvasRenderingContext2D | null = null;
  opts: Required<Pick<EngineOptions, 'fitPad' | 'harden' | 'textPen' | 'maxwOn' | 'forcedRaster' | 'debug' | 'nosnap'>> & { devicePixelRatio: () => number };

  /* ---- 引擎私有普通对象状态 ---- */
  view: View = { x: 0, y: 0, scale: 2, rot: 0 };
  cw = 1;
  ch = 1;
  dpr = 1;
  theme: Theme = 'dark';
  settings = { grid: false, snap: true };
  axisSnap = true;
  geoBold = true;
  textNudge: Pt = { x: 0, y: 0 };
  unitMm = 1;
  selection = new Set<string>();
  snap: SnapPoint | null = null;
  cursor: Pt | null = null;
  selectionBox: SelectionBox | null = null;
  preview: Entity[] = [];
  measureMarks: MeasureMark[] = [];
  measurePoints: Pt[] = [];
  measureHit: string | null = null;
  measureInfo: MeasureInfo | null = null;
  fitMode = true;
  /* 状态栏/会话用：由 store 同步（引擎只读）。 */
  pageIndex = 0;
  pageCount = 0;

  private interacting = false;
  private interactTimer = 0;
  private needDraw = true;
  private zoom: ZoomAnim | null = null;
  private zoomLastAt = 0;
  private panStart: View | null = null;
  refined = false;
  refineTimer = 0;
  still: StillFrame | null = null;
  stillCanvas: HTMLCanvasElement | null = null;
  baseEpoch = 0;
  fastPaths: FastPath[] | null = null;
  fastBuildMs = 0;
  gestureRaster: GestureRaster | null = null;
  hardenScratch: HTMLCanvasElement | null = null;
  layers = new FrameLayers();
  private extentsCache: BBox | null | undefined = undefined;
  sheetExtent: BBox | null = null;
  private creoCache: { doc: Doc; creo: boolean } | null = null;
  private rafId = 0;
  private lastFrameAt = 0;
  private resizeTimer = 0;

  /* ---- 渲染预算（自测量）与计数器（engine-internal，stats/bench 读取） ---- */
  fullDrawMs = 0;
  movingFullMs = 0;
  movingFastMs = 0;
  forceLod = false;
  private forceRaster = false;
  private slowMoveFrames = 0;
  fastFrames = 0;
  fullFrames = 0;
  rasterFrames = 0;
  rasterBakes = 0;
  lastDrawMs = 0;
  lastQuickMs = 0;
  lastBuildMs = 0;
  lastStrokeMs = 0;
  lastTextMs = 0;
  lastTextRuns = 0;
  drawLog: { ms: number; fast: boolean }[] = [];
  openMark = 0;
  openConvertMs = 0;
  lastOpen: { name: string; convertMs: number; drawMs: number; totalMs: number; entities: number } | null = null;

  constructor(doc?: Doc, opts: EngineOptions = {}) {
    if (doc) this.doc = doc;
    this.opts = {
      fitPad: opts.fitPad ?? DEFAULT_FIT_PAD,
      harden: opts.harden ?? 1.4,
      textPen: opts.textPen ?? 0.2,
      maxwOn: opts.maxwOn ?? true,
      forcedRaster: opts.forcedRaster ?? 0,
      debug: opts.debug ?? false,
      nosnap: opts.nosnap ?? false,
      devicePixelRatio: opts.devicePixelRatio ?? (() => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))
    };
    this.axisSnap = !this.opts.nosnap;
  }

  /* ---------------- 生命周期 ---------------- */

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.resize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight));
    this.loop();
  }

  detach(): void {
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    if (this.refineTimer) { clearTimeout(this.refineTimer); this.refineTimer = 0; }
    if (this.interactTimer) { clearTimeout(this.interactTimer); this.interactTimer = 0; }
    if (this.resizeTimer) { clearTimeout(this.resizeTimer); this.resizeTimer = 0; }
    this.canvas = null;
    this.ctx = null;
  }

  /** 窗口尺寸变化（ResizeObserver 去抖后调用）：落地为一个 settled 帧。 */
  resize(cw: number, ch: number): void {
    if (cw < 8 || ch < 8) return;
    this.cw = Math.max(1, cw);
    this.ch = Math.max(1, ch);
    this.refined = true;
    this.dpr = this.settleDpr();
    const w = Math.floor(this.cw * this.dpr), h = Math.floor(this.ch * this.dpr);
    if (this.canvas && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.fitMode) this.fitView();
    this.draw();
  }

  requestDraw(): void { this.needDraw = true; }

  /** 落地帧的栅格分辨率：整设备像素（分数 DPI 向上取整），两帧不超出 GPU 预算。 */
  settleDpr(): number {
    const forced = this.opts.forcedRaster;
    if (Number.isFinite(forced) && forced > 0) return Math.min(3, forced);
    const dev = this.opts.devicePixelRatio();
    let d = Math.abs(dev - Math.round(dev)) < 0.01 ? Math.round(dev) : Math.ceil(dev);
    while (d > 1 && this.cw * this.ch * d * d > RASTER_BUDGET_PX) d--;
    return Math.max(1, d);
  }

  /* ---------------- 文档 / 主题 / 选择 ---------------- */

  setDoc(doc: Doc): void {
    this.doc = doc;
    this.extentsCache = undefined;
    this.creoCache = null;
    this.bumpBase();
    this.resetDrawBudget();
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.bumpBase();
    this.requestDraw();
  }

  setSelection(ids: Iterable<string>): void {
    this.selection = new Set(ids);
    this.bumpBase();
    this.requestDraw();
  }

  /** 基底画面代次：文档、图层颜色/可见性、主题、选择高亮变化时 bump —— still 失效。 */
  bumpBase(): void { this.baseEpoch++; }

  /* ---------------- 视图操作 ---------------- */

  fitView(): void {
    /* 从不缩进坍缩的窗口：图纸就是这样落到 0.001 下限的 */
    if (this.cw < 8 || this.ch < 8) return;
    const b = this.docExtents();
    this.view = fitViewOf(b, this.cw, this.ch, this.view.rot || 0, this.opts.fitPad);
    this.zoom = null;
    /* 适合是一个模式，不是一次性动作：用户缩放前，窗口变了图纸继续铺满窗口 */
    this.fitMode = true;
  }

  /** 100% 纸张比例：图纸按真实尺寸上屏（96 dpi 基准）。 */
  viewAt100(): void {
    const b = this.docExtents();
    const rot = this.view.rot || 0;
    this.zoom = null;
    this.fitMode = false;
    const scale = scaleAt100(this.unitMm);
    this.view = b
      ? { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2, scale, rot }
      : { x: 0, y: 0, scale, rot };
  }

  /** 滚轮缩放：缺口只移动待定目标，锚定光标下的世界点。 */
  zoomAt(s: Pt, deltaY: number, deltaMode = 0): void {
    const base = this.zoom ? this.zoom.to : this.view.scale;
    const target = wheelZoomTarget(base, deltaY, deltaMode, this.ch);
    this.fitMode = false;
    this.zoom = zoomAnimAt(s, viewMapper(this.view, this.cw, this.ch).s2w(s), target);
    this.requestDraw();
  }

  beginPan(): void {
    this.panStart = { ...this.view };
    this.fitMode = false;
  }

  movePan(dx: number, dy: number): void {
    if (!this.panStart) return;
    this.view = pannedView(this.panStart, dx, dy);
    this.markInteracting();
  }

  endPan(): void { this.panStart = null; }

  /** 手势结束的立即 settle（app.ts pointerup 的行为）：不等 220 ms 的静默期。 */
  endInteraction(): void {
    this.interacting = false;
    if (this.interactTimer) { window.clearTimeout(this.interactTimer); this.interactTimer = 0; }
    this.requestDraw();
  }

  /** 旋转按钮：旋转后重新适合。 */
  rotate(deltaDeg: number): void {
    this.view = rotatedView(this.view, deltaDeg);
    this.fitView();
    this.requestDraw();
  }

  /** 恢复记忆视图（会话恢复）：记忆视图赢过自动适合。 */
  applyView(view: View): void {
    this.view = clampView(view);
    this.fitMode = false;
    this.requestDraw();
  }

  /** 打开耗时标记：draw() 在第一个 settled 帧后填 lastOpen（smooth-probe 读取）。 */
  markOpenStart(): void {
    this.openMark = performance.now();
    this.openConvertMs = 0;
  }

  markOpenConverted(): void {
    if (this.openMark) this.openConvertMs = performance.now() - this.openMark;
  }

  /* ---------------- 预算与手势状态 ---------------- */

  markInteracting(): void {
    this.interacting = true;
    /* 手势期间是快速栅格画面，直到 refine 一遍 */
    this.refined = false;
    if (this.refineTimer) { clearTimeout(this.refineTimer); this.refineTimer = 0; }
    if (this.interactTimer) clearTimeout(this.interactTimer);
    this.interactTimer = window.setTimeout(() => {
      this.interacting = false;
      this.interactTimer = 0;
      this.requestDraw();
    }, INTERACT_MS);
  }

  isInteracting(): boolean { return this.interacting || !!this.zoom; }

  /** 换了一张图纸（或图页）：重测渲染预算。 */
  resetDrawBudget(): void {
    this.fullDrawMs = 0;
    this.movingFullMs = 0;
    this.movingFastMs = 0;
    this.forceLod = false;
    this.forceRaster = false;
    this.slowMoveFrames = 0;
    this.fastPaths = null;
    this.gestureRaster = null;
  }

  docExtents(): BBox | null {
    if (this.extentsCache === undefined) this.extentsCache = this.doc.extents();
    return this.extentsCache;
  }

  invalidateExtents(): void { this.extentsCache = undefined; }

  drawingIsCreo(): boolean {
    if (this.creoCache && this.creoCache.doc === this.doc) return this.creoCache.creo;
    const creo = creoPenSheet(this.doc);
    this.creoCache = { doc: this.doc, creo };
    return creo;
  }

  penCtx(): PenContext {
    return { doc: this.doc, dpr: this.dpr, geoBold: this.geoBold, extent: this.sheetExtent, creo: this.drawingIsCreo() };
  }

  /** 图上已就绪的 OLE 位图数（0 = 没有粘贴图片，跳过相关绘制）。 */
  hasOle(): boolean { return oleCount() > 0; }

  /* ---------------- 主渲染循环 ---------------- */

  private loop(): void {
    this.rafId = requestAnimationFrame(() => {
      const now = performance.now();
      const dt = this.lastFrameAt ? now - this.lastFrameAt : 0;
      this.lastFrameAt = now;
      const zooming = this.stepZoom();
      const moving = this.interacting || zooming;
      if (this.needDraw || zooming) { this.needDraw = false; this.draw(); }
      /* 逐级降级按用户实际拿到的帧裁决：settled 帧太慢 → 下个手势从扁平路径起步；
       * 帧间隔持续错过 60 Hz → 栅格化器跟不上，落到烘焙位图。 */
      if (dt > 24) this.slowMoveFrames++; else this.slowMoveFrames = 0;
      if (!moving) {
        if (this.lastDrawMs > 24) this.forceLod = true;
      } else if (this.slowMoveFrames >= 2) {
        this.slowMoveFrames = 0;
        if (!this.forceLod) this.forceLod = true;
        else this.forceRaster = true;
      }
      this.loop();
    });
  }

  /** 步进平滑缩放；落定后保持移动帧，让连发继续，静默片刻再 settle。 */
  private stepZoom(): boolean {
    const z = this.zoom;
    if (!z) return false;
    const now = performance.now();
    const { view, done } = stepZoomOnce(z, this.view, this.cw, this.ch, now, this.zoomLastAt);
    this.zoomLastAt = now;
    this.view = view;
    if (done) {
      this.zoom = null;
      this.zoomLastAt = 0;
      this.markInteracting();
    }
    return true;
  }

  private setDrawScale(target: number): void {
    const w = Math.floor(this.cw * target), h = Math.floor(this.ch * target);
    if (target === this.dpr && this.canvas && this.canvas.width === w && this.canvas.height === h) return;
    this.dpr = target;
    if (this.canvas) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  ensureFastPaths(): FastPath[] {
    if (!this.fastPaths) {
      const started = performance.now();
      this.fastPaths = buildFastPaths({ doc: this.doc, theme: this.theme, selection: this.selection });
      this.fastBuildMs = performance.now() - started;
    }
    return this.fastPaths;
  }

  /** 一帧的绘制：blit still → 扁平路径/烘焙栅格 → settled 实体 → harden → 捕获 → 叠加层。 */
  draw(): void {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;
    const startedAt = performance.now();
    const map = viewMapper(this.view, this.cw, this.ch);
    const moving = this.interacting || !!this.zoom;
    /* 手势与其结束的瞬间跑在便宜的 1x 栅格上；超采样随 130 ms 后的 refine pass 到来。 */
    const targetDpr = moving || !this.refined ? 1 : this.settleDpr();
    const cur: StillCurrent = { doc: this.doc, cw: this.cw, ch: this.ch, epoch: this.baseEpoch, view: this.view };
    const stillFrame = moving ? usableStill(this.still, cur) : sameViewStill(this.still, cur, targetDpr);
    this.setDrawScale(targetDpr);
    const { dpr, cw, ch } = this;
    const blitted = stillFrame ? drawStill({ ctx, frame: stillFrame, cur, cw, ch, dpr, theme: this.theme }) : false;
    if (!blitted) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = this.theme === 'light' ? '#ffffff' : '#000000';
      ctx.fillRect(0, 0, cw, ch);
      const lod = moving && (this.forceLod || this.fullDrawMs > FAST_DRAW_MS);
      /* OrCAD 图纸是一页印刷品：白纸、固定图框，背后的构造网格只会添噪。DWG/DXF 仍有网格。 */
      const printSheet = /\.ds[na]$/i.test(this.doc.name || '');
      if (lod) {
        this.fastFrames++;
        if (this.forceRaster || this.movingFastMs > RASTER_MS || this.fullDrawMs > RASTER_SETTLE_MS) {
          const r = drawGestureRaster(rasterHostOf(this, ctx, map, dpr), this.gestureRaster);
          this.gestureRaster = r.raster;
          if (r.drawn) this.rasterFrames++;
          if (this.settings.grid && !printSheet) drawGrid(ctx, map, gridStep(this.view.scale), this.theme);
        } else {
          const fastStart = performance.now();
          drawFastEntitiesOf(this, ctx, map, dpr);
          const spent = performance.now() - fastStart;
          this.movingFastMs = this.movingFastMs ? this.movingFastMs * 0.6 + spent * 0.4 : spent;
        }
      } else {
        this.fullFrames++;
        /* settled 画面：同时丢掉扁平路径与烘焙栅格，下一个手势从当前文档重建 */
        if (!moving) { this.fastPaths = null; this.gestureRaster = null; }
        /* 图纸范围告诉 penWidth 哪条线是图框（横跨整图）、哪条是几何 */
        this.sheetExtent = this.docExtents();
        if (this.settings.grid && !printSheet) drawGrid(ctx, map, gridStep(this.view.scale), this.theme);
        drawSettledOf(this, settleFrameOf(this, ctx, map, dpr));
      }
      /* settled 帧做一次对比度强化 pass；移动帧不动（它只是一次 blit） */
      if (!moving) hardenFrameOf(this);
      /* 下一个手势拖动的画面，在叠加标记之前捕获 */
      captureStillOf(this);
    }
    /* 叠加层从不进入捕获画面：画在 Whatever 帧之上，标记在平移中保持精确位置 */
    const sf = settleFrameOf(this, ctx, map, dpr);
    for (const e of this.preview) drawEntity(sf, e, '#ffb066', true);
    drawMeasureOverlayOf(this, ctx, map, sf);
    drawMeasureMarks(ctx, map, this.measureMarks);
    drawSnap(ctx, map, this.snap);
    drawSelectionBox(ctx, this.selectionBox);
    if (this.opts.debug) {
      this.drawLog.push({ ms: Math.round((performance.now() - startedAt) * 10) / 10, fast: blitted || moving });
      if (this.drawLog.length > 60) this.drawLog.shift();
    }
    finishFrameOf(this, startedAt, moving);
  }

  /* ---------------- 诊断 ---------------- */

  /** HiCADDebug.stats() 的形状（tools/*.mjs 依赖）。pages/page 由 store 同步。 */
  stats(): EngineStats { return statsOf(this); }

  /** 一份可重复的 settled 帧测量（tools/render-probe.mjs）：先丢缓存画面，量真实渲染。 */
  bench(times = 5): number[] { return benchOf(this, times); }

  /* 载入完成后由 store 调用：图纸尺寸告诉状态栏单位（mm/cm/inch）。 */
  inferUnit(): number {
    this.unitMm = inferUnitMm(this.docExtents());
    return this.unitMm;
  }
}

/* MIN_SCALE/MAX_SCALE 经由 coords 的缩放函数使用；SELECT_INK 供 Vue 侧共用。 */
export { MAX_SCALE, MIN_SCALE, SELECT_INK, isCreoDrawing };
