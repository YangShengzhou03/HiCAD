/* Settled 帧的颜色适配与笔宽。
 *
 * 自查看器渲染内核移植，行为不变：发丝线量化到整设备像素（清晰线条的契约），
 * Creo 图层组拿到更重的几何笔，浅色主题的墨色加深以便白纸上的白线条可读。 */

import type { Doc, Entity, Pt } from '@shared/core';

export type Theme = 'dark' | 'light';

/* 选中实体共用的一种墨色，settled 帧与手势缓存都用它。 */
export const SELECT_INK = '#ff9f43';

/* adaptColor() 每帧对每个实体解析一次十六进制串并经 HSL 转换：在一万实体的图纸上
 * 就是每帧一万次正则与换算，而它服务的只是一副帧内不会改变的双主题调色板。
 * 每个主题一份缓存，主题切换时丢弃。 */
const adaptCache = new Map<string, string>();
let adaptCacheTheme: Theme | null = null;

function adaptColorRaw(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, sat = 0;
  const l0 = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    sat = l0 > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  const l = l0 > 0.6 ? 0.32 : l0;
  const hue2 = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const to = (v: number): string => Math.round(v * 255).toString(16).padStart(2, '0');
  return '#' + to(hue2(p, q, h + 1 / 3)) + to(hue2(p, q, h)) + to(hue2(p, q, h - 1 / 3));
}

export function adaptColor(hex: string, theme: Theme): string {
  if (theme !== 'light') return hex;
  if (adaptCacheTheme !== theme) { adaptCache.clear(); adaptCacheTheme = theme; }
  const hit = adaptCache.get(hex);
  if (hit) return hit;
  const out = adaptColorRaw(hex);
  adaptCache.set(hex, out);
  return out;
}

/* Creo View 给零件本体下的笔比图纸的注释工作重得多：它的截图里剖面轮廓约 2 px，
 * 而图框、尺寸线与公差表都是发丝线 —— 尽管它们在 DWG 里是同一种黑墨。
 * 区分它们的是 Creo 自己的图层划分（几何在 20_ALL_FEATURES、50_ALL_DETAILS，
 * 注释在 51__DRAFT_DIMS、54_ALL_TABLES），外加 Creo 图纸把多数视图几何与图框
 * 一起留在图层 0 上这一事实。图框线与几何靠"跨度"区分：它横跨（近乎）整张图，
 * 零件边不会。 */
const CREO_GEOMETRY_LAYER = /(ALL_FEATURES|ALL_DETAILS|ALL_CHAMFER|ALL_PLANES|DRFT_GEOM|^CURVE$|^SURFACE$|^DEFAULT_)/i;
const CREO_ANNOTATION_LAYER = /(DRAFT_DIMS|NOTES|GTOLS|TABLES)/i;

export function spansSheet(e: Entity, extent: { x1: number; y1: number; x2: number; y2: number } | null): boolean {
  const b = extent;
  if (!b) return false;
  const w = b.x2 - b.x1, h = b.y2 - b.y1;
  if (!(w > 0.5) || !(h > 0.5)) return false;
  const pts: Pt[] = e.type === 'line' ? [e.p1, e.p2]
    : e.type === 'polyline' ? e.pts
      : e.type === 'rect' ? [e.p1, e.p2]
        : [];
  if (!pts.length) return false;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) {
    if (p.x < x1) x1 = p.x; if (p.x > x2) x2 = p.x;
    if (p.y < y1) y1 = p.y; if (p.y > y2) y2 = p.y;
  }
  return (x2 - x1) > w * 0.8 || (y2 - y1) > h * 0.8;
}

export function penWidth(e: Entity, extent: { x1: number; y1: number; x2: number; y2: number } | null): number {
  const w = (e as Entity & { w?: number | 'hair' }).w;
  const base = w === 'hair' ? 1 / 3 : (w && w > 0 ? w : 1);
  if (e.type === 'text' || (e as Entity & { hatch?: boolean }).hatch) return base;
  const layer = String(e.layer || '');
  if (CREO_ANNOTATION_LAYER.test(layer)) return base;
  if (/^0$/.test(layer) && spansSheet(e, extent)) return base;      /* 图框与标尺 */
  return CREO_GEOMETRY_LAYER.test(layer) || /^0$/.test(layer) ? base * 1.5 : base;
}

