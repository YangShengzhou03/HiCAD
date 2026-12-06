/* 视图坐标与缩放：旧查看器（src/web/app.ts）的纯函数部分。
 *
 * 全部不依赖全局状态：view/viewport 由参数传入，Vue 侧与渲染引擎共用同一实现。
 * 旋转的三元组（cos/sin）与视图转角保持同步（见 viewTrig），避免每个点两次三角调用。 */

import { clamp } from '@shared/core';
import type { BBox, Pt } from '@shared/core';

export interface View { x: number; y: number; scale: number; rot: number }

export const MIN_SCALE = 0.001;
export const MAX_SCALE = 4000;

/* 适合（fit）留下的边距：旧代码里是 ?fitpad= 的覆盖值，默认 8 px。 */
export const DEFAULT_FIT_PAD = 8;

export interface ViewTrig { cos: number; sin: number }

/** 视图转角的三角对：与 view.rot 保持同步，w2s/s2w 共用它。 */
export function viewTrig(rot: number): ViewTrig {
  return { cos: Math.cos(rot || 0), sin: Math.sin(rot || 0) };
}

/** 世界点 → 屏幕点（CSS px，画布内部坐标）。 */
export function w2s(p: Pt, view: View, cw: number, ch: number, t: ViewTrig = viewTrig(view.rot)): Pt {
  const dx = (p.x - view.x) * view.scale;
  const dy = (view.y - p.y) * view.scale;
  return { x: cw / 2 + dx * t.cos - dy * t.sin, y: ch / 2 + dx * t.sin + dy * t.cos };
}

/** 屏幕点 → 世界点。 */
export function s2w(p: Pt, view: View, cw: number, ch: number, t: ViewTrig = viewTrig(view.rot)): Pt {
  const X = p.x - cw / 2, Y = p.y - ch / 2;
  const dx = X * t.cos + Y * t.sin, dy = -X * t.sin + Y * t.cos;
  return { x: dx / view.scale + view.x, y: view.y - dy / view.scale };
}

/** 一帧内的换算器：构造一次，帧内每个点复用同一对三角值。 */
export interface ViewMapper {
  view: View;
  cw: number;
  ch: number;
  cos: number;
  sin: number;
  w2s(p: Pt): Pt;
  s2w(p: Pt): Pt;
}

export function viewMapper(view: View, cw: number, ch: number): ViewMapper {
  const t = viewTrig(view.rot);
  return {
    view, cw, ch, cos: t.cos, sin: t.sin,
    w2s: (p) => w2s(p, view, cw, ch, t),
    s2w: (p) => s2w(p, view, cw, ch, t)
  };
}

/** 旋转：度数增量，规范到 [0, 2π)。不改动传入的 view。 */
export function rotatedView(view: View, deltaDeg: number): View {
  const full = Math.PI * 2;
  const rot = (((view.rot || 0) + deltaDeg * Math.PI / 180) % full + full) % full;
  return { ...view, rot };
}

/** 适合视图：把图形包围盒装进窗口（90°/270° 旋转时交换宽高）。
 *  scale 钳制在 [0.001, 4000]，与旧实现一致；空图落在 scale 2 的默认视图。 */
export function fitViewOf(b: BBox | null, cw: number, ch: number, rot: number, pad = DEFAULT_FIT_PAD): View {
  const r = rot || 0;
  if (!b) return { x: 0, y: 0, scale: 2, rot: r };
  const bw = Math.max(b.x2 - b.x1, 1e-6), bh = Math.max(b.y2 - b.y1, 1e-6);
  const swap = Math.abs(Math.sin(r)) > 0.5;
  const rw = swap ? bh : bw, rh = swap ? bw : bh;
  const s = Math.min((cw - 2 * pad) / rw, (ch - 2 * pad) / rh);
  return { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2, scale: clamp(s, MIN_SCALE, MAX_SCALE), rot: r };
}

/* ---------------- 纸张比例 ----------------
 * 状态栏过去打印像素每单位：一张 A3 铺满窗口会读成 "336%"，与这个数字的用途相反。
 * 工程观察器打印*纸张*比例 —— 图纸相对它的真实尺寸在这块屏上有多大 —— 于是大于屏幕
 * 的图纸读到 100% 以下，小图纸读到以上。100% 是 96 px 每英寸（3.7795 px 每毫米）的
 * CSS 基准，在普通 Windows 显示器上约等于 1:1。 */
export const PX_PER_MM_100 = 96 / 25.4;

/* ISO A0..A5 与它们的半幅/四幅图：页面里图纸的尺寸比 INSUNITS 可靠得多地说明了
 * 图纸用的单位（mm、cm 或英寸），因为多数转换器把 INSUNITS 留在默认值。 */
const ISO_SHEETS: Array<{ w: number; h: number; mm: number }> = [
  { w: 1189, h: 841, mm: 1 }, { w: 841, h: 594, mm: 1 }, { w: 594, h: 420, mm: 1 },
  { w: 420, h: 297, mm: 1 }, { w: 297, h: 210, mm: 1 }, { w: 210, h: 148, mm: 1 },
  { w: 118.9, h: 84.1, mm: 10 }, { w: 84.1, h: 59.4, mm: 10 }, { w: 59.4, h: 42, mm: 10 },
  { w: 42, h: 29.7, mm: 10 }, { w: 29.7, h: 21, mm: 10 },
  { w: 46.8, h: 33.1, mm: 25.4 }, { w: 33.1, h: 23.4, mm: 25.4 }, { w: 23.4, h: 16.5, mm: 25.4 }
];

