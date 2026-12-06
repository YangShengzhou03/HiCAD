/* 单个实体的测量：测量框里显示的数字，以及画布上为它画的标记。
 * 纯函数 —— 传入实体、返回数据，查看器保留状态与绘制的所有权。 */

import { bboxOf, deg, dist, entitySummary, fmt, rectNorm } from '@shared/core';
import type { Entity, Pt } from '@shared/core';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export interface MeasureInfo { title: string; rows: [string, string][] }

export type MeasureMark =
  | { kind: 'line'; a: Pt; b: Pt; label: string }
  | { kind: 'circle'; c: Pt; r: number; label: string }
  | { kind: 'area'; pts: Pt[]; label: string }
  | { kind: 'angle'; v: Pt; a: Pt; b: Pt; label: string }
  | { kind: 'arc'; c: Pt; r: number; a1: number; a2: number; label: string }
  | { kind: 'coord'; p: Pt; label: string };

/** 折线的总长度与其围成的面积（鞋带公式，取绝对值）。 */
export function polyMetrics(pts: Pt[]): { length: number; area: number } {
  let length = 0;
  for (let i = 0; i < pts.length - 1; i++) length += dist(pts[i], pts[i + 1]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return { length, area: Math.abs(area) / 2 };
}

/** 测量框里为单个实体显示的行。 */
export function measureEntity(e: Entity): MeasureInfo {
  if (e.type === 'line') {
    const dx = e.p2.x - e.p1.x, dy = e.p2.y - e.p1.y;
    let angle = deg(Math.atan2(dy, dx));
    while (angle < 0) angle += 360;
    return { title: t('metrics.lineTitle'), rows: [[t('metrics.length'), fmt(dist(e.p1, e.p2))], ['ΔX', fmt(dx)], ['ΔY', fmt(dy)], [t('metrics.angle'), fmt(angle) + '°']] };
  }
  if (e.type === 'circle') {
    return {
      title: t('metrics.circleTitle'),
      rows: [
        [t('metrics.radius'), fmt(e.r)],
        [t('metrics.diameter'), fmt(e.r * 2)],
        [t('metrics.perimeter'), fmt(2 * Math.PI * e.r)],
        [t('metrics.area'), fmt(Math.PI * e.r * e.r)]
      ]
    };
  }
  if (e.type === 'rect') {
    const r = rectNorm(e);
    const w = r.x2 - r.x1, h = r.y2 - r.y1;
    return { title: t('metrics.rectTitle'), rows: [[t('metrics.width'), fmt(w)], [t('metrics.height'), fmt(h)], [t('metrics.perimeter'), fmt(2 * (w + h))], [t('metrics.area'), fmt(w * h)]] };
  }
  if (e.type === 'polyline' && e.arc) {
    let sweep = e.arc.a2 - e.arc.a1;
    if (sweep < 0) sweep += Math.PI * 2;
    return { title: t('metrics.arcTitle'), rows: [[t('metrics.radius'), fmt(e.arc.r)], [t('metrics.diameter'), fmt(e.arc.r * 2)], [t('metrics.arcLength'), fmt(e.arc.r * sweep)], [t('metrics.center'), `${fmt(e.arc.c.x)}, ${fmt(e.arc.c.y)}`]] };
  }
  if (e.type === 'polyline') {
    const m = polyMetrics(e.pts);
    const rows: [string, string][] = [[t('metrics.vertices'), String(e.pts.length)]];
    if (e.closed) {
      rows.push([t('metrics.perimeter'), fmt(m.length + dist(e.pts[e.pts.length - 1], e.pts[0]))], [t('metrics.area'), fmt(m.area)]);
    } else {
      rows.push([t('metrics.length'), fmt(m.length)]);
    }
    return { title: e.closed ? t('metrics.closedPolylineTitle') : t('metrics.polylineTitle'), rows };
  }
  if (e.type === 'text') {
    return { title: t('metrics.textTitle'), rows: [[t('metrics.text'), e.text], [t('metrics.textHeight'), fmt(e.h)]] };
  }
  return { title: t('metrics.objectTitle'), rows: [[t('metrics.description'), entitySummary(e)]] };
}

/** 为被测实体留在画布上的标记；实体没有尺寸时返回 null。 */
export function markForEntity(e: Entity): MeasureMark | null {
  if (e.type === 'line') return { kind: 'line', a: e.p1, b: e.p2, label: t('metrics.measuredLength', { value: fmt(dist(e.p1, e.p2)) }) };
  if (e.type === 'circle') return { kind: 'circle', c: e.c, r: e.r, label: t('metrics.diameterMark', { d: fmt(e.r * 2), r: fmt(e.r) }) };
  if (e.type === 'polyline' && e.arc) return { kind: 'arc', c: e.arc.c, r: e.arc.r, a1: e.arc.a1, a2: e.arc.a2, label: t('metrics.radiusMark', { r: fmt(e.arc.r) }) };
  if (e.type === 'rect') {
    const r = rectNorm(e);
    const pts = [{ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y1 }, { x: r.x2, y: r.y2 }, { x: r.x1, y: r.y2 }];
    return { kind: 'area', pts, label: t('metrics.areaMark', { value: fmt((r.x2 - r.x1) * (r.y2 - r.y1)) }) };
  }
  if (e.type === 'polyline' && e.closed) {
    const m = polyMetrics(e.pts);
    return { kind: 'area', pts: e.pts, label: t('metrics.areaMark', { value: fmt(m.area) }) };
  }
  return null;
}

/** 两条直线实体的交点；平行时返回 null。 */
export function lineCross(a: any, b: any): Pt | null {
  const x1 = a.p1.x, y1 = a.p1.y, x2 = a.p2.x, y2 = a.p2.y;
  const x3 = b.p1.x, y3 = b.p1.y, x4 = b.p2.x, y4 = b.p2.y;
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
}

/** 点到线段（而非无限延长直线）的距离。 */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** 单个实体的包围盒，重新导出以免调用方只为此引入 core。 */
export { bboxOf };
