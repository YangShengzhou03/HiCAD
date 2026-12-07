/* 全局主题（深色 / 浅色）：Element Plus 的 `html.dark` + 画布 / 3D 背景统一切换，
 * 选择记在 localStorage，下次启动（以及 index.html 的首屏内联脚本）直接恢复。 */
import { applyTheme } from './useCanvasEngine';
import { apply3dTheme } from './use3d';

export type UiTheme = 'dark' | 'light';

const KEY = 'hicad.theme';

function read(): UiTheme {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** 主题切换：UI（Element Plus dark 类）+ 画布 + 3D 一起换。 */
export function applyUiTheme(theme: UiTheme, persist = true): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  if (persist) {
    try { localStorage.setItem(KEY, theme); } catch { /* 隐私模式忽略 */ }
  }
  applyTheme(theme);
  apply3dTheme();
}

/** 启动时恢复上次的主题（不重复写存储）。 */
export function initUiTheme(): void {
  applyUiTheme(read(), false);
}

/* ---------------- 圆形揭示过渡（View Transition API） ----------------
 * 从点击位置冒出一个圆放大铺满（切深色），切回浅色时旧主题的圆圈缩回点击位置。
 * 浏览器不支持 View Transition 时退化为直接切换。 */

/** 最近一次指针按下的位置（capture 在 window 上，任何触发主题切换的控件都能拿到）。 */
let lastPointer: { x: number; y: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => { lastPointer = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });
}

type ViewTransitionDoc = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> };
};

/** 用户点击触发的主题切换：带圆形揭示动画。程序化恢复主题（启动）仍走 applyUiTheme。 */
export function applyUiThemeAnimated(theme: UiTheme): void {
  const doc = document as ViewTransitionDoc;
  const point = lastPointer;
  if (!doc.startViewTransition || !point) { applyUiTheme(theme); return; }
  const { x, y } = point;
  /* 从点击点出发能盖住全屏的最大半径 */
  const maxR = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  /* 深色=新视图从点放大铺满；浅色=旧视图缩回点里收走（此时必须把 old 提到顶层，
   * 否则它被上层不透明的 new 挡住，动画等于没跑）。 */
  const expanding = theme === 'dark';
  const root = document.documentElement;
  if (!expanding) root.classList.add('vt-shrink');
  const vt = doc.startViewTransition(() => applyUiTheme(theme));
  void vt.ready.then(() => {
    const anim = root.animate(
      {
        clipPath: expanding
          ? [`circle(0px at ${x}px ${y}px)`, `circle(${maxR}px at ${x}px ${y}px)`]
          : [`circle(${maxR}px at ${x}px ${y}px)`, `circle(0px at ${x}px ${y}px)`]
      },
      {
        duration: 480,
        easing: 'ease-in-out',
        pseudoElement: expanding ? '::view-transition-new(root)' : '::view-transition-old(root)'
      }
    );
    /* 收圈方向要把 `html.vt-shrink` 一直保留到动画真正结束：ready 只表示新快照已捕获、
     * 动画刚起步（约 480ms），此时摘掉类，old 快照立刻掉回 new 下面，整屏会瞬间闪成
     * 新主题（肉眼看到的就是"暗变亮没有动画"）。 */
    return anim.finished.catch(() => { /* 动画被打断也走 finally 清理 */ });
  }).catch(() => { /* 过渡被打断（快速连点/切页）就算了，主题已经切好 */ })
    .finally(() => { root.classList.remove('vt-shrink'); });
}
