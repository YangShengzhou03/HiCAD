/* 测量结果的发布值：测量框里显示的行（measureEntity / measureClick 的产物）与
 * 已落下的标记数。标记与进行中的点属于引擎绘制状态（engine.measureMarks 等），
 * 不进 Pinia —— 绘制循环每帧读它们。 */

import { defineStore } from 'pinia';
import type { MeasureInfo } from '../core/metrics';
import type { MeasureMode } from './types';

export const useMeasureStore = defineStore('measure', {
  state: () => ({
    mode: 'distance' as MeasureMode,
    /** 测量框内容（标题 + 行）；null = 没有可显示的测量。 */
    info: null as MeasureInfo | null,
    /** 3D 测量的一行文字（view3d 的产物）：3D 面板开着时测量框显示它。 */
    info3d: '' as string,
    /** 已落下的测量标记数（"清除测量"按钮的可用性）。 */
    marksCount: 0
  })
});
