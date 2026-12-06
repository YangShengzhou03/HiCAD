/* 工具与页面行的共享类型（app.ts 的 ToolName / MeasureMode / PageData 发布面）。
 * 观察器是只读的：setTool 只接受 select 与 measure，其余工具名保留给编辑模式。 */

export type ToolName = 'select' | 'line' | 'rect' | 'circle' | 'text' | 'move' | 'copy' | 'measure';
export type MeasureMode = 'distance' | 'diameter' | 'angle';
export type Theme = 'dark' | 'light';

/** 工具浮层提示（app.ts TOOL_HINT 逐字）。 */
export const TOOL_HINT: Record<ToolName, string> = {
  select: '查看模式 · 滚轮缩放 · 中键平移 · 点击测量',
  line: '指定第一点',
  rect: '指定第一个角点',
  circle: '指定圆心',
  text: '指定文字位置',
  move: '指定基点（需先选择对象）',
  copy: '指定基点（需先选择对象）',
  measure: '点击两点测距 · 点击圆测半径 · 点击闭合图形测面积'
};

/** 图层行的发布值（renderLayers 的数据面；count 是图层上的实体数）。 */
export interface LayerRow { name: string; color: string; visible: boolean; count: number }

/** 图页行的发布值（pageRows：分页文档或 PDF 覆盖层的页）。 */
export interface PageRow { index: number; name: string }
