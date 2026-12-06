/* 界面杂项的发布值：toast、拖放提示、图页面板、PDF/文本覆盖层与查找器。
 * 覆盖层的 blob/objectURL 与查找器的命中列表是普通对象状态，留在各自
 * composable 的模块作用域里；这里只存组件要渲染的镜像。 */

import { defineStore } from 'pinia';

export type DocViewKind = 'pdf' | 'image' | 'text';

export const useUiStore = defineStore('ui', {
  state: () => ({
    /** 拖放文件悬停在窗口上时的全窗口提示。 */
    dropHint: false,
    /** 图页面板（图页列表飞出层）。 */
    pagePanelOpen: false,
    pagePanelPinned: false,
    /** PDF/图片/文本覆盖层。text 内容直接发布；pdf/image 走 blob URL。 */
    docViewOpen: false,
    docViewKind: 'pdf' as DocViewKind,
    docViewText: '',
    docViewUrl: '',
    /** 覆盖层旋转（度，仅 pdf/image）。 */
    docViewRotation: 0,
    /** 图层侧栏（P5：显隐/颜色/数量）。 */
    layerPanelOpen: false,
    /** 3D 模型面板（P6）：面板开着时画布之上覆盖 three.js 视图。 */
    view3dOpen: false,
    /** 3D 面板底部一行：文件名 · 格式 · 网格数（解析中/失败也在这里说）。 */
    v3dInfo: '',
    /** 图纸是否空白（标题栏的"空白图纸"提示）。 */
    empty: true,
    /** 压缩包面板（P5）：会话 id 与条目列表。 */
    archiveId: '',
    archiveEntries: [] as Array<{ path: string; size: number }>
  })
});
