/* 文档覆盖层（app.ts showDocBlob/showDocText/closeDocView/goDocPage 3141-3260）：
 * PDF / 图片在 iframe 与 img 里显示，文本在 pre 里；页按钮对多页 PDF 有效（blob URL
 * 带 #page= 重建才真正翻页）。渲染是声明式的（DocViewOverlay 按 store 画）；
 * 这里管理 blob、objectURL 的生命周期与页码。 */

import { setOpenedName } from '../core/opener';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import { close3dIfOpen } from './use3d';
import { requestDraw } from './useTool';

/* 覆盖层持有的 blob 与它的 objectURL（普通对象：URL 生命周期不用响应式跟踪）。 */
let docViewBlob: Blob | null = null;
let docViewUrl: string | null = null;

function publish(kind: 'pdf' | 'image' | 'text', url: string, text: string): void {
  const ui = useUiStore();
  const doc = useDocStore();
  ui.docViewOpen = true;
  ui.docViewKind = kind;
  ui.docViewUrl = url;
  ui.docViewText = text;
  ui.docViewRotation = 0;
  doc.docPage = 1;
}

/** PDF/图片/文本上屏（OpenerHost.showBlob / showText 的落点）。 */
export function showDocBlob(blob: Blob, name: string, kind: 'pdf' | 'image' | 'text', pages = 0): void {
  setOpenedName(name);
  close3dIfOpen();
  closeDocView();
  docViewBlob = kind === 'pdf' ? blob : null;
  docViewUrl = URL.createObjectURL(blob);
  const doc = useDocStore();
  doc.docPageCount = kind === 'pdf' ? pages : 0;
  publish(kind, docViewUrl, '');
  requestDraw();
}

export function showDocText(text: string): void {
  close3dIfOpen();
  closeDocView();
  docViewBlob = null;
  docViewUrl = null;
  useDocStore().docPageCount = 0;
  publish('text', '', text);
  requestDraw();
}

/** 关闭覆盖层并释放 objectURL。 */
export function closeDocView(): void {
  const ui = useUiStore();
  const doc = useDocStore();
  if (!ui.docViewOpen && !docViewUrl) return;
  ui.docViewOpen = false;
  ui.docViewKind = 'pdf';
  ui.docViewText = '';
  ui.docViewUrl = '';
  ui.docViewRotation = 0;
  ui.pagePanelOpen = false;
  doc.docPageCount = 0;
  doc.docPage = 1;
  docViewBlob = null;
  if (docViewUrl) { URL.revokeObjectURL(docViewUrl); docViewUrl = null; }
}

/** 覆盖层旋转（仅 pdf/image；旋转落在 CSS transform 上）。 */
export function rotateDocView(delta: number): void {
  const ui = useUiStore();
  if (ui.docViewKind === 'text') return;
  ui.docViewRotation = (ui.docViewRotation + delta + 360) % 360;
}

/** PDF 翻页：只改 URL 片段不会让浏览器跳页，blob 换一个新 URL 才是一次真导航。
 *  delta 0 是图页列表按号请求：点当前页不重载 iframe。返回是否处理了这次翻页。 */
export function goDocPage(delta: number): boolean {
  const ui = useUiStore();
  const doc = useDocStore();
  if (!ui.docViewOpen || ui.docViewKind !== 'pdf' || doc.docPageCount < 2) return false;
  if (!docViewBlob) return false;
  const next = Math.min(Math.max(1, doc.docPage + delta), doc.docPageCount);
  if (next === doc.docPage) return true;
  doc.docPage = next;
  if (docViewUrl) URL.revokeObjectURL(docViewUrl);
  docViewUrl = URL.createObjectURL(docViewBlob);
  ui.docViewUrl = docViewUrl;
  return true;
}
