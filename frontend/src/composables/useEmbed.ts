/* 嵌入页 / 启动器消息（app.ts initEmbed 4755-4783）：
 * iframe 父窗口经 postMessage 装载文档；window.HiCAD 是嵌入页的脚本接口。
 * 契约逐字保留：hicad:load / hicad:fit / hicad:getDoc / hicad:setTool，
 * 回帖 hicad:loaded / hicad:doc / hicad:fit / hicad:ready。 */

import { engine, urlParams } from './instance';
import { postToHost } from '../core/host';
import { loadEmbedData, loadEmbedUrl } from './useFileOpen';
import { fitViewAndDraw } from './useViewCommands';
import { setTool } from './useTool';
import type { ToolName } from '../stores/types';

interface HostMessage {
  type?: string;
  url?: string;
  data?: Parameters<typeof loadEmbedData>[0];
  name?: string;
  tool?: string;
}

const ALLOWED_TOOLS: ToolName[] = ['select', 'line', 'rect', 'circle', 'text', 'move', 'copy', 'measure'];

/** ?embed=1：接住父窗口的消息并发布脚本接口。 */
export function initEmbed(): void {
  if (urlParams.get('embed') !== '1') return;
  window.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev.data as HostMessage | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hicad:load') {
      if (msg.url) void loadEmbedUrl(msg.url);
      else if (msg.data) {
        loadEmbedData(msg.data, msg.name);
        postToHost('hicad:loaded', { name: engine.doc.name, entities: engine.doc.entities.length });
      }
    } else if (msg.type === 'hicad:fit') {
      fitViewAndDraw();
      postToHost('hicad:fit');
    } else if (msg.type === 'hicad:getDoc') {
      postToHost('hicad:doc', { doc: engine.doc.serialize() });
    } else if (msg.type === 'hicad:setTool') {
      if (msg.tool && (ALLOWED_TOOLS as string[]).includes(msg.tool)) setTool(msg.tool as ToolName);
    }
  });
  window.HiCAD = {
    load: (url: string) => loadEmbedUrl(url),
    loadData: (data: Parameters<typeof loadEmbedData>[0], name?: string) => loadEmbedData(data, name),
    fit: () => fitViewAndDraw(),
    setTool,
    getDoc: () => engine.doc.serialize()
  };
  postToHost('hicad:ready');
}
