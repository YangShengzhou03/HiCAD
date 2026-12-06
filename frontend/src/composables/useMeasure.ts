/* 测量交互（app.ts measureClick/pickLine/pickCircle/finishMeasureLength/clearMeasureMarks）。
 * 进行中的点、命中的实体与标记写在引擎上（绘制循环每帧读它们），结果行发布到
 * measureStore 供测量框显示。 */

import { dist, deg, fmt, hitTest } from '@shared/core';
import type { CircleEntity, Entity, LineEntity, Pt } from '@shared/core';
import { distToSegment, lineCross, markForEntity, measureEntity } from '../core/metrics';
import { engine } from './instance';
import type { MeasureMark } from '../core/metrics';
import { useMeasureStore } from '../stores/measure';
import { useToolStore } from '../stores/tool';
import { clearHint, requestDraw, setHint, setTool } from './useTool';
import { angleBetweenLines } from './measure-math';

export { angleBetweenLines };

function resetMeasureState(): void {
  engine.measurePoints = [];
  engine.measureHit = null;
}
export { resetMeasureState };

function pushMeasureMark(mark: MeasureMark): void {
  engine.measureMarks.push(mark);
  useMeasureStore().marksCount = engine.measureMarks.length;
}

function publishInfo(): void {
  useMeasureStore().info = engine.measureInfo;
}

/** 清掉所有测量痕迹（工具栏的"清除测量" / Esc）。 */
export function clearMeasureMarks(): void {
  clearMeasureAll();
  clearHint();
  requestDraw();
}

/** 无声清空：页切换/换文档时直接重置，不改提示。 */
export function clearMeasureAll(): void {
  engine.measureMarks = [];
  engine.measureHit = null;
  engine.measureInfo = null;
  engine.measurePoints = [];
  const store = useMeasureStore();
  store.info = null;
  store.marksCount = 0;
}

function pickLineNear(w: Pt): LineEntity | null {
  let best: LineEntity | null = null;
  let bestD = 8 / engine.view.scale;
  for (const e of engine.doc.entities) {
    if (e.type !== 'line' || !engine.doc.visible(e)) continue;
    const d = distToSegment(w, e.p1, e.p2);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

function pickCircleNear(w: Pt): CircleEntity | null {
  let best: CircleEntity | null = null;
  let bestD = 10 / engine.view.scale;
  for (const e of engine.doc.entities) {
    if (e.type !== 'circle' || !engine.doc.visible(e)) continue;
    const d = Math.abs(dist(w, e.c) - e.r);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

function finishMeasureLength(p2: Pt): void {
  const p1 = engine.measurePoints[0];
  let angle = deg(Math.atan2(p2.y - p1.y, p2.x - p1.x));
  while (angle < 0) angle += 360;
  pushMeasureMark({ kind: 'line', a: p1, b: p2, label: '长度 ' + fmt(dist(p1, p2)) });
  engine.measureInfo = {
    title: '距离测量',
    rows: [['距离', fmt(dist(p1, p2))], ['ΔX', fmt(p2.x - p1.x)], ['ΔY', fmt(p2.y - p1.y)], ['角度', fmt(angle) + '°']]
  };
  engine.measurePoints = [];
  publishInfo();
  setHint('测量完成 · 继续单击测量');
  requestDraw();
}

/** 测量模式的单击：距离两点、直径点圆周、角度两条线。 */
export function measureClick(w: Pt): void {
  const measure = useMeasureStore();
  const mode = measure.mode;

  if (mode === 'distance') {
    if (!engine.measurePoints.length) {
      engine.measurePoints = [w];
      engine.measureHit = null;
      engine.measureInfo = null;
      publishInfo();
      setHint('已选择第一点 · 请选择第二点');
      requestDraw();
      return;
    }
    finishMeasureLength(w);
    return;
  }

  if (mode === 'diameter') {
    const circle = pickCircleNear(w);
    if (!circle) { setHint('请点击一个圆'); return; }
    engine.measureHit = circle.id;
    engine.measureInfo = measureEntity(circle);
    const mark = markForEntity(circle);
    if (mark) pushMeasureMark(mark);
    publishInfo();
    setHint('已测直径 · 继续点击圆测量');
    requestDraw();
    return;
  }

  const line = pickLineNear(w);
  if (!line) { setHint('请点击一条线'); return; }
  if (!engine.measureHit) {
    engine.measureHit = line.id;
    engine.measurePoints = [w];
    engine.measureInfo = null;
    publishInfo();
    setHint('已选择第一条线 · 请选择第二条线');
    requestDraw();
    return;
  }
  const l1 = engine.doc.byId(engine.measureHit) as LineEntity | undefined;
  if (!l1 || l1.type !== 'line' || l1.id === line.id) { setHint('请点击另一条线'); return; }
  const angle = angleBetweenLines(l1, line);
  const vtx = lineCross(l1, line) || engine.measurePoints[0] || w;
  const a = dist(vtx, l1.p1) > dist(vtx, l1.p2) ? l1.p1 : l1.p2;
  const b = dist(vtx, line.p1) > dist(vtx, line.p2) ? line.p1 : line.p2;
  pushMeasureMark({ kind: 'angle', v: vtx, a, b, label: '角度 ' + fmt(angle) + '°' });
  engine.measureInfo = {
    title: '角度测量',
    rows: [
      ['夹角', fmt(angle) + '°'],
      ['线1', fmt(deg(Math.atan2(l1.p2.y - l1.p1.y, l1.p2.x - l1.p1.x))) + '°'],
      ['线2', fmt(deg(Math.atan2(line.p2.y - line.p1.y, line.p2.x - line.p1.x))) + '°']
    ]
  };
  engine.measureHit = null;
  engine.measurePoints = [];
  publishInfo();
  setHint('已测角度 · 继续点击两条线测量');
  requestDraw();
}

/** 测量按钮（距离/直径/角度）：arm 工具并提示下一步。 */
export function setMeasureMode(mode: 'distance' | 'diameter' | 'angle'): void {
  const tool = useToolStore();
  const measure = useMeasureStore();
  tool.measureMode3d = null;
  measure.mode = mode;
  resetMeasureState();
  engine.measureInfo = null;
  publishInfo();
  setTool('measure');
  setHint(mode === 'distance' ? '点击两点测距 · 点击测量' : mode === 'diameter' ? '点击圆周测直径' : '点击两条线测夹角');
}

/** 点击拾取（select 工具）：shift 加选/减选，空点清空选择。 */
export function pickSelect(w: Pt, additive: boolean): void {
  const tol = 7 / engine.view.scale;
  let hit: Entity | null = null;
  for (let i = engine.doc.entities.length - 1; i >= 0; i--) {
    const e = engine.doc.entities[i];
    if (!engine.doc.visible(e)) continue;
    if (hitTest(e, w, tol)) { hit = e; break; }
  }
  if (!hit) {
    if (!additive) engine.setSelection([]);
  } else if (additive) {
    const next = new Set(engine.selection);
    if (next.has(hit.id)) next.delete(hit.id);
    else next.add(hit.id);
    engine.setSelection(next);
  } else {
    engine.setSelection([hit.id]);
  }
  requestDraw();
}
