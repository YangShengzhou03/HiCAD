/* 图页面板（app.ts pageRows/currentPageIndex/setPagePanel/pinned 4402-4444）：
 * 图纸集按图页名导航，不靠 ‹ › 点四十下。列表的行来自分页文档或 PDF 覆盖层；
 * 钉住状态是习惯而非文档属性，存 localStorage。 */

import { ref } from 'vue';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import { filterPageRows } from './page-filter';
import { i18n } from '../i18n';
import type { PageRow } from '../stores/types';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export { filterPageRows };

/** 当前列表行：PDF 覆盖层时是 PDF 自己的页，否则是图纸的图页。 */
export function currentPageRows(): PageRow[] {
  const ui = useUiStore();
  const doc = useDocStore();
  if (ui.docViewOpen) {
    if (ui.docViewKind !== 'pdf' || doc.docPageCount < 1) return [];
    return Array.from({ length: doc.docPageCount }, (_, i) => ({ index: i, name: t('feedback.page', { page: i + 1 }) }));
  }
  const rows = doc.pages;
  if (rows.length < 2) return [];
  return rows;
}

/** 当前高亮的行号：PDF 覆盖层时是 docPage-1，图纸时是 pageIndex；无上下文为 -1。 */
export function currentRowIndex(): number {
  const ui = useUiStore();
  const doc = useDocStore();
  if (ui.docViewOpen) return ui.docViewKind === 'pdf' ? doc.docPage - 1 : -1;
  return doc.pages.length ? doc.pageIndex : -1;
}

/* 面板悬停（未钉住的飞出层在指针离开时收起）——渲染层消费。 */
export const panelHovered = ref(false);

/** 打开/关闭图页面板。 */
export function setPagePanel(open: boolean): void {
  useUiStore().pagePanelOpen = open;
}

export function togglePagePanel(): void {
  const ui = useUiStore();
  setPagePanel(!ui.pagePanelOpen);
}

/** 钉住：列表常驻，不随指针移出收起（localStorage 的习惯位）。 */
export function pagePanelPinned(): boolean {
  try { return localStorage.getItem('hicad.pagePanelPinned') === '1'; } catch { return false; }
}

export function setPagePanelPinned(pinned: boolean): void {
  try { localStorage.setItem('hicad.pagePanelPinned', pinned ? '1' : '0'); } catch { /* ignore */ }
  const ui = useUiStore();
  ui.pagePanelPinned = pinned;
  if (!pinned && ui.pagePanelOpen && !panelHovered.value) setPagePanel(false);
}

/** boot 恢复钉住习惯。 */
export function restorePagePanelPinned(): void {
  useUiStore().pagePanelPinned = pagePanelPinned();
}
