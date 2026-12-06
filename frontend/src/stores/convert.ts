/* 转换器对话框的发布值（src/web/convert.ts 的状态面）。
 * 文件列表、输出文件夹标签、进度与计时是组件要渲染的镜像；
 * 目录句柄、IndexedDB 与 ZIP 打包留在 composables/useConvert.ts。 */

import { defineStore } from 'pinia';

export interface ConvertFileRow { name: string; size: number }

export const useConvertStore = defineStore('convert', {
  state: () => ({
    /** 对话框可见。 */
    open: false,
    /** 转换批次进行中（开始按钮禁用）。 */
    busy: false,
    /** 选中的输入文件（多选）。 */
    files: [] as ConvertFileRow[],
    /** 输出文件夹标签：'' = 未选择；'下载到本机' = 无文件夹能力时的展示。 */
    outLabel: '未选择',
    /** 记住的文件夹句柄可用（写盘），否则走下载/ZIP。 */
    outReady: false,
    /** 当前浏览器有没有「选择文件夹」能力（File System Access API）。 */
    canPickFolder: true,
    /** 进度行："2/5：xx.dwg" 或完成摘要。 */
    progressText: '—',
    /** 进度条百分比（0-100；-1 = 未开始）。 */
    progressPct: -1,
    /** 计时读数 "MM:SS.d"。 */
    elapsedLabel: '00:00.0',
    /** 本批失败清单（"文件：原因"）。 */
    failures: [] as string[]
  }),
  getters: {
    /** 文件标签（convert.ts updateFileLabel）：1 个显名字，多个显前两个。 */
    fileLabel(state): string {
      if (!state.files.length) return '未选择';
      if (state.files.length === 1) return state.files[0].name;
      const head = state.files.slice(0, 2).map((f) => f.name).join('、');
      return `${state.files.length} 个文件：${head}${state.files.length > 2 ? ' …' : ''}`;
    },
    hasFailures(state): boolean { return state.failures.length > 0; }
  }
});
