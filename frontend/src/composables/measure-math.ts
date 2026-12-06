/* 测量数学的纯函数（useMeasure 抽出，便于测试）。 */

import { deg } from '@shared/core';
import type { LineEntity } from '@shared/core';

/** 两条线段的夹角（度）：夹角取绝对值，0..90。 */
export function angleBetweenLines(l1: LineEntity, l2: LineEntity): number {
  const u = { x: l1.p2.x - l1.p1.x, y: l1.p2.y - l1.p1.y };
  const v = { x: l2.p2.x - l2.p1.x, y: l2.p2.y - l2.p1.y };
  const lu = Math.hypot(u.x, u.y) || 1;
  const lv = Math.hypot(v.x, v.y) || 1;
  return deg(Math.acos(Math.max(-1, Math.min(1, Math.abs((u.x * v.x + u.y * v.y) / (lu * lv))))));
}
