/* coords.ts 的纯函数单测：世界↔屏幕互换、适合计算、纸张比例、网格步长、滚轮缩放。 */

import { describe, expect, it } from 'vitest';
import {
  fitViewOf, gridStep, inferUnitMm, paperScalePercent, pannedView, rotatedView, s2w, w2s,
  wheelZoomTarget, stepZoomOnce, zoomAnimAt, scaleAt100, PX_PER_MM_100, clampView
} from '../src/core/coords';
import type { View } from '../src/core/coords';

const base: View = { x: 0, y: 0, scale: 2, rot: 0 };

describe('w2s / s2w', () => {
  it('无旋转时缩放平移正确', () => {
    const s = w2s({ x: 0, y: 0 }, base, 400, 300);
    expect(s).toEqual({ x: 200, y: 150 });
    const p = w2s({ x: 10, y: 5 }, base, 400, 300);
    /* y 轴向下：世界 +y 在屏幕上是 -dy */
    expect(p.x).toBeCloseTo(220);
    expect(p.y).toBeCloseTo(140);
  });

  it('旋转视图下 s2w(w2s(p)) 恒等于 p', () => {
    const v: View = { x: 42, y: -17, scale: 3, rot: 0.7 };
    for (const p of [{ x: 0, y: 0 }, { x: 12.5, y: -3 }, { x: -100, y: 88 }]) {
      const back = s2w(w2s(p, v, 400, 300), v, 400, 300);
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
  });
});

describe('fitViewOf', () => {
  const box = { x1: 0, y1: 0, x2: 100, y2: 100 };
  it('铺满窗口并留边距，中心对齐包围盒', () => {
    const v = fitViewOf(box, 200, 100, 0, 8);
    expect(v.scale).toBeCloseTo(Math.min((200 - 16) / 100, (100 - 16) / 100));
    expect(v.x).toBe(50);
    expect(v.y).toBe(50);
    expect(v.rot).toBe(0);
  });

  it('90° 旋转时交换宽高', () => {
    const wide = { x1: 0, y1: 0, x2: 200, y2: 50 };
    const v = fitViewOf(wide, 300, 300, Math.PI / 2, 8);
    const swapped = Math.min((300 - 16) / 50, (300 - 16) / 200);
    expect(v.scale).toBeCloseTo(swapped);
  });

  it('空包围盒落到 scale 2 的默认视图', () => {
    expect(fitViewOf(null, 400, 300, 0, 8)).toEqual({ x: 0, y: 0, scale: 2, rot: 0 });
  });

  it('scale 钳制在 [0.001, 4000]', () => {
    const tiny = fitViewOf({ x1: 0, y1: 0, x2: 1e9, y2: 1e9 }, 100, 100, 0, 8);
    expect(tiny.scale).toBe(0.001);
  });
});

describe('纸张比例', () => {
  it('ISO A3（420×297 mm）推断单位为 mm', () => {
    expect(inferUnitMm({ x1: 0, y1: 0, x2: 420, y2: 297 })).toBe(1);
  });
  it('四分之一幅面（29.7×21）推断为 cm', () => {
    expect(inferUnitMm({ x1: 0, y1: 0, x2: 29.7, y2: 21 })).toBe(10);
  });
  it('英寸图纸（23.4×16.5 之类）不匹配 mm/cm 档', () => {
    expect(inferUnitMm({ x1: 0, y1: 0, x2: 100, y2: 37 })).toBe(1);
  });
  it('100% 对应 96 dpi 的 CSS 基准', () => {
    expect(scaleAt100(1)).toBeCloseTo(PX_PER_MM_100);
    expect(paperScalePercent(scaleAt100(1), 1)).toBeCloseTo(100);
    expect(paperScalePercent(scaleAt100(10) / 10, 10)).toBeCloseTo(10);
  });
});

describe('gridStep', () => {
  it('落在可见范围 [24, 160] 内', () => {
    for (const scale of [0.01, 0.5, 1, 2, 20, 100, 1000]) {
      const s = gridStep(scale);
      expect(s * scale).toBeGreaterThanOrEqual(24);
      expect(s * scale).toBeLessThanOrEqual(160);
    }
  });
});

describe('滚轮缩放', () => {
  it('一格约 9%', () => {
    expect(wheelZoomTarget(2, 100, 0, 300)).toBeCloseTo(2 * Math.exp(0.09), 6);
  });
  it('deltaMode=1（行）按 16 px 折算', () => {
    /* dy = 1*16/100 = 0.16，再乘每格 0.09 的缓动 */
    expect(wheelZoomTarget(2, 1, 1, 300)).toBeCloseTo(2 * Math.exp(0.16 * 0.09), 6);
  });
  it('钳制在 [0.001, 4000]', () => {
    expect(wheelZoomTarget(4000, 100, 0, 300)).toBe(4000);
    expect(wheelZoomTarget(0.001, -100, 0, 300)).toBe(0.001);
  });
});

describe('stepZoomOnce', () => {
  it('锚点世界点在缩放落定后仍在锚点屏幕点下', () => {
    const v: View = { x: 0, y: 0, scale: 2, rot: 0 };
    const anchorS = { x: 200, y: 150 };
    const anchorW = s2w(anchorS, v, 400, 300);
    const anim = zoomAnimAt(anchorS, anchorW, 4);
    let cur = v;
    let done = false;
    for (let i = 0; i < 500 && !done; i++) {
      const r = stepZoomOnce(anim, cur, 400, 300, i * 16, (i - 1) * 16);
      cur = r.view;
      done = r.done;
    }
    expect(done).toBe(true);
    expect(cur.scale).toBeCloseTo(4, 6);
    const back = s2w(anchorS, cur, 400, 300);
    expect(back.x).toBeCloseTo(anchorW.x, 6);
    expect(back.y).toBeCloseTo(anchorW.y, 6);
  });
});

describe('平移 / 旋转', () => {
  it('pannedView 从手势起始视图推导（含旋转）', () => {
    const start: View = { x: 10, y: 20, scale: 2, rot: Math.PI / 2 };
    const v = pannedView(start, 40, 0);
    /* 旋转 90°（c=0, sn=1）：屏幕 +x 的位移全部进世界 -y */
    expect(v.x).toBeCloseTo(10, 6);
    expect(v.y).toBeCloseTo(0, 6);
  });
  it('rotatedView 规范到 [0, 2π)', () => {
    expect(rotatedView({ ...base, rot: 0 }, -90).rot).toBeCloseTo(3 * Math.PI / 2, 6);
    expect(rotatedView({ ...base, rot: 3 * Math.PI / 2 }, 90).rot).toBeCloseTo(0, 6);
  });
  it('clampView 恢复记忆视图时钳制 scale 与 rot', () => {
    const v = clampView({ x: 1, y: 2, scale: 9999, rot: NaN });
    expect(v.scale).toBe(4000);
    expect(v.rot).toBe(0);
  });
});
