/* 渲染引擎的单例（app.ts 的全局 state + canvas 的等价物）。
 * 引擎是普通对象，绝不放进 Pinia：Pinia 的响应式代理会让每一帧的路径构建
 * 都穿过 proxy。Vue 侧只经 stores 发布它的镜像值。 */

import { ViewerEngine } from '../core/engine/engine';

const params = new URLSearchParams(window.location.search);

/* ?raster=N 强制栅格比例（测量与 A/B 对照）；?nosnap=1 关半像素吸附；其余
 * 参数逐字对齐 app.ts 的 HARDEN/TEXT_PEN/FIT_PAD 读取。 */
function num(name: string, fallback: number): number {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

export const engine = new ViewerEngine(undefined, {
  fitPad: num('fitpad', 8),
  harden: num('harden', 1.4),
  textPen: num('textpen', 0.2),
  maxwOn: params.get('maxw') !== '0',
  forcedRaster: num('raster', 0),
  nosnap: params.get('nosnap') === '1',
  debug: params.get('debug') === '1'
});

/** 一次解析的 URL 参数集（main.ts / 各 composable 复用，不重复读 location）。 */
export const urlParams: URLSearchParams = params;
