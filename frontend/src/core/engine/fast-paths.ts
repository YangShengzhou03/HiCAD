/* 扁平化的手势路径：按墨色归组的 Path2D，加上单实体路径的快速追加（含弧线快速路径）。
 *
 * settled 帧过去为每一万个实体各付一次 save/restore、beginPath 与 stroke，这是缩放手势
 * 结尾顿挫的大头。几何在被逐实体吸附（吸附在单实体的边上工作）时就扁平进共享 Path2D，
 * 一帧便只剩几十次 stroke。文字、粘贴位图、填充轮廓、被裁剪的线稿、虚线预览这些需要
 * 自己像素的实体仍走逐实体路径。
 *
 * 弧线快速路径（0a2bf2d）只在这里与 settled 绘制共有：带 centre/radius/angles 元数据的
 * 弧按屏幕尺寸取弦数，从圆弧参数直接采样，而不是走 sample() 的稠密折线。 */

import { sample } from '@shared/core';
import type { Doc, Entity, Pt } from '@shared/core';
import { adaptColor, chordsFor, devPenFor, snapCenter } from './pen';
import type { PenContext, Theme } from './pen';
import { snapAxis } from './axis-snap';
import type { ViewMapper } from '../coords';

export interface FastPath { color: string; path: Path2D }

export interface FastPathsInput {
  doc: Doc;
  theme: Theme;
  selection: Set<string>;
}

/* 扁平副本：每种墨色一条路径，*世界*单位。
 *
 * 视图变化随后只付一次画布变换加每种墨色一次 stroke，而不是每帧走一遍所有实体。
 * 缓存在手势的第一个移动帧构建（settled 绘制清掉它）并被手势余下部分复用；用户平移
 * 缩放时图纸不会变，所以它不会过期。文字留在门外 —— 字形是昂贵的那部分，且图纸扫过
 * 时它们只是噪点 —— 粘贴的 OLE 位图画在顶层，图纸保持原样。 */
export function buildFastPaths(input: FastPathsInput): FastPath[] {
  const vis = new Map<string, boolean>();
  const colors = new Map<string, string>();
  for (const l of input.doc.layers) { vis.set(l.name, l.visible !== false); colors.set(l.name, l.color); }
  const groups = new Map<string, Path2D>();
  for (const e of input.doc.entities) {
    if (vis.get(e.layer) === false) continue;
    if (e.type === 'text') continue;
    const paper = input.theme === 'light' ? (e as Entity & { paperColor?: string }).paperColor : undefined;
    const color = input.selection.has(e.id) ? '#ff9f43'
      : (paper || adaptColor(e.color || colors.get(e.layer) || '#f2f5fa', input.theme));
    let path = groups.get(color);
    if (!path) { path = new Path2D(); groups.set(color, path); }
    for (const seg of sample(e)) {
      if (!seg.pts.length) continue;
      path.moveTo(seg.pts[0].x, seg.pts[0].y);
      for (let i = 1; i < seg.pts.length; i++) path.lineTo(seg.pts[i].x, seg.pts[i].y);
      if (seg.closed && seg.pts.length > 2) path.closePath();
    }
  }
  return [...groups].map(([color, path]) => ({ color, path }));
}

/* 追加路径所需的上下文：本帧的映射、设备像素比、吸附开关与笔上下文。 */
export interface PathCtx {
  /** 本帧的世界→屏幕映射（含 cos/sin，每帧构造一次）。 */
  map: ViewMapper;
  dpr: number;
  /** 半像素吸附开关：state.axisSnap 且视图未旋转（rot === 0）。 */
  axisSnap: boolean;
  /** devPenFor 所需（doc/dpr/geoBold/extent/creo）。 */
  pen: PenContext;
}

/* 把一个实体吸附后的屏幕线稿追加进 path，与单实体渲染器完全一致：同一几何、同一
 * w2s 映射、同一轴吸附。
 *
 * 这是 settled 帧的热循环 —— 31 000 实体约 70 ms，几乎全在这里 —— 而成本是分配而非
 * 算术：sample() 曾为每顶点建一个点对象，吸附路径又为每个实体建第二个数组。直线、
 * 矩形与圆（CAD 线稿的绝大多数）现在直接追加进 Path2D，轴吸附只为有轴边的两种情况
 * 写开，只有折线退回通用路径。 */
const axisPts: Pt[] = [];   /* 通用（折线）吸附路径的暂存数组 */

