/* 调试宿主（app.ts HiCADDebug 的 state/stats/probe 装配）：
 * core/debug.ts 定义契约（DebugHost），这里给出实现并安装 ——
 * tools/*.mjs 依赖的形状不变。 */

import { api, fetchJson } from '../api/client';
import { installDebug, markProbeDone } from '../core/debug';
import type { DebugHost } from '../core/debug';
import { engine, urlParams } from './instance';
import { toast } from './useToast';
import { sizeCanvasNow } from './useCanvasEngine';
import { loadEmbedData, loadFile } from './useFileOpen';
import { loadPages, showPage, loadedPageCount } from './usePagedDoc';
import { fitViewAndDraw } from './useViewCommands';
import { useDocStore } from '../stores/doc';
import { useToolStore } from '../stores/tool';
import type { Entity } from '@shared/core';

/** /api/probe-report 的请求体：页码、视图、前几个文字 run。 */
export function probeBody(): Record<string, unknown> {
  const doc = useDocStore();
  const texts = engine.doc.entities.filter((e) => e.type === 'text').slice(0, 6)
    .map((e) => {
      const t = e as { text: string; p: { x: number; y: number }; h: number };
      return { text: String(t.text).slice(0, 16), p: t.p, h: Math.round(t.h) };
    });
  return {
    page: doc.pageIndex,
    pages: doc.pageCount,
    loaded: loadedPageCount(),
    onScreen: engine.doc.entities.length,
    view: { ...engine.view },
    texts,
    probeDone: window.__probeDone
  };
}

/** 组装 DebugHost（installDebug 的参数）。 */
export function makeDebugHost(): DebugHost {
  return {
    param: (name: string) => urlParams.get(name),
    state: () => ({
      doc: engine.doc,
      view: engine.view,
      tool: useToolStore().tool,
      fitMode: engine.fitMode,
      pageIndex: engine.pageIndex,
      pageCount: engine.pageCount,
      selection: engine.selection,
      unitMm: engine.unitMm,
      bgTheme: engine.theme
    }),
    stats: () => engine.stats(),
    draw: () => engine.draw(),
    fitView: () => fitViewAndDraw(),
    sizeCanvas: () => sizeCanvasNow(),
    loadDoc: (data: Parameters<typeof loadEmbedData>[0], name?: string) => loadEmbedData(data, name),
    loadFile: (file: File) => loadFile(file),
    showPage: (index: number) => showPage(index),
    bench: (times?: number) => engine.bench(times),
    loadPages: (meta: unknown, name: string, pages: unknown[][], token?: string) => {
      loadPages(meta as Parameters<typeof loadPages>[0], name, pages as Entity[][], token);
    },
    probeBody,
    toast: (msg: string, ms?: number) => toast(msg, ms)
  };
}

/** ?debug=1：装上 HiCADDebug；?probe=1 的探测在安装时自动运行。 */
export function setupDebug(): void {
  installDebug(makeDebugHost());
}

/* fetchJson 与 api 供 probe 工具直接使用（保持与旧页一致的导入面）。 */
export { api, fetchJson, markProbeDone };
