/* window 上的全局接口（app.ts 的 HiCAD 脚本接口；HiCADDebug/HiCADFeedback 由
 * core/debug.ts 挂载）。 */

import type { DocData } from '@shared/core';
import type { ToolName } from '../stores/types';

export interface HiCadApi {
  load: (url: string) => Promise<void>;
  loadData: (data: DocData, name?: string) => void;
  fit: () => void;
  setTool: (tool: ToolName) => void;
  getDoc: () => ReturnType<import('@shared/core').Doc['serialize']>;
}

declare global {
  interface Window {
    HiCAD?: HiCadApi;
    __hicadBooted?: boolean;
    __probeDone?: boolean;
    HiCADStrip?: unknown;
  }
}

export {};
