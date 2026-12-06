/* 视图命令（app.ts fitView/viewAt100/rotateCurrent 的按钮落点）。
 * 全部转发给引擎；100% 与旋转之后刷新镜像值。 */

import { engine } from './instance';
import { useViewStore } from '../stores/view';
import { useUiStore } from '../stores/ui';
import { rotateDocView } from './useDocView';

/** 适合：整张图纸铺满窗口（3D 面板打开时按钮重新取景模型 —— P5）。 */
export function fitViewAndDraw(): void {
  engine.fitView();
  engine.requestDraw();
}

/** 100% 纸张比例（96 dpi 基准）。 */
export function viewAt100(): void {
  engine.viewAt100();
  engine.requestDraw();
}

/** 旋转按钮：PDF/图片覆盖层在屏上时旋转覆盖层，否则旋转图纸并重新适合。 */
export function rotateCurrent(delta: number): void {
  if (useUiStore().docViewOpen) { rotateDocView(delta); return; }
  engine.rotate(delta);
}

/** 网格开关：网格是基底画面的一部分，开关要 bump 基底代次。 */
export function toggleGrid(): void {
  const view = useViewStore();
  view.grid = !view.grid;
  engine.settings.grid = view.grid;
  engine.bumpBase();
  engine.requestDraw();
}

/** 捕捉开关（只影响捕捉标记的查找，叠加层请求重画即可）。 */
export function toggleSnap(): void {
  const view = useViewStore();
  view.snap = !view.snap;
  engine.settings.snap = view.snap;
  engine.requestDraw();
}