export function appendEntityPath(path: Path2D, e: Entity, c: PathCtx): void {
  const v = c.map.view;
  const a = v.scale * c.map.cos, b = v.scale * c.map.sin;
  const cc = v.scale * c.map.sin, d = -v.scale * c.map.cos;
  const ox = c.map.cw / 2 - (a * v.x + b * v.y);
  const oy = c.map.ch / 2 - (cc * v.x + d * v.y);
  const X = (p: Pt): number => a * p.x + b * p.y + ox;
  const Y = (p: Pt): number => cc * p.x + d * p.y + oy;
  const snap = c.axisSnap && (e.type === 'line' || e.type === 'rect' || e.type === 'polyline');
  const devW = devPenFor(e, c.pen);
  switch (e.type) {
    case 'line': {
      let x1 = X(e.p1), y1 = Y(e.p1), x2 = X(e.p2), y2 = Y(e.p2);
      if (snap) {
        const dx = x2 - x1, dy = y2 - y1;
        if (dx * dx + dy * dy > 2 * 2) {
          if (Math.abs(dx) < 0.3) { const x = snapCenter((x1 + x2) / 2, devW, c.dpr); x1 = x2 = x; }
          else if (Math.abs(dy) < 0.3) { const y = snapCenter((y1 + y2) / 2, devW, c.dpr); y1 = y2 = y; }
        }
      }
      path.moveTo(x1, y1);
      path.lineTo(x2, y2);
      return;
    }
    case 'rect': {
      /* 矩形有两列 x、两行 y：把每列/每行吸附到它两个角的平均，正是通用并查集对这
       * 四个点做的事 */
      let x1 = X(e.p1), y1 = Y(e.p1);
      let x2 = X(e.p2), y2 = Y(e.p2);
      if (snap) {
        x1 = snapCenter(Math.min(x1, x2), devW, c.dpr);
        x2 = snapCenter(Math.max(x1, x2), devW, c.dpr);
        /* 两列各自独立吸附；舍入必须保住它们的次序 */
        if (x2 < x1) { const t = x1; x1 = x2; x2 = t + Math.abs(x1 - x2); }
        const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
        y1 = snapCenter(top, devW, c.dpr);
        y2 = snapCenter(bottom, devW, c.dpr);
      }
      path.moveTo(x1, y1);
      path.lineTo(x2, y1);
      path.lineTo(x2, y2);
      path.lineTo(x1, y2);
      path.closePath();
      return;
    }
    case 'circle': {
      const r = Math.abs(e.r);
      const cx = X(e.c), cy = Y(e.c);
      const rx = Math.abs(a) * r, ry = Math.abs(d) * r;
      const n = chordsFor(Math.max(rx, ry));
      const step = (Math.PI * 2) / n;
      path.moveTo(cx + rx, cy);
      for (let i = 1; i <= n; i++) {
        const t = i * step;
        path.lineTo(cx + rx * Math.cos(t), cy + ry * Math.sin(t));
      }
      path.closePath();
      return;
    }
    case 'polyline': {
      /* 弧以带 centre/radius/angles 的稠密折线抵达：从这些量绘制，弦数只取它在屏幕上
       * 的尺寸所需的数目，是一整张孔位图的路径工作的三分之一 —— 肉眼是同一张图。 */
      const arc = e.arc;
      if (arc && e.pts.length > 8) {
        /* 元数据描述的是*世界*弧（centre/radius/angles）；要画的是它在本视图的世界→
         * 屏幕仿射下的像。在世界角度空间采样 cos/sin 再过完整仿射，扫向才正确。旧的
         * rx/ry 捷径画 y = cy + |d|·r·sin t，而真实的像随 d 走（负值 —— 画布 Y 向下），
         * 每条弧都绕过其中心的水平轴镜像了：对称弧幸存，不对称的半圆槽与凸台明显翻倒。 */
        const cx = X(arc.c), cy = Y(arc.c);
        let sweep = arc.a2 - arc.a1;
        while (sweep <= 0) sweep += Math.PI * 2;
        while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
        /* 弦数取屏幕空间半径：中心到圆的像的最大距离 —— 2x2 仿射的最大奇异值。 */
        const p = a * a + b * b + cc * cc + d * d;
        const q = Math.hypot(a * a + b * b - cc * cc - d * d, 2 * (a * cc + b * d));
        const radiusPx = Math.sqrt(Math.max(0, (p + q) / 2)) * Math.abs(arc.r);
        const n = Math.max(4, chordsFor(radiusPx));
        for (let i = 0; i <= n; i++) {
          const t = arc.a1 + (sweep * i) / n;
          const ct = Math.cos(t) * arc.r, st = Math.sin(t) * arc.r;
          const x = cx + a * ct + b * st;
          const y = cy + cc * ct + d * st;
          if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
        }
        return;
      }
      const src = e.pts;
      if (!src.length) return;
      if (!snap) {
        path.moveTo(X(src[0]), Y(src[0]));
        for (let i = 1; i < src.length; i++) path.lineTo(X(src[i]), Y(src[i]));
        if (e.closed && src.length > 2) path.closePath();
        return;
      }
      axisPts.length = src.length;
      for (let i = 0; i < src.length; i++) {
        const p = src[i];
        (axisPts[i] as Pt | undefined) ?? (axisPts[i] = { x: 0, y: 0 });
        axisPts[i].x = a * p.x + b * p.y + ox;
        axisPts[i].y = cc * p.x + d * p.y + oy;
      }
      const pts = snapAxis(axisPts, !!e.closed, devW, c.dpr);
      path.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) path.lineTo(pts[i].x, pts[i].y);
      if (e.closed && pts.length > 2) path.closePath();
      return;
    }
    default:
      return;
  }
}

/* ---------------- 后台预热 ----------------
 * settled 帧自身是裁决者：两个栅格现在都是 1x，所以它测出的时间就是手势要付的时间。
 * 一帧超过 FAST_DRAW_MS 时，在下一次手势之前把扁平路径建好（在 rAF 里，不打架）。 */
export const FAST_DRAW_MS = 10;

export interface WarmHost {
  /** fastPaths 已就绪（无需再预热）。 */
  ready: boolean;
  /** 手势进行中（预热放弃，需要时按需构建）。 */
  busy: boolean;
  fullDrawMs: number;
  raf(cb: () => void): void;
  /** 实际构建并记录耗时（fastBuildMs）。 */
  build(): void;
}

let fastBuildPending = false;

export function warmFastPaths(host: WarmHost): void {
  if (host.ready || fastBuildPending || host.fullDrawMs <= FAST_DRAW_MS) return;
  fastBuildPending = true;
  host.raf(() => {
    fastBuildPending = false;
    /* 期间手势可能已经开始；那就等它按需构建 */
    if (host.ready || host.busy) return;
    host.build();
  });
}
