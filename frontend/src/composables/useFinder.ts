/* 查找器（app.ts runFinder/locateFinderHit/hideFinder/fitEntity 4084-4133）：
 * 尺寸标注优先（圆圈里的数字），命中定位 = 选中并放大到它。
 * 回车循环命中：X/N 计数发布给 FinderBar 显示在输入框右侧。 */

import { ref, shallowRef } from 'vue';
import { bboxOf, clamp } from '@shared/core';
import type { Entity, TextEntity } from '@shared/core';
import { engine } from './instance';
import { toast } from './useToast';
import { i18n } from '../i18n';
import { requestDraw, setTool } from './useTool';
import { rankTexts } from './finder-rank';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export { rankTexts };

/* 命中列表与游标（shallowRef：实体是引擎的普通对象）。 */
const hits = shallowRef<TextEntity[]>([]);
const finderIndex = ref(-1);

/** 查找框元素：Ctrl+F 的落点（FinderBar 注册，useKeyboard 消费）。 */
let finderInputEl: HTMLInputElement | null = null;
export function registerFinderInput(el: HTMLInputElement | null): void { finderInputEl = el; }
export function focusFinderInput(): void {
  finderInputEl?.focus();
  finderInputEl?.select();
}

/** 一个实体放大到可见（查找定位与搜索共用）。 */
export function fitEntity(e: Entity): void {
  const b = bboxOf([e]);
  if (!b) return;
  const w = Math.max(1e-6, b.x2 - b.x1);
  const h = Math.max(1e-6, b.y2 - b.y1);
  const pad = 140;
  engine.view.scale = clamp(Math.min((engine.cw - pad) / w, (engine.ch - pad) / h), 0.01, 6);
  engine.view.x = (b.x1 + b.x2) / 2;
  engine.view.y = (b.y1 + b.y2) / 2;
  engine.fitMode = false;
  requestDraw();
}

/** 跑一次查找：命中就定位第一个，并保留命中列表（回车从这继续往后循环）。 */
export function runFinder(query: string): void {
  const q = query.trim().toLowerCase();
  if (!q) { hideFinder(); return; }
  const found = rankTexts(engine.doc.entities, (x) => engine.doc.visible(x), q, 200);
  hits.value = found;
  if (!found.length) {
    finderIndex.value = -1;
    toast(t('finder.notFound'), 2200);
    return;
  }
  gotoHit(0);
}

/** 定位第 index 个命中：选中 + 放大；绝不清空命中列表（否则回车循环就断了）。 */
function gotoHit(index: number): void {
  const list = hits.value;
  if (index < 0 || index >= list.length) return;
  const e = list[index];
  engine.setSelection([e.id]);
  fitEntity(e);
  finderIndex.value = index;
  setTool('select');
  requestDraw();
}

/** 关闭结果：清空命中与计数（Esc / 清空输入时调用）。 */
export function hideFinder(): void {
  hits.value = [];
  finderIndex.value = -1;
}

/** 回车/按钮：从当前命中往后循环（X/N 里的 X 随之前进）。 */
export function stepFinder(): void {
  const list = hits.value;
  if (!list.length) return;
  const next = finderIndex.value < 0 ? 0 : (finderIndex.value + 1) % list.length;
  gotoHit(next);
}

/** FinderBar 的 X/N 计数数据源（响应式：hits 与游标索引，均 0 基）。 */
export const finderHitsRef = hits;
export const finderIndexRef = finderIndex;
