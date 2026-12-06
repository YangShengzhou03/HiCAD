/* 文本查找：排序与"圆圈里的尺寸标注"判定。
 *
 * 搜索框应当优先给出尺寸标注 —— 圆圈或闭合环里的一个数字，这是工程师最常输入的内容。
 * 把规则放在这里使它可测试，且不携带查看器的状态：由调用方传入实体列表。 */

import { bboxOf, dist } from '@shared/core';
import type { Entity, Pt, TextEntity } from '@shared/core';

/** 该文字位于小圆或闭合环之内时为真 —— 即一个尺寸标注。 */
export function isCircledTag(e: TextEntity, entities: Entity[], visible?: (e: Entity) => boolean): boolean {
  const h = Math.max(0.1, e.h || 1);
  for (const o of entities) {
    if (visible && !visible(o)) continue;
    if (o.type === 'circle') {
      const d = Math.hypot(e.p.x - o.c.x, e.p.y - o.c.y);
      if (d <= o.r * 1.6 && o.r >= h * 1.2 && o.r <= h * 12) return true;
    } else if (o.type === 'polyline' && o.closed && o.pts.length >= 4) {
      const b = bboxOf([o]);
      if (!b) continue;
      const w = b.x2 - b.x1, hh = b.y2 - b.y1;
      const loop = o.closed || dist(o.pts[0], o.pts[o.pts.length - 1]) < h * 0.5;
      const pad = h * 0.6;
      const inside = e.p.x >= b.x1 - pad && e.p.x <= b.x2 + pad && e.p.y >= b.y1 - pad && e.p.y <= b.y2 + pad;
      if (loop && w >= h * 1.2 && w <= h * 14 && hh >= h * 1.2 && hh <= h * 10 && inside) return true;
    }
  }
  return false;
}

/** 单个文字实体相对（已转小写的）查询词的匹配得分。 */
export function finderScore(e: TextEntity, q: string, entities: Entity[], visible?: (e: Entity) => boolean): number {
  const t = String(e.text || '').trim();
  const lower = t.toLowerCase();
  let score = 10;
  if (lower === q) score += 100;
  else if (lower.startsWith(q)) score += 40;
  if (/^\d+(\.\d+)?$/.test(t)) score += 15;
  if (isCircledTag(e, entities, visible)) score += 70;
  score -= Math.min(20, Math.max(0, t.length - q.length));
  return score;
}

/** 上述点状辅助函数共用的联合类型。 */
export type { Pt };