/* 一个实体在*设备*像素下的笔 —— 观察器真正的笔的单位。
 *
 * 把宽度磨到整设备像素是发丝线读作实线而非两行半灰（发灰的样子）的关键；单位取设备
 * 而非 CSS 像素，也让它在 150 % 屏上同样成立。宽度本身仍是发丝线：Creo View Lite 与
 * 其它参照观察器把这类线稿画成一像素宽，更重的笔让图在它们旁边显得粗笨。Creo 自家的
 * 图纸是例外：它的观察器给零件几何更重的笔，这正是 penWidth 的要求、creoPenSheet 的
 * 判定。 */
const PEN_DEVICE = 1;

export interface PenContext {
  doc: Doc;
  dpr: number;
  geoBold: boolean;
  extent: { x1: number; y1: number; x2: number; y2: number } | null;
  creo: boolean;
}

export function devPenFor(e: Entity, ctx: PenContext): number {
  const weight = (e as Entity & { w?: number | 'hair' }).w;
  if (weight === 'hair') return 1;
  const mult = weight && weight > 0 ? weight : 1;
  const style = ctx.geoBold && ctx.creo ? penWidth(e, ctx.extent) : 1;
  const scaled = PEN_DEVICE * (ctx.doc.lineScale || 1) * mult * style;
  return Math.max(1, Math.round(scaled));
}

/* 同一支笔的 CSS 像素形式：绘图上下文要的值（它以 CSS 单位工作）。 */
export function cssPen(e: Entity, ctx: PenContext): number {
  return devPenFor(e, ctx) / (ctx.dpr || 1);
}

/* 扁平手势路径用的笔 —— 它们按颜色分组，带不上每个实体的线宽：整张图一支笔，
 * 用同样的设备像素表示。 */
export function cssPenUniform(ctx: PenContext): number {
  const dev = Math.max(1, Math.round(PEN_DEVICE * (ctx.doc.lineScale || 1) * (ctx.geoBold && ctx.creo ? 1.5 : 1)));
  return dev / (ctx.dpr || 1);
}

/* 一条轴对齐边的中心必须落在哪，devW 设备像素的笔才能盖住整像素：奇数笔跨在一列上
 * （中心 k+0.5 设备像素），偶数笔画住一对（中心 k 设备像素）。以 CSS px 返回，
 * 即渲染器工作的空间。 */
export function snapCenter(css: number, devW: number, dpr: number): number {
  const d = dpr || 1;
  return (devW % 2 === 1 ? Math.floor(css * d) + 0.5 : Math.round(css * d)) / d;
}

/* 屏幕上 radiusPx 半径的圆用多少段弦画。72 个点对大圆合适，对图纸上 900 个小孔纯属
 * 浪费：一个 4 px 的圆十几段弦后就成了方形。世界几何保持稠密采样（PDF、命中测试），
 * 这里只管显示。 */
export function chordsFor(radiusPx: number): number {
  if (!(radiusPx > 0)) return 8;
  const n = Math.ceil(Math.PI / Math.acos(Math.max(-1, Math.min(1, 1 - 0.35 / Math.max(0.35, radiusPx)))));
  return Math.max(8, Math.min(72, n));
}

/* 是不是 Creo 导出（它的图层组 / 仿宋样式）？两个问题共用这个名字，不可混淆：
 *  - "它想要 Creo View 的笔宽吗？"（creoPenSheet）：Creo 图层组的属性。
 *  - "它想要 Creo View 的文字字体吗？"（isCreoDrawing）：整张图的 run 都是仿宋。 */
export function creoPenSheet(d: Doc): boolean {
  return d.layers.some((l) => {
    const n = l.name.toUpperCase();
    return n.startsWith('51__DRAFT_DIMS') || n.startsWith('20_ALL_FEATURES') || n.endsWith('_ALL_FEATURES');
  });
}

export function isCreoDrawing(d: Doc): boolean {
  if (creoPenSheet(d)) return true;
  const fonts = new Set<string>();
  for (const e of d.entities) {
    if (e.type === 'text' && (e as Entity & { fontFile?: string }).fontFile) fonts.add(String((e as Entity & { fontFile?: string }).fontFile).toLowerCase());
    if (fonts.size > 12) break;
  }
  return fonts.size > 0 && [...fonts].every((f) => /^simfang|fangso/.test(f));
}
