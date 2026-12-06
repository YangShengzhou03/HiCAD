/* 宿主环境（URL 契约，README 9.1）：
 *   standalone=1  本页是应用窗口（带标题栏按钮，可请求宿主退出）
 *   taskbar=1     从开始菜单启动：页面不画标题栏
 *   embed=1       嵌入页（启动器 iframe 或在线预览）
 * 由 main.ts 在装配时写入；hostStore 不持有桥本身。 */

import { defineStore } from 'pinia';

export const useHostStore = defineStore('host', {
  state: () => ({
    standalone: false,
    hasTitlebar: true,
    embed: false,
    /** 启动器转交的待打开文件正在打开（Explorer 里双击另一张图纸）。 */
    pendingOpen: false
  })
});
