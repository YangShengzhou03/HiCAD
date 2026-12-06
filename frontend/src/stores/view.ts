/* 视图的发布值：背景主题与网格/捕捉开关。
 * 视图本体（engine.view）是引擎私有状态，缩放/适合等读数直接走引擎；
 * 这里只存开关类偏好，由开关处理函数刷新。 */

import { defineStore } from 'pinia';
import type { Theme } from './types';

export const useViewStore = defineStore('view', {
  state: () => ({
    /** 背景主题（CAD 图纸一律深色开场）。 */
    bgTheme: 'dark' as Theme,
    grid: false,
    snap: true
  })
});
