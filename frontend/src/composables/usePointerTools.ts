/* 画布指针交互（app.ts bindCanvas 2633-2748 与 findSnap/effectivePoint）：
 * 中键/Alt 左键平移、左键拖动平移、滚轮平滑缩放、select 单击拾取、measure 单击测量。
 * 视图变换全部走引擎方法（beginPan/movePan/endPan/zoomAt），点变换走 core/coords
 * 的纯函数；平移的屏幕起点与手势光标在这里管理（引擎只存视图，不知道屏幕点）。 */

import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { dist, snapPoints } from '@shared/core';
import type { Pt, SnapPoint } from '@shared/core';
import { viewMapper } from '../core/coords';
import { engine } from './instance';
import { useToolStore } from '../stores/tool';
import { measureClick, pickSelect } from './useMeasure';
import { requestDraw } from './useTool';

interface DragState { start: Pt; moved: boolean; additive: boolean }

/* 滚轮缩放方向（设置 → 操作设置里选）：'up' 默认向上放大；'down' 反向。
 * 存 localStorage，与主题等偏好同一套习惯。 */
const WHEEL_KEY = 'hicad.wheelZoom';

export function wheelZoomDir(): 'up' | 'down' {
  try { return localStorage.getItem(WHEEL_KEY) === 'down' ? 'down' : 'up'; } catch { return 'up'; }
}

export function setWheelZoomDir(dir: 'up' | 'down'): void {
  try { localStorage.setItem(WHEEL_KEY, dir); } catch { /* 隐私模式忽略 */ }
}

let drag: DragState | null = null;
/* 平移手势的屏幕起点：movePan 需要它算位移；抬起即清。 */
let panScreenStart: Pt | null = null;
let unbind: (() => void) | null = null;
/* 光标走响应式 ref（CanvasStage 绑定 :style），手势期间改写它。 */
let cursorRef: Ref<string> | null = null;

function setCursor(value: string): void {
  if (cursorRef) cursorRef.value = value;
}

function toolCursor(): string {
  return useToolStore().tool === 'select' ? 'grab' : 'crosshair';
}

function screenPt(e: PointerEvent | WheelEvent, canvas: HTMLCanvasElement): Pt {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function worldPt(p: Pt): Pt {
  return viewMapper(engine.view, engine.cw, engine.ch).s2w(p);
}

/** 捕捉：工具 armed 时才找（select 是观察模式，不打捕捉标记）。 */
function findSnap(w: Pt): SnapPoint | null {
  if (!engine.settings.snap) return null;
  const tol = 10 / engine.view.scale;
  let best: SnapPoint | null = null;
  let bd = tol;
  for (const e of engine.doc.entities) {
    if (!engine.doc.visible(e)) continue;
    for (const sp of snapPoints(e)) {
      const d = dist(sp.p, w);
      if (d < bd) { bd = d; best = sp; }
    }
  }
  return best;
}

function panBy(s: Pt, start: Pt): void {
  engine.movePan(s.x - start.x, s.y - start.y);
  setCursor('grabbing');
  requestDraw();
}

/** bindCanvas 全套（pointerdown/move/up、wheel、contextmenu）。返回解绑函数。 */
export function bindCanvas(canvas: HTMLCanvasElement): () => void {
  const tool = useToolStore();

  const onContextMenu = (e: Event): void => e.preventDefault();

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      panScreenStart = screenPt(e, canvas);
      engine.beginPan();
      canvas.setPointerCapture(e.pointerId);
      setCursor('grabbing');
      return;
    }
    if (e.button !== 0) return;
    drag = { start: screenPt(e, canvas), moved: false, additive: e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent): void => {
    const s = screenPt(e, canvas);
    engine.cursor = s;
    if (panScreenStart) {
      panBy(s, panScreenStart);
      return;
    }
    if (drag) {
      const dx = s.x - drag.start.x;
      const dy = s.y - drag.start.y;
      if (Math.hypot(dx, dy) > 7) drag.moved = true;
      if (drag.moved) {
        /* 左键拖动就是平移（观察器的手势语言）；平移吞掉拖动的其余含义 */
        panScreenStart = drag.start;
        engine.beginPan();
        panBy(s, panScreenStart);
        return;
      }
    }
    const w = worldPt(s);
    if (tool.tool !== 'select') engine.snap = findSnap(w);
    else engine.snap = null;
    /* 裸光标移动不请求整帧：捕捉标记与预览只存在于工具 armed 时。整帧每动一次
     * 就让 31 000 实体的图纸以鼠标速度重画 —— 看起来就是光标在抖。 */
    if (tool.tool !== 'select' || engine.snap || drag) requestDraw();
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (panScreenStart) {
      panScreenStart = null;
      engine.endPan();
      drag = null;
      engine.selectionBox = null;
      setCursor(toolCursor());
      /* 平移结束立即 settle（旧 pointerup 的行为），不等 220 ms 静默期 */
      engine.endInteraction();
      return;
    }
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.moved) return;
    const w = worldPt(screenPt(e, canvas));
    if (tool.tool === 'select') {
      pickSelect(w, d.additive);
    } else if (tool.tool === 'measure') {
      measureClick(w);
    }
  };

  const onWheel = (e: WheelEvent): void => {
    /* 空白图纸（没有实体）不缩放：否则没打开文件也能把视图滚来滚去。 */
    if (!engine.doc.entities.length) return;
    e.preventDefault();
    /* 设置里可选滚轮方向：dir 记录"放大"用哪个滚轮方向（默认向上放大）。
     * 滚轮向下 deltaY>0 时 2D 的 scale 会增大（放大），所以默认档要取反。 */
    engine.zoomAt(screenPt(e, canvas), wheelZoomDir() === 'down' ? e.deltaY : -e.deltaY, e.deltaMode);
  };

  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return () => {
    canvas.removeEventListener('contextmenu', onContextMenu);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
  };
}

/**
 * 组件侧的组合器：绑定指针事件、按工具切换光标。返回响应式光标样式。
 */
export function usePointerTools(canvasRef: Ref<HTMLCanvasElement | null>): Ref<string> {
  const cursorStyle = ref<string>('grab');
  const tool = useToolStore();
  cursorRef = cursorStyle;
  watch(() => tool.tool, () => {
    if (panScreenStart) return;
    cursorStyle.value = toolCursor();
  });
  onMounted(() => {
    const canvas = canvasRef.value;
    if (!canvas) return;
    unbind = bindCanvas(canvas);
    cursorStyle.value = toolCursor();
  });
  onBeforeUnmount(() => {
    unbind?.();
    unbind = null;
    if (cursorRef === cursorStyle) cursorRef = null;
  });
  return cursorStyle;
}
