/* 引擎与画布的绑定（app.ts sizeCanvas/onWrapResize 段）：
 * ResizeObserver 去抖，把 resize 事件流压成一次重栅格化。
 * sizeCanvasNow() 导出为模块级函数，让宿主桥（visibilitychange）与调试工具
 * 在组件外也能要求一次即时重栅格化。 */

import { onBeforeUnmount, onMounted, type Ref } from 'vue';
import { engine } from './instance';
import { useViewStore } from '../stores/view';

let wrapEl: HTMLElement | null = null;
let resizeTimer = 0;
let observer: ResizeObserver | null = null;

/* 拖动或最大化窗口时每帧都会触发一次 resize。在这股事件流里栅格化正是最大化/还原
 * 卡顿的来源：浏览器会免费缩放旧位图，因此只在事件流停止后才取尺寸。托盘恢复产生的
 * resize 同理。 */
function onWrapResize(): void {
  if (resizeTimer) window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => { resizeTimer = 0; sizeCanvasNow(); }, 80);
}

/** 立即按容器现尺寸重栅格化（□ 按钮、页切换、从最小化恢复）。 */
export function sizeCanvasNow(): void {
  if (!wrapEl) return;
  const r = wrapEl.getBoundingClientRect();
  /* 布局刚收起条带的一帧可能报出零尺寸：栅格化它会把图纸塞进 0 px。保留上一次的
   * 好画面，ResizeObserver 会带着真实尺寸再来。 */
  if (r.width < 8 || r.height < 8) return;
  engine.resize(r.width, r.height);
}

/**
 * 挂 canvas（组件 onMounted 里调用）。wrap 尺寸变化 → 去抖重栅格化；
 * 组件卸载 → detach 引擎并停掉观察器。
 */
export function useCanvasEngine(canvasRef: Ref<HTMLCanvasElement | null>, wrapRef: Ref<HTMLElement | null>): void {
  const view = useViewStore();
  onMounted(() => {
    const canvas = canvasRef.value;
    wrapEl = wrapRef.value;
    if (!canvas) return;
    /* CAD 图纸一律深色开场（boot 的 bgTheme='dark'）：上一个文件里切过浅色
     * 不决定下一个文件怎么开。 */
    engine.setTheme(view.bgTheme);
    engine.attach(canvas);
    sizeCanvasNow();
    if (wrapEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onWrapResize);
      observer.observe(wrapEl);
    }
    void document.fonts.ready.then(() => engine.requestDraw());
  });
  onBeforeUnmount(() => {
    observer?.disconnect();
    observer = null;
    engine.detach();
    wrapEl = null;
  });
}

/** 切换背景主题（工具栏按钮）：墨色随底色全部改变，基底画面要重画。
 *  深色/浅色是按文件的开关：切换不写默认值，下一个文件仍深色开场（boot 的行为）。 */
export function applyTheme(theme: 'dark' | 'light'): void {
  const view = useViewStore();
  view.bgTheme = theme;
  engine.setTheme(theme);
}
