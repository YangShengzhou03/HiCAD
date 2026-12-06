/* pen.ts 的单测：颜色适配、设备像素笔、半像素中心、弦数与 Creo 图层判定。 */

import { describe, expect, it } from 'vitest';
import { Doc } from '@shared/core';
import {
  adaptColor, chordsFor, cssPen, cssPenUniform, creoPenSheet, devPenFor, isCreoDrawing,
  snapCenter, spansSheet, SELECT_INK
} from '../src/core/engine/pen';
import type { PenContext } from '../src/core/engine/pen';

function ctx(over: Partial<PenContext> = {}): PenContext {
  return { doc: new Doc(), dpr: 1, geoBold: true, extent: null, creo: false, ...over };
}

describe('adaptColor', () => {
  it('深色主题原样返回', () => {
    expect(adaptColor('#f2f5fa', 'dark')).toBe('#f2f5fa');
  });
  it('浅色主题把过亮的墨压暗（l > 0.6 → 0.32）', () => {
    expect(adaptColor('#ffffff', 'light')).toBe('#525252');
  });
  it('非六位十六进制原样返回', () => {
    expect(adaptColor('#fff', 'light')).toBe('#fff');
    expect(adaptColor('red', 'light')).toBe('red');
  });
});

describe('snapCenter', () => {
  it('奇数笔跨在半像素中心（k+0.5 设备）', () => {
    expect(snapCenter(10.3, 1, 2)).toBe(10.25);
    expect(snapCenter(10.3, 1, 1)).toBe(10.5);
  });
  it('偶数笔画住一对像素（整数中心）', () => {
    expect(snapCenter(10.3, 2, 2)).toBe(10.5);
  });
});

describe('chordsFor', () => {
  it('小圆下限 8 段，大圆上限 72 段', () => {
    expect(chordsFor(0)).toBe(8);
    expect(chordsFor(0.1)).toBe(8);
    expect(chordsFor(1e6)).toBe(72);
  });
  it('半径越大弦数越多', () => {
    expect(chordsFor(4)).toBeLessThan(chordsFor(40));
  });
});

describe('penWidth / devPenFor', () => {
  it('hair 请求一设备像素', () => {
    const doc = new Doc();
    const e = { id: '1', type: 'line' as const, layer: '0', color: null, w: 'hair' as const, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } };
    expect(devPenFor(e, { doc, dpr: 2, geoBold: true, extent: null, creo: true })).toBe(1);
  });
  it('Creo 几何图层 ×1.5，注释图层保持基准', () => {
    const extent = { x1: 0, y1: 0, x2: 420, y2: 297 };
    const geo = { id: '1', type: 'line' as const, layer: '20_ALL_FEATURES', color: null, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    const ann = { id: '2', type: 'line' as const, layer: '51__DRAFT_DIMS', color: null, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    const c = ctx({ geoBold: true, creo: true, extent });
    expect(devPenFor(geo, c)).toBe(2);
    expect(devPenFor(ann, c)).toBe(1);
  });
  it('图层 0 上横跨整图的线是图框，不加粗', () => {
    const extent = { x1: 0, y1: 0, x2: 420, y2: 297 };
    const frame = { id: '1', type: 'line' as const, layer: '0', color: null, p1: { x: 0, y: 0 }, p2: { x: 420, y: 0 } };
    const edge = { id: '2', type: 'line' as const, layer: '0', color: null, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    const c = ctx({ geoBold: true, creo: true, extent });
    expect(devPenFor(frame, c)).toBe(1);
    expect(devPenFor(edge, c)).toBe(2);
    expect(spansSheet(frame, extent)).toBe(true);
    expect(spansSheet(edge, extent)).toBe(false);
  });
  it('cssPen 是设备笔除以 dpr', () => {
    const e = { id: '1', type: 'line' as const, layer: '9', color: null, w: 2, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } };
    expect(cssPen(e, ctx({ dpr: 2 }))).toBe(1);
  });
  it('cssPenUniform 整图一支笔（Creo 加粗 ×1.5，先量化到整设备像素）', () => {
    /* Math.round(1 × 1 × 1.5) = 2：与 app.ts 的 devPenFor/cssPenUniform 一致 */
    expect(cssPenUniform(ctx({ dpr: 1, geoBold: true, creo: true }))).toBe(2);
    expect(cssPenUniform(ctx({ dpr: 2, geoBold: false }))).toBe(0.5);
  });
});

describe('Creo 判定', () => {
  it('creoPenSheet 依据图层组', () => {
    const doc = new Doc();
    doc.layers = [{ name: '0', color: '#fff', visible: true }, { name: '51__DRAFT_DIMS', color: '#fff', visible: true }];
    expect(creoPenSheet(doc)).toBe(true);
    const plain = new Doc();
    plain.layers = [{ name: '0', color: '#fff', visible: true }];
    expect(creoPenSheet(plain)).toBe(false);
  });
  it('isCreoDrawing：仿宋字体的图纸视为宋体图纸', () => {
    const doc = new Doc();
    doc.entities = [{ id: '1', type: 'text', layer: '0', color: null, p: { x: 0, y: 0 }, text: 'x', h: 3, fontFile: 'simfang.ttf' }];
    expect(isCreoDrawing(doc)).toBe(true);
  });
  it('SELECT_INK 与旧实现一致', () => {
    expect(SELECT_INK).toBe('#ff9f43');
  });
});
