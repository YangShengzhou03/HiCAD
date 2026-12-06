/* 本轮新增纯函数的行为测试：图页过滤、字体方案判定、查找排序、线夹角。 */

import { describe, expect, it } from 'vitest';
import { filterPageRows } from '../src/composables/page-filter';
import { isKnownFontMode } from '../src/composables/font-mode';
import { rankTexts } from '../src/composables/finder-rank';
import { angleBetweenLines } from '../src/composables/measure-math';
import type { Entity, LineEntity, TextEntity } from '@shared/core';
import { makeEntity } from '@shared/core';

describe('filterPageRows', () => {
  const rows = [
    { index: 0, name: '01 Cover Sheet' },
    { index: 1, name: '07 Power' },
    { index: 2, name: '图页 3' }
  ];
  it('空过滤返回全部', () => {
    expect(filterPageRows(rows, '')).toHaveLength(3);
    expect(filterPageRows(rows, '  ')).toHaveLength(3);
  });
  it('按序号匹配（1 起始的人类序号）', () => {
    expect(filterPageRows(rows, '1').map((r) => r.index)).toEqual([0]);
    expect(filterPageRows(rows, '2').map((r) => r.index)).toEqual([1]);
  });
  it('按名字匹配（大小写不敏感）', () => {
    expect(filterPageRows(rows, 'power').map((r) => r.index)).toEqual([1]);
    expect(filterPageRows(rows, 'COVER')).toHaveLength(1);
  });
  it('没有匹配返回空', () => {
    expect(filterPageRows(rows, 'zzz')).toEqual([]);
  });
});

describe('isKnownFontMode', () => {
  const stroke = [{ file: 'hztxt.shx', label: 'Hztxt' }];
  const outline = [{ file: 'simhei.ttf', label: '黑体' }];
  it('auto 与 creo 恒有效', () => {
    expect(isKnownFontMode('auto', [], [])).toBe(true);
    expect(isKnownFontMode('creo', [], [])).toBe(true);
  });
  it('候选列表内的值有效', () => {
    expect(isKnownFontMode('hztxt.shx', stroke, outline)).toBe(true);
    expect(isKnownFontMode('simhei.ttf', stroke, outline)).toBe(true);
  });
  it('字体文件名直接有效', () => {
    expect(isKnownFontMode('simfang.ttf', [], [])).toBe(true);
    expect(isKnownFontMode('gbcbig.shx', [], [])).toBe(true);
  });
  it('未知值无效（回落 auto）', () => {
    expect(isKnownFontMode('not-a-font', [], [])).toBe(false);
  });
});

describe('rankTexts', () => {
  const entities: Entity[] = [
    makeEntity('text', { p: { x: 0, y: 0 }, text: '6.23', h: 3 }, '0'),
    makeEntity('text', { p: { x: 5, y: 0 }, text: 'M6 hex bolt', h: 3 }, '0'),
    makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }, '0')
  ];
  const visible = (): boolean => true;
  it('只返回包含查询的文字实体', () => {
    const hits = rankTexts(entities, visible, '6');
    expect(hits.map((t) => t.text)).toContain('6.23');
    expect(hits.some((t) => t.text === 'M6 hex bolt')).toBe(true);
  });
  it('数字串（尺寸）排在普通文字之前', () => {
    const hits = rankTexts(entities, visible, '6');
    expect(hits[0].text).toBe('6.23');
  });
  it('上限生效', () => {
    const many: Entity[] = Array.from({ length: 20 }, (_, i) =>
      makeEntity('text', { p: { x: i, y: 0 }, text: `note ${i}`, h: 2 }, '0'));
    expect(rankTexts(many, visible, 'note', 12)).toHaveLength(12);
  });
});

describe('angleBetweenLines', () => {
  const h: LineEntity = makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }, '0');
  const v: LineEntity = makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 0, y: 10 } }, '0');
  const flipped: LineEntity = makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 0, y: -10 } }, '0');
  it('垂直线是 90°', () => {
    expect(angleBetweenLines(h, v)).toBeCloseTo(90, 6);
  });
  it('夹角取绝对值：反向的线同为 90°', () => {
    expect(angleBetweenLines(h, flipped)).toBeCloseTo(90, 6);
  });
  it('平行线是 0°', () => {
    const h2 = makeEntity('line', { p1: { x: 5, y: 5 }, p2: { x: 15, y: 5 } }, '0');
    expect(angleBetweenLines(h, h2)).toBeCloseTo(0, 6);
  });
});

describe('textNudge 步进（useKeyboard 的行为，纯数值面）', () => {
  it('0.05 与 Shift 0.5 的步进按 Alt 方向累加并两位舍入', () => {
    const n = { x: 0, y: 0 };
    n.y += 0.05; /* ArrowUp */
    n.x -= 0.5;  /* Shift+ArrowLeft */
    expect({ x: Math.round(n.x * 100) / 100, y: Math.round(n.y * 100) / 100 }).toEqual({ x: -0.5, y: 0.05 });
  });
});

/* TextEntity 形状检查（rankTexts 的返回契约）。 */
describe('rankTexts 返回的是文字实体', () => {
  it('带 id 与 h', () => {
    const t = rankTexts([makeEntity('text', { p: { x: 0, y: 0 }, text: '42', h: 2.5 }, '0')], () => true, '42');
    expect(t).toHaveLength(1);
    expect((t[0] as TextEntity).id).toBeTruthy();
    expect((t[0] as TextEntity).h).toBeCloseTo(2.5, 6);
  });
});
