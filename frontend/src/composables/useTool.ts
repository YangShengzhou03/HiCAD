/* 工具状态机（app.ts setTool/setHint）与浮动提示。
 * 观察器只读：非 select/measure 的工具一律拒绝 —— 状态机的其余分支（pending、
 * preview、文字编辑框）属于编辑模式，观察器里不再存在。 */

import { engine } from './instance';
import { TOOL_HINT } from '../stores/types';
import type { ToolName } from '../stores/types';
import { useToolStore } from '../stores/tool';
import { useMeasureStore } from '../stores/measure';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/** 只在有话要说时存在的提示条（空闲时没有常驻的 chip）。 */
export function setHint(text: string): void {
  const tool = useToolStore();
  const msg = String(text || '').trim();
  tool.hint = msg;
}

/** 切换工具：清掉半截的测量与提示；光标由视图层按 store.tool 绑定。 */
export function setTool(name: ToolName): void {
  const tool = useToolStore();
  const measure = useMeasureStore();
  const readonly = true;
  if (readonly && name !== 'select' && name !== 'measure') return;
  tool.textEditOpen = false;
  tool.tool = name;
  engine.preview = [];
  engine.measurePoints = [];
  engine.measureHit = null;
  engine.measureInfo = null;
  measure.info = null;
  setHint(name === 'select' ? '' : t(TOOL_HINT[name] || ''));
  requestDraw();
}

/** 提示条归空（工具完成一次动作后调用方决定说什么）。 */
export function clearHint(): void { setHint(''); }

export function requestDraw(): void { engine.requestDraw(); }
