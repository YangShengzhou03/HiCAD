/* 手势期间拖动的画面：still frame（上一帧连同其视图的副本）与烘焙栅格。
 *
 * still 是上一帧连同画它时的视图的拷贝。绘制它是一次 drawImage，带着那个视图的变换与
 * 当前变换的复合 —— 所以平移的一帧无论图纸多少实体都只花几毫秒。
 *
 * 烘焙栅格是第二级：扁平线稿本身的位图，为扁平 stroke 自己也太贵（4 万实体图纸：一次
 * Path2D stroke 约 80 ms 的路径细分，JavaScript 多便宜都没用）的图纸准备。栅格在手势
 * 开始时烘焙一次，之后带帧间增量变换 blit；缩放漂移到位图明显变软时重焙，手势一落定
 * 即丢弃。自 app.ts 1570-1877 段移植。 */

import type { Doc } from '@shared/core';
import type { View } from '../coords';
import type { FastPath } from './fast-paths';
import type { Theme } from './pen';

/* ---------------- still frame ---------------- */

export interface StillFrame {
  canvas: HTMLCanvasElement;
  dpr: number;
  view: View;
  cw: number;
  ch: number;
  doc: Doc;
  epoch: number;
}

export interface StillHost {
  /** 刚画完的画布（捕获源）。 */
  canvas: HTMLCanvasElement;
  dpr: number;
  view: View;
  cw: number;
  ch: number;
  doc: Doc;
  /** 基底画面代次：文档/图层颜色/主题/选择高亮变了就要 bump。 */
  epoch: number;
  /** 上一帧的暂存画布（复用，避免每次手势分配）。 */
  scratch: HTMLCanvasElement | null;
}

export function captureStill(host: StillHost): { frame: StillFrame; scratch: HTMLCanvasElement } | null {
  const { dpr } = host;
  if (!(host.cw > 1) || !(host.ch > 1) || !(dpr > 0) || !host.canvas.width) return null;
  const next = host.scratch ?? document.createElement('canvas');
  if (next.width !== host.canvas.width || next.height !== host.canvas.height) {
    next.width = host.canvas.width;
    next.height = host.canvas.height;
  }
  const g = next.getContext('2d');
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, next.width, next.height);
  g.drawImage(host.canvas, 0, 0);
  return {
    scratch: next,
    frame: {
      canvas: next, dpr,
      view: { x: host.view.x, y: host.view.y, scale: host.view.scale, rot: host.view.rot },
      cw: host.cw, ch: host.ch, doc: host.doc, epoch: host.epoch
    }
  };
}

export interface StillCurrent {
  doc: Doc;
  cw: number;
  ch: number;
  epoch: number;
  view: View;
}

/** 捕获的画面还是当前视图的公平渲染吗？同一张图、同尺寸与转角，缩放在栅格缩放尚不
 * 明显发软的范围内。 */
export function usableStill(s: StillFrame | null, cur: StillCurrent): StillFrame | null {
  if (!s) return null;
  if (s.doc !== cur.doc || s.cw !== cur.cw || s.ch !== cur.ch) return null;
  if (s.epoch !== cur.epoch) return null;
  if (Math.abs(s.view.rot - cur.view.rot) > 1e-6) return null;
  const k = cur.view.scale / s.view.scale;
  if (!(k > 0.45 && k < 2.2)) return null;
  return s;
}

/** 同一帧、同一视图与栅格比例：复用是精确的（1:1 blit），这让选择框、测量标记或工具
 * 预览的一帧在一百毫秒的图纸上不花钱。 */
