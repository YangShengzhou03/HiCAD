/* 文字绘制：字形度量、替代字体的"装箱"（fitted）、OrCAD 的字符网格（grid）与
 * 一般 run 的绘制。自 app.ts 2148-2475 段移植；状态由 TextFrame 参数传入，
 * 诊断量（上一 run 怎么画的、笔画笔宽、描边 run 数）保留为模块级导出，供 stats() 读取。 */

import type { Entity, Pt, TextEntity } from '@shared/core';
import type { ViewMapper } from '../coords';

/** 绘制一个 run 所需的帧上下文。 */
export interface TextFrame {
  ctx: CanvasRenderingContext2D;
  /** 本帧的世界→屏幕映射（含 view，供 scale/rot 取值）。 */
  map: ViewMapper;
  dpr: number;
  /** 全局文字偏移（图形单位 mm，Alt+方向键微调）。 */
  textNudge: Pt;
  /** 打开的文件名：DWG/DXF 判定与逐图记忆从这里来。 */
  docName: string;
  /** drawingIsCreo()：Creo 图纸的合成加粗不适用（见 drawText 内注释）。 */
  creo: boolean;
  /** TEXT_PEN：给 DWG/DXF run 补墨的描边笔（设备像素轮廓）。 */
  textPen: number;
  /** MAXW_ON：maxW 宽度钳制开关（?maxw=0 关闭）。 */
  maxwOn: boolean;
}

/* 上一 run 怎么画的（尺寸、走了哪个分支）—— 诊断用。 */
let lastTextDebug: { size?: number; dwg?: boolean; creo?: boolean; fitted?: boolean; strokes?: boolean } = {};
/* 笔画字形笔的诊断：字高、缩放、像素尺寸与笔宽。 */
let glyphDebug: Record<string, number> | null = null;
/* 走了文字描边分支的 run 数：说明 ?textpen= 是否真到了字形上。 */
let textOutlineRuns = 0;

export function getTextDebug(): typeof lastTextDebug { return lastTextDebug; }
export function getGlyphDebug(): Record<string, number> | null { return glyphDebug; }
export function getTextOutlineRuns(): number { return textOutlineRuns; }

function textCapRatio(ctx: CanvasRenderingContext2D, family: string, cjk: boolean): number {
  const key = `${family}|${cjk ? 'cjk' : 'latin'}`;
  const cache = (textCapRatio as unknown as { _cache?: Map<string, number> })._cache || new Map<string, number>();
  (textCapRatio as unknown as { _cache?: Map<string, number> })._cache = cache;
  const hit = cache.get(key);
  if (hit) return hit;
  const saved = ctx.font;
  ctx.font = `100px ${family}`;
  const metrics = ctx.measureText(cjk ? '国' : 'M');
  ctx.font = saved;
  const ratio = (metrics.actualBoundingBoxAscent || (cjk ? 86 : 72)) / 100;
  cache.set(key, ratio);
  return ratio;
}

function measureAt100(ctx: CanvasRenderingContext2D, family: string, text: string): TextMetrics {
  const saved = ctx.font;
  ctx.font = `100px ${family}`;
  const m = ctx.measureText(text);
  ctx.font = saved;
  return m;
}

/* 一个装箱 run 每帧在 100 px em 上量一次字体，而 Creo 图纸有成百个：度量只依赖字体与
 * 字符串，所以按实体保存。 */
const fittedMetrics = new WeakMap<Entity, { family: string; m: TextMetrics }>();
function metricsAt100(e: Entity, ctx: CanvasRenderingContext2D, family: string, text: string): TextMetrics {
  const hit = fittedMetrics.get(e);
  if (hit && hit.family === family) return hit.m;
  const m = measureAt100(ctx, family, text);
  fittedMetrics.set(e, { family, m });
  return m;
}

/* 把替代（TTF）字形的 run 画进原笔画字体预留的精确盒子里：`fit` 是 text-local 单位的
 * 那个盒子（x 向右、y 向上，原点在插入点）。100px em 上量得的墨水矩形映射到它，于是
 * 仿宋替代占据与它替换的工程字相同的空间，不会挤进图框线或邻格。 */
