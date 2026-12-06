/* 工具状态机（app.ts setTool 的发布面）：当前工具、测量模式与浮动提示。
 * 观察器只读，setTool 的拒绝逻辑在 composables/useTool.ts 的 setTool()。 */

import { defineStore } from 'pinia';
import type { MeasureMode, ToolName } from './types';

export const useToolStore = defineStore('tool', {
  state: () => ({
    tool: 'select' as ToolName,
    /** 测量子模式（距离/直径/角度），3D 面板打开时由同一组按钮驱动模型测量。 */
    measureMode: 'distance' as MeasureMode,
    /** 3D 测量：3D 面板打开时 armed 的模型测量（P5 接入 view3d）。 */
    measureMode3d: null as '3d-distance' | '3d-diameter' | null,
    /** 只在有话要说时存在的提示条；空串 = 不显示。 */
    hint: '',
    /** 文字编辑框是否打开（编辑模式用，观察器恒 false）。 */
    textEditOpen: false
  })
});