export function sameViewStill(s: StillFrame | null, cur: StillCurrent, dpr: number): StillFrame | null {
  if (!s) return null;
  if (s.doc !== cur.doc || s.cw !== cur.cw || s.ch !== cur.ch) return null;
  if (s.epoch !== cur.epoch) return null;
  if (Math.abs(s.dpr - dpr) > 1e-6) return null;
  const v = cur.view;
  if (Math.abs(s.view.x - v.x) > 1e-9 || Math.abs(s.view.y - v.y) > 1e-9
    || Math.abs(s.view.scale - v.scale) > 1e-9 || Math.abs(s.view.rot - v.rot) > 1e-9) return null;
  return s;
}

/** currentScreen = M * oldScreen + t，由两个视图的 w2s 矩阵复合而来。 */
export function stillTransform(s: StillFrame, cur: StillCurrent, cw: number, ch: number): { a: number; b: number; c: number; d: number; e: number; f: number } | null {
  const aff = (view: View): number[] => {
    const k = view.scale, co = Math.cos(view.rot), si = Math.sin(view.rot);
    /* x = k*co*px + k*si*py + (cw/2 - k*co*vx - k*si*vy)
     * y = k*si*px - k*co*py + (ch/2 - k*si*vx + k*co*vy) */
    return [
      k * co, k * si, cw / 2 - k * co * view.x - k * si * view.y,
      k * si, -k * co, ch / 2 - k * si * view.x + k * co * view.y
    ];
  };
  const A = aff(s.view), B = aff(cur.view);
  const det = A[0] * A[4] - A[1] * A[3];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const ia = A[4] / det, ib = -A[1] / det, ic = -A[3] / det, id = A[0] / det;
  const ie = -(ia * A[2] + ib * A[5]);
  const iff = -(ic * A[2] + id * A[5]);
  /* screen_new = B(A^-1(旧帧的设备像素)) */
  return {
    a: B[0] * ia + B[1] * ic,
    b: B[0] * ib + B[1] * id,
    c: B[3] * ia + B[4] * ic,
    d: B[3] * ib + B[4] * id,
    e: B[2] + B[0] * ie + B[1] * iff,
    f: B[5] + B[3] * ie + B[4] * iff
  };
}

export interface DrawStillArgs {
  ctx: CanvasRenderingContext2D;
  frame: StillFrame;
  cur: StillCurrent;
  cw: number;
  ch: number;
  dpr: number;
  theme: Theme;
}

/** 把捕获帧按复合变换画上。返回 false 表示矩阵退化（调用方退回整帧重画）。 */
export function drawStill(args: DrawStillArgs): boolean {
  const m = stillTransform(args.frame, args.cur, args.cw, args.ch);
  if (!m) return false;
  const { ctx, frame } = args;
  const { dpr } = args;
  /* 捕获画面在旧帧的栅格像素里（每 CSS px 一 s.dpr）：矩阵线性部分除以它，再乘当前帧
   * 的栅格比例 */
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  /* 缩小或平移会让画布一部分落在画面之外：那部分是纸 */
  ctx.fillStyle = args.theme === 'light' ? '#ffffff' : '#000000';
  ctx.fillRect(0, 0, args.cw, args.ch);
  ctx.setTransform(
    dpr * m.a / frame.dpr, dpr * m.b / frame.dpr,
    dpr * m.c / frame.dpr, dpr * m.d / frame.dpr,
    dpr * m.e, dpr * m.f
  );
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(frame.canvas, 0, 0);
  ctx.restore();
  return true;
}

/* ---------------- 手势栅格 ---------------- */

export interface GestureRaster {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  scale: number;
  rot: number;
  cw: number;
  ch: number;
}

export interface RasterHost {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  view: View;
  cw: number;
  ch: number;
  theme: Theme;
  /** cssPenUniform() 的值：扁平路径按颜色分组，整张图一支笔。 */
  penCss: number;
  /** fastPaths 未就绪时构建（引擎记录 fastBuildMs）。 */
  ensureFastPaths(): FastPath[];
  /** 粘贴的 OLE 位图画进烘焙画面（以 1x 画布坐标）。 */
  hasOle: boolean;
  drawOle(target: CanvasRenderingContext2D): void;
  /** 复用的烘焙画布（避免每次手势分配）。 */
  scratch: HTMLCanvasElement | null;
}