/** 由图纸包围盒推断每图形单位的毫米数（载入时决定状态栏百分比的含义）。 */
export function inferUnitMm(b: { x1: number; y1: number; x2: number; y2: number } | null): number {
  if (!b) return 1;
  const w = b.x2 - b.x1, h = b.y2 - b.y1;
  if (!(w > 1e-6) || !(h > 1e-6)) return 1;
  const long = Math.max(w, h), short = Math.min(w, h);
  for (const s of ISO_SHEETS) {
    const sl = Math.max(s.w, s.h), ss = Math.min(s.w, s.h);
    if (Math.abs(long - sl) <= sl * 0.03 && Math.abs(short - ss) <= ss * 0.03) return s.mm;
  }
  return 1;
}

/** 相对真实尺寸的显示比例（百分比；100% = 96 dpi，约 1:1）。 */
export function paperScalePercent(scale: number, unitMm: number): number {
  const mmPerUnit = unitMm || 1;
  return (scale / mmPerUnit / PX_PER_MM_100) * 100;
}

/** 100% 纸张比例对应的视图 scale：图纸以真实尺寸上屏（96 dpi 基准）。 */
export function scaleAt100(unitMm: number): number {
  return PX_PER_MM_100 * (unitMm || 1);
}

/* ---------------- 网格 ---------------- */

/** 当前缩放下可见的网格步长：小到至少 24 px、大到不超过 160 px 之间取整档。 */
export function gridStep(scale: number): number {
  let s = 10;
  while (s * scale < 24) s *= s < 1 ? 5 : 2;
  while (s * scale > 160) s /= 2;
  return s;
}

/* ---------------- 滚轮缩放 ---------------- */

/** 一个滚轮缺口的目标缩放：小而缓的步进（一格约 9%），连续缺口累计到一个滑行。 */
export function wheelZoomTarget(base: number, deltaY: number, deltaMode: number, ch: number): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? ch : 1;
  const dy = clamp((deltaY * unit) / 100, -3, 3);
  return clamp(base * Math.exp(dy * 0.09), MIN_SCALE, MAX_SCALE);
}

/** 进行中的平滑缩放：光标下的世界点必须留在光标下（锚点）。 */
export interface ZoomAnim { anchorS: Pt; anchorW: Pt; to: number }

/** 建立一个缩放动画：锚定屏幕点与世界点，目标 scale 由 wheelZoomTarget 算出。 */
export function zoomAnimAt(anchorS: Pt, anchorW: Pt, to: number): ZoomAnim {
  return { anchorS: { ...anchorS }, anchorW: { ...anchorW }, to };
}

export const ZOOM_TAU = 35;   /* ms：一格约 90 ms 视觉上落定，连发仍然滑行 */

/** 步进平滑缩放一步。scale 在对数空间里跟随目标（2x 与 0.5x 手感相同），时间常数
 * 代替固定帧数，60 Hz 与 144 Hz 屏幕上运动一致；新的滚轮缺口只移动目标。每步之后把
 * 锚点世界点重新钉回锚点屏幕点。返回新视图与是否已落定。 */
export function stepZoomOnce(z: ZoomAnim, view: View, cw: number, ch: number, now: number, lastAt: number): { view: View; done: boolean } {
  const dt = lastAt ? clamp(now - lastAt, 1, 64) : 16;
  const from = view.scale;
  const k = 1 - Math.exp(-dt / ZOOM_TAU);
  let next = from * Math.pow(z.to / from, k);
  /* 距目标千分之一以内时余下的运动不可见：落地，并请求 settled 帧（完整字形与笔宽） */
  const done = Math.abs(Math.log(z.to / next)) < 0.001;
  if (done) next = z.to;
  const v: View = { ...view, scale: clamp(next, MIN_SCALE, MAX_SCALE) };
  const after = s2w(z.anchorS, v, cw, ch);
  v.x += z.anchorW.x - after.x;
  v.y += z.anchorW.y - after.y;
  return { view: v, done };
}

/* ---------------- 平移 ---------------- */

/** 在手势开始时的视图上应用一段屏幕位移（与 pointermove 的公式一致，含旋转）。 */
export function pannedView(startView: View, dx: number, dy: number): View {
  const c = Math.cos(startView.rot), sn = Math.sin(startView.rot);
  return {
    ...startView,
    x: startView.x - (dx * c + dy * sn) / startView.scale,
    y: startView.y - (dx * sn - dy * c) / startView.scale
  };
}

/** 恢复记忆视图时的钳制（与 applySessionView 一致）。 */
export function clampView(view: View): View {
  return {
    x: view.x, y: view.y,
    scale: clamp(view.scale, MIN_SCALE, MAX_SCALE),
    rot: Number(view.rot) || 0
  };
}
