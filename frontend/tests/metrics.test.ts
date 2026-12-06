/* metrics.ts 的单测：多段线长度/面积、测量行、画布标记、两线交点与点到线段距离。 */

import { describe, expect, it } from 'vitest';
import { distToSegment, lineCross, markForEntity, measureEntity, polyMetrics } from '../src/core/metrics';

const square = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

describe('polyMetrics', () => {
  it('长度是开放折线的段和，面积是鞋带公式的绝对值', () => {
    const m = polyMetrics(square);
    expect(m.length).toBe(3);
    expect(m.area).toBe(1);
  });
});

describe('measureEntity', () => {
  it('直线给出长度/ΔX/ΔY/角度', () => {
    const info = measureEntity({ id: '1', type: 'line', layer: '0', color: null, p1: { x: 0, y: 0 }, p2: { x: 3, y: 4 } });
    expect(info.title).toBe('直线测量');
    expect(info.rows[0]).toEqual(['长度', '5.00']);
    expect(info.rows[3]).toEqual(['角度', '53.13°']);
  });
  it('圆给出半径/直径/周长/面积', () => {
    const info = measureEntity({ id: '1', type: 'circle', layer: '0', color: null, c: { x: 0, y: 0 }, r: 2 });
    expect(info.title).toBe('圆测量');
    expect(info.rows[1]).toEqual(['直径', '4.00']);
  });
  it('矩形给出宽/高/周长/面积（无论角点次序）', () => {
    const info = measureEntity({ id: '1', type: 'rect', layer: '0', color: null, p1: { x: 2, y: 2 }, p2: { x: 0, y: 1 } });
    expect(info.rows[0]).toEqual(['宽度', '2.00']);
    expect(info.rows[1]).toEqual(['高度', '1.00']);
  });
});

describe('markForEntity', () => {
  it('圆的标记带直径与半径标签', () => {
    const mark = markForEntity({ id: '1', type: 'circle', layer: '0', color: null, c: { x: 1, y: 1 }, r: 5 });
    expect(mark?.kind).toBe('circle');
    expect(mark && mark.kind === 'circle' && mark.label).toContain('Ø10.00');
  });
  it('闭合折线的标记是面积', () => {
    const mark = markForEntity({ id: '1', type: 'polyline', layer: '0', color: null, pts: square, closed: true });
    expect(mark?.kind).toBe('area');
  });
});

describe('lineCross / distToSegment', () => {
  it('两相交线给出交点，平行线返回 null', () => {
    const a = { p1: { x: 0, y: 0 }, p2: { x: 2, y: 2 } };
    const b = { p1: { x: 0, y: 2 }, p2: { x: 2, y: 0 } };
    expect(lineCross(a, b)).toEqual({ x: 1, y: 1 });
    expect(lineCross(a, { p1: { x: 0, y: 1 }, p2: { x: 2, y: 3 } })).toBeNull();
  });
  it('点到线段（非无限直线）的距离', () => {
    expect(distToSegment({ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 2, y: 0 })).toBe(1);
    expect(distToSegment({ x: 5, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 })).toBe(3);
  });
});