/** 烘焙扁平线稿的位图。 */
export function bakeGestureRaster(host: RasterHost): { raster: GestureRaster; canvas: HTMLCanvasElement } {
  const { cw, ch, dpr } = host;
  const canvasEl = host.scratch ?? document.createElement('canvas');
  canvasEl.width = Math.max(1, Math.floor(cw * dpr));
  canvasEl.height = Math.max(1, Math.floor(ch * dpr));
  const g = canvasEl.getContext('2d')!;
  const fastPaths = host.ensureFastPaths();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = host.theme === 'light' ? '#ffffff' : '#000000';
  g.fillRect(0, 0, canvasEl.width, canvasEl.height);
  const s = host.view.scale, co = Math.cos(host.view.rot), si = Math.sin(host.view.rot);
  const vx = host.view.x, vy = host.view.y;
  g.setTransform(
    dpr * s * co, dpr * s * si, dpr * s * si, dpr * -s * co,
    dpr * (cw / 2 - s * co * vx - s * si * vy), dpr * (ch / 2 - s * si * vx + s * co * vy)
  );
  g.lineWidth = host.penCss / s;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const { color, path } of fastPaths) { g.strokeStyle = color; g.stroke(path); }
  /* 粘贴的图片属于烘焙画面：数量少，图纸移动时也不想每帧画一次 */
  if (host.hasOle) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    host.drawOle(g);
  }
  return {
    canvas: canvasEl,
    raster: { canvas: canvasEl, x: vx, y: vy, scale: s, rot: host.view.rot, cw, ch }
  };
}

/** 画手势栅格。位图在缩放漂移约 35% 以上或视图转动时过期 —— 软一拍的位图好过手势中途
 * 100 ms 的重焙，只有真正的缩小或大幅漂移才强制新焙。返回（可能重焙后的）栅格与是否
 * 真的画了。 */
export function drawGestureRaster(host: RasterHost, raster: GestureRaster | null): { raster: GestureRaster; drawn: boolean } {
  let current = raster;
  if (!current) {
    const baked = bakeGestureRaster(host);
    return { raster: baked.raster, drawn: true };
  }
  const k = host.view.scale / current.scale;
  const dth = host.view.rot - current.rot;
  if (k > 2.0 || k < 1 / 2.0 || Math.abs(dth) > 0.09) {
    const baked = bakeGestureRaster(host);
    return { raster: baked.raster, drawn: true };
  }
  const co = Math.cos(dth), si = Math.sin(dth);
  const a = k * co, b = k * si, c = -k * si, d = k * co;
  /* 栅格烘焙时环绕的世界点的当前屏幕位置（w2s 应用于 r.x/r.y） */
  const ddx = (current.x - host.view.x) * host.view.scale;
  const ddy = (host.view.y - current.y) * host.view.scale;
  const co0 = Math.cos(host.view.rot), si0 = Math.sin(host.view.rot);
  const p = {
    x: host.cw / 2 + ddx * co0 - ddy * si0,
    y: host.ch / 2 + ddx * si0 + ddy * co0
  };
  const e = p.x - (a * (current.cw / 2) + c * (current.ch / 2));
  const f = p.y - (b * (current.cw / 2) + d * (current.ch / 2));
  host.ctx.save();
  host.ctx.setTransform(a, b, c, d, e, f);
  host.ctx.imageSmoothingEnabled = Math.abs(k - 1) > 0.02;
  host.ctx.drawImage(current.canvas, 0, 0, current.cw, current.ch);
  host.ctx.restore();
  return { raster: current, drawn: true };
}

/** 手势栅格的两档阈值（毫秒）：扁平帧与 settled 帧的预算。 */
export const RASTER_MS = 18;
export const RASTER_SETTLE_MS = 45;
