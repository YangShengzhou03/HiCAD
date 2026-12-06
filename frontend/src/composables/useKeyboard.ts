/* 键盘（app.ts bindKeys 4136-4180）：
 * Esc 退出工具/清测量（Esc 不再关闭图纸——那是"关闭"按钮的工作）；
 * Ctrl+O 打开文件、Ctrl+F 聚焦查找器、Ctrl+A 全选；
 * Alt+方向键微调文字偏移（Alt+0 复位）。 */

import { onBeforeUnmount, onMounted } from 'vue';
import { engine } from './instance';
import { clearMeasureMarks } from './useMeasure';
import { requestDraw, setTool } from './useTool';
import { setTextNudge, textNudge } from './useTextNudge';
import { toast } from './useToast';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export interface KeyboardHooks {
  /** Ctrl+O：弹开文件选择器。 */
  openPicker: () => void;
  /** Ctrl+F：聚焦查找框。 */
  focusFinder: () => void;
  /** F8：截图反馈。 */
  openFeedback?: () => void;
}

/** 全选可见实体。 */
export function selectAll(): void {
  engine.setSelection(engine.doc.entities.filter((x) => engine.doc.visible(x)).map((x) => x.id));
  requestDraw();
}

/** Alt+方向键：全部文字挪 0.05 mm（Shift 0.5 mm），对齐参考 CAD。 */
function nudgeBy(e: KeyboardEvent): void {
  const step = e.shiftKey ? 0.5 : 0.05;
  const n = textNudge();
  if (e.key === 'ArrowUp') n.y += step;
  else if (e.key === 'ArrowDown') n.y -= step;
  else if (e.key === 'ArrowLeft') n.x -= step;
  else n.x += step;
  setTextNudge({ x: Math.round(n.x * 100) / 100, y: Math.round(n.y * 100) / 100 });
  toast(t('toast.nudgeMoved', { x: textNudge().x.toFixed(2), y: textNudge().y.toFixed(2) }), 2500);
}

/** 绑定全局键盘。返回解绑函数。 */
export function bindKeys(hooks: KeyboardHooks): () => void {
  const onKeydown = (e: KeyboardEvent): void => {
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'o') { e.preventDefault(); hooks.openPicker(); }
      else if (k === 'f') { e.preventDefault(); hooks.focusFinder(); }
      else if (k === 'a') { e.preventDefault(); selectAll(); }
      return;
    }
    if (e.key === 'F8' && hooks.openFeedback) {
      e.preventDefault();
      hooks.openFeedback();
      return;
    }
    if (e.key === 'Escape') {
      /* Esc 不再关闭图纸：一次手滑的 Esc 曾把整张图纸从屏上拿走。Esc 只退出工具、
       * 丢掉半截的测量。关闭是"关闭"按钮的工作。 */
      if (engine.measureMarks.length || engine.measureInfo) { clearMeasureMarks(); return; }
      engine.preview = [];
      engine.measurePoints = [];
      engine.measureHit = null;
      engine.measureInfo = null;
      setTool('select');
      return;
    }
    if (e.altKey && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      e.preventDefault();
      nudgeBy(e);
      return;
    }
    if (e.altKey && e.key === '0') {
      e.preventDefault();
      setTextNudge({ x: 0, y: 0 });
      toast(t('toast.nudgeReset'), 2000);
      return;
    }
  };
  window.addEventListener('keydown', onKeydown);
  return () => window.removeEventListener('keydown', onKeydown);
}

/** 组件侧组合器。 */
export function useKeyboard(hooks: KeyboardHooks): void {
  let unbind: (() => void) | null = null;
  onMounted(() => {
    unbind = bindKeys(hooks);
  });
  onBeforeUnmount(() => { unbind?.(); unbind = null; });
}
