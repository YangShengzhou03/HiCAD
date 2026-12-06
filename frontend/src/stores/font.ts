/* 字体方案的发布值：下拉框的候选（笔画字体/系统字体）与当前方案。
 * 方案按图纸记忆（localStorage hicad.fontMode.<name>，opener.fontModeFor 读取）；
 * 切换重转换在 composables/useFonts.ts。 */

import { defineStore } from 'pinia';
import type { FontChoice } from '../api/client';

export const useFontStore = defineStore('font', {
  state: () => ({
    /** 'auto' = 图纸原样；'creo' = CreoView 配对；否则字体文件名。 */
    fontMode: 'auto',
    /** 重转换进行中（下拉框的 busy 态）。 */
    busy: false,
    /** HiCAD 自带的工程字（笔画字体）。 */
    strokeChoices: [] as FontChoice[],
    /** 系统里安装的轮廓字体。 */
    outlineChoices: [] as FontChoice[]
  })
});