function drawFitted(f: TextFrame, e: TextEntity & { fit?: { x0: number; y0: number; x1: number; y1: number } }, family: string, color: string): boolean {
  const fit = e.fit;
  if (!fit) return false;
  const text = e.text || '';
  if (!text) return false;
  const ctx = f.ctx;
  const m = metricsAt100(e, ctx, family, text);
  const inkLeft = -(m.actualBoundingBoxLeft || 0);
  const inkRight = m.actualBoundingBoxRight || 0;
  const ascent = m.actualBoundingBoxAscent || 0;
  const descent = m.actualBoundingBoxDescent || 0;
  const inkW = inkRight - inkLeft;
  const inkH = ascent + descent;
  if (!(inkW > 0.5) || !(inkH > 0.5)) return false;
  /* fit 是世界单位，上下文按屏幕单位工作 */
  const s = f.map.view.scale || 1;
  const fw = (fit.x1 - fit.x0) * s;
  const fh = (fit.y1 - fit.y0) * s;
  if (!(fw > 0.01) || !(fh > 0.01)) return false;
  const sx = fw / inkW;
  const sy = fh / inkH;
  /* 画布 y 向下增长，上升部画在负 y；下面的平移把墨顶放在 fit.y1，因此墨底
   * 落在 fit.y0。 */
  const tx = fit.x0 * s - sx * inkLeft;
  const ty = sy * ascent - fit.y1 * s;
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `100px ${family}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.transform(sx, 0, 0, sy, tx, ty);
  ctx.fillText(text, 0, 0);
  ctx.restore();
  return true;
}

/* 多行注释（带 CR/LF 与外框的 OrCAD 注释文本）：p 是框在世界单位下的左上角，pitch 是
 * 一个字符格的宽、lineHeight 是两条基线的距离。Capture 把这类注释印成网格 —— 每个字符
 * 填一格 —— 这正是它的说明框保持方正对齐的原因；单条笔画 run 会按字体自身的步进换行
 * 并漂出框外。 */
function drawTextGrid(f: TextFrame, e: TextEntity & { pitch?: number; lineHeight?: number }, color: string): void {
  const ctx = f.ctx;
  const scale = f.map.view.scale;
  const pitch = (e.pitch || 0) * scale;
  const lh = (e.lineHeight || 0) * scale;
  if (!(pitch > 0.2) || !(lh > 0.2)) return;
  const size = Math.max(1, (e.h || 5) * scale);
  const family = e.fontFamily || '"SimSun","宋体","Microsoft YaHei UI","Segoe UI",sans-serif';
  const lines = String(e.text || '').split(/\r?\n/);
  /* e.p 是框在视图自身坐标（图纸 y 轴朝上的世界单位）下的左上角；行自它向下排，即
   * 屏幕空间的 +dy。对齐 0（左）与 2（右）让 run 与框边齐平而不是居中默认：OrCAD 的
   * 左对齐注释与其框齐平（图纸的说明块）。 */
  const alignH = (e.align && (e.align.h === 0 || e.align.h === 2)) ? e.align.h : 1;
  const rot = f.map.view.rot - (e.rot || 0);
  const top = size * 0.12;
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `${size}px ${family}`;
  ctx.textAlign = alignH === 0 ? 'left' : alignH === 2 ? 'right' : 'center';
  ctx.textBaseline = 'alphabetic';
  /* 首行顶部是框的上缘；基线在它下方一个上升部 */
  lines.forEach((line, row) => {
    const baselinePx = top + row * lh + size * 0.86;
    Array.from(line).forEach((ch, col) => {
      if (!ch.trim()) return;
      /* 格子的世界单位锚点：居中 run 右移 (col + 0.5) 格，齐平者取格子自身的边，
       * 向下 baselinePx */
      const shift = alignH === 0 ? 0 : alignH === 2 ? 1 : 0.5;
      const cellX = (e.p.x || 0) + (col + shift) * pitch / scale;
      const cellY = (e.p.y || 0) - baselinePx / scale;
      const at = f.map.w2s({ x: cellX, y: cellY });
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.rotate(rot);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    });
  });
  ctx.restore();
}

export function drawText(e: TextEntity, color: string, f: TextFrame): void {
  const ctx = f.ctx;
  const text = e.text || '';
  if ((e as TextEntity & { pitch?: number }).pitch) { drawTextGrid(f, e as TextEntity & { pitch?: number }, color); return; }
  /* 每条 run 平移同一小偏移（Alt+方向键），当图纸自己的文字偏了零点几毫米时把我们的
   * 文字与参照 CAD 对齐 */
  const nx = f.textNudge.x;
  const ny = f.textNudge.y;
  /* 笔画字体的 run 以世界单位携带字形，水平宽度系数必须拉伸轮廓本身：2x 插入的块或带
   * xScale 的 run 否则会保持未拉伸的 3 mm 字形，尺寸值压过尺寸线。装箱（替代字体）run
   * 已占据其实测盒子并由 drawFitted 绘制，保持原样。 */
  const xStretch = e.xScale || 1;
  if (e.strokes && e.strokes.length) {
    const cos = Math.cos(e.rot || 0), sin = Math.sin(e.rot || 0);
    const stretch = e.fit ? 1 : xStretch;
    ctx.save();
    ctx.strokeStyle = color;
    /* 笔画字体按 Creo View 的画法：与字高成比例的笔，不是发丝线。3 mm（屏上 5 px）时
     * 1 px 笔画让字形成点状碎片，参照观察器下一笔 ~1.5-2 px 的实线读作字符；同一支笔
     * 也让更大的中文字保持计数器张开。 */
    const glyphPx = Math.max(1, (e.h || 5) * f.map.view.scale);
    /* 制图笔随字符缩放，但汉字在同样的盒子里笔画多得多：按拉丁比例（字高的约 0.25）
     * 一个 9 px 汉字的计数器会闭死成一团，Creo View 用更细的笔（约 0.16）保持可读。 */
    const hanRun = /[\u3400-\u9fff]/.test(text);
    ctx.lineWidth = Math.max(1, Math.min(2.6, glyphPx * (hanRun ? 0.16 : 0.25)));
    glyphDebug = { h: e.h, scale: Math.round(f.map.view.scale * 100) / 100, glyphPx: Math.round(glyphPx * 10) / 10, pen: Math.round(ctx.lineWidth * 100) / 100 };
    ctx.lineJoin = 'round';
    /* 小 run 的小数点或句号是零长笔画：平头帽下它什么都画不出来 —— 这就是字面字体里
     * "0.1" 曾出成 "01" 的原因。圆头帽把那个点补回来，也像制图笔那样收好其它字形的
     * 开口端。 */
    ctx.lineCap = 'round';
    for (const poly of e.strokes) {
      if (!poly.length) continue;
      ctx.beginPath();
      poly.forEach((pt, i) => {
        const wx = e.p.x + nx + (pt.x * stretch) * cos - pt.y * sin;
        const wy = e.p.y + ny + (pt.x * stretch) * sin + pt.y * cos;
        const sp = f.map.w2s({ x: wx, y: wy });
        if (i === 0) ctx.moveTo(sp.x, sp.y); else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
    }
    ctx.restore();
    lastTextDebug = { strokes: true };
    return;
  }
  const p = f.map.w2s({ x: e.p.x + nx, y: e.p.y + ny });
  const cjk = /[\u3400-\u9fff]/.test(text);
  const family = e.fontFamily || '"SimSun","宋体","Microsoft YaHei UI","Segoe UI",sans-serif';
  /* 每条 run 的摆放吸附到整设备像素。图纸把 run 放在分数像素上（OrCAD 图框标签位于
   * 行线下 4.37 px 而非 4），Canvas 用把字形摊到两行像素的方式消化这个分数 —— 即发灰
   * 的样子，打印的图纸没有。只动原点；字号与水平压缩保持精确，run 保住实测墨盒。 */
  const dpr = f.dpr || 1;
  const xs = Math.round(p.x * dpr) / dpr, ys = Math.round(p.y * dpr) / dpr;
  ctx.save();
  ctx.translate(xs, ys);
  ctx.rotate(f.map.view.rot - (e.rot || 0));
  if (drawFitted(f, e as TextEntity & { fit?: { x0: number; y0: number; x1: number; y1: number } }, family, color)) { ctx.restore(); return; }
  const desired = Math.max(1, (e.h || 5) * f.map.view.scale);
  /* e.em 是图纸为这条 run 指定的 em 尺寸：AutoCAD 的 TrueType 文本按字号定尺寸，大写
   * 约为字高的 ~0.7、中文 ~0.86 —— 把墨水顶满全高会让每个 TTF 样式的 run 大 15-40%
   * 并挤出格子。笔画字体的回退保持墨高规则。 */
  const size = e.em ? Math.max(1, e.em * f.map.view.scale) : desired / Math.max(0.4, textCapRatio(ctx, family, cjk));
  ctx.fillStyle = color;
  /* Creo View 用它的制图笔写每条 run，读起来比这些图纸设的细仿宋重 —— 3 mm 时这个
   * 差别正是它的尺寸值可读而我们的发白的原因。合成加粗在保持图纸字形的同时补上重量，
   * 但只在 em 大到有内部形状时（>= 6.5 px）适用：再小笔画糊成一片，fit 缩放下整张图
   * 变成绿色块，比它替换的细字更糟。Creo View 自己的文字也不加粗 —— 那是制图笔的面貌，
   * 硬而全盖的像素。加粗字面再加描边（本观察器对 Creo 图纸的老做法）让每个尺寸数字都
   * 比 Creo View Lite 的重，即用户看到的"文字变粗"。图纸选的面就是制图者的选择；
   * TEXT_PEN 只补抗锯齿边缘，别无其它。e.bold 与 e.pen 仍按自身生效。 */
  const dwgText = /\.(dwg|dxf)$/i.test(f.docName || '');
  lastTextDebug = { size: Math.round(size * 10) / 10, dwg: dwgText, creo: f.creo };
  ctx.font = `${e.bold ? 'bold ' : ''}${size}px ${family}`;
  /* 字形盒量不出来的 run（只有 TTF、带对齐的图纸）在这里按 DWG 对齐。水平用 canvas 自身
   * 的 textAlign，精确；垂直按字高偏移而不是 canvas 的 em 盒关键字，因为 AutoCAD 的垂直
   * 摆放是对着大写高度量的。 */
  const a = e.align;
  ctx.textAlign = a && a.h === 1 ? 'center' : a && a.h === 2 ? 'right' : 'left';
  ctx.textBaseline = 'alphabetic';
  /* AutoCAD 对 middle/top 对齐是按文字的*extents*量的，TrueType 数字只有名义高度的
   * ~0.7 —— 按半高偏移（过去的做法）让每个气泡数字在圆里坐得太低。量字体实际产出的
   * 墨，对它居中。 */
  let baseline = 0;
  if (a && (a.v === 2 || a.v === 3)) {
    const m = ctx.measureText(text);
    const asc = Number.isFinite(m.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : size * 0.7;
    const desc = Number.isFinite(m.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : 0;
    baseline = a.v === 2 ? (asc - desc) / 2 : asc;
  }
  /* 图纸为这条 run 预留的宽度（表格格、对齐 run、MTEXT 盒）：把替代面压缩上去，而不是
   * 让 run 漫过格线。图纸自己的宽度系数乘进其中 —— 0.8 的钳制 run 是格子的 0.8，不是
   * 未钳制的 0.8。 */
  let stretch = xStretch;
  if (f.maxwOn && e.maxW && e.maxW > 0.01) {
    const maxPx = e.maxW * f.map.view.scale;
    const w = ctx.measureText(text).width * stretch;
    if (maxPx > 0.5 && w > maxPx * 1.02) stretch *= maxPx / w;
  }
  if (stretch !== 1) ctx.scale(stretch, 1);
  ctx.fillText(text, 0, baseline);
  /* 每张 DWG/DXF 的同一想法：run 自身颜色的一根发丝描边补足抗锯齿边缘，小字符读作实墨
   * 而不是灰色晕。笔随尺寸感知 —— 屏上 3 mm 的 run 是 4-5 px，比 20 px 的标题需要成比例
   * 的更多帮助，同时细到不改变字形。 */
  if (dwgText && f.textPen > 0 && size >= 4) {
    ctx.strokeStyle = color;
    const small = Math.max(1, Math.min(1.6, 7 / Math.max(4, size)));
    const pen = f.textPen * small;
    ctx.lineWidth = cjk ? pen * 0.85 : pen;
    ctx.strokeText(text, 0, baseline);
    textOutlineRuns++;
  } else if (e.pen && e.pen > 0) {
    /* 绘图机在字形周围加墨而不是加宽字面：印出的 run 是填充字形外加每侧半支笔。这个
     * 尺寸下的抗锯齿只会把字形弄灰，所以笔显式描出 —— 这正是打印标题比屏上同一 run
     * 更粗的原因。 */
    ctx.strokeStyle = color;
    ctx.lineWidth = e.pen;
    ctx.strokeText(text, 0, baseline);
  }
  ctx.restore();
}
