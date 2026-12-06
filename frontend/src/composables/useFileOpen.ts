/* ---------------- 打开文件的全部编排（app.ts loadFile/loadEmbedUrl/loadEmbedData/
 * loadStartupFile 4696-4783 与 opener host 的落点）。
 * opener.ts 负责按扩展名分发与 openSeq 竞态；这里注入 OpenerHost 的 UI 回调
 * （toast/上屏/分页/覆盖层），并处理启动器转交的待打开文件。
 * 多页签：打开文件走 newTab() —— 屏上状态先收进当前页签，新文件落在空白新页签上；
 * 活动页签还是空白时直接复用，不堆积空页签。刷新后从空白开始，不自动重开上次图纸。 */

import { Doc, clamp } from '@shared/core';
import type { DocData } from '@shared/core';
import {
  setOpenerHost, openLocalFile, loadEmbedUrl as openerLoadEmbedUrl,
  openBlobByExt, extractArchiveToBlob, closeArchiveSession, invalidateLastDwg,
  getOpenedName
} from '../core/opener';
import { rememberOpen } from '../core/session';
import { engine, urlParams } from './instance';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import { useFontStore } from '../stores/font';
import { useHostStore } from '../stores/host';
import { newTab, settleActiveTab, closeTab, useTabsStore } from '../stores/tabs';
import { toast } from './useToast';
import { setTool } from './useTool';
import { close3dIfOpen, show3d } from './use3d';
import { showDocBlob, showDocText, closeDocView } from './useDocView';
import { beginPagedDoc, prefetchPages, publishDocState, clearPages, setPlainPages, pageEntitiesAt, hasPages } from './usePagedDoc';
import { loadDocFonts, setFontModeRaw } from './useFonts';
import { clearMeasureAll } from './useMeasure';
import { applyStoredTextNudge } from './useTextNudge';

import { addRecent } from './useRecentFiles';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/* ---------------- 文件选择器（Ctrl+O 的落点） ---------------- */

/** MenuBar 注册自己的 input[type=file]，页面级 useKeyboard 经 triggerFilePicker 弹开它。 */
let pickerInput: HTMLInputElement | null = null;
export function registerFilePicker(el: HTMLInputElement | null): void { pickerInput = el; }
export function triggerFilePicker(): void { pickerInput?.click(); }

/* ---------------- OpenerHost（UI 落点） ---------------- */

/** 安装 opener 的宿主回调。main.ts 在 pinia 就绪后调用一次。 */
export function installOpenerHost(): void {
  setOpenerHost({
    toast(msg, ms) { toast(msg, ms); },
    setOpened(name) { settleActiveTab(name || t('doc.untitled'), currentKind()); },
    loadEmbedData(data, name) { loadEmbedData(data, name); },
    showBlob(blob, name, kind, pages) { showDocBlob(blob, name, kind, pages); },
    showText(text) { showDocText(text); },
    beginPagedDoc(meta, name, load) { beginPagedDoc(meta, name, load); },
    prefetchPages(total) { return prefetchPages(total); },
    async show3d(buf, name, kind) { await show3d(buf, name, kind); },
    close3dIfOpen() { close3dIfOpen(); },
    showArchive(id, entries) {
      /* 压缩包面板（ArchiveDialog）：会话 id 与条目进 store，条目经 openArchiveEntry 打开。 */
      const ui = useUiStore();
      ui.archiveId = id;
      ui.archiveEntries = entries;
    },
    getFontMode() { return useFontStore().fontMode; },
    setFontMode(mode) { setFontModeRaw(mode); },
    isCreoDoc() { return engine.drawingIsCreo(); },
    markOpenStart() { engine.markOpenStart(); },
    markOpenConverted() { engine.markOpenConverted(); },
    snapshot() { return { name: engine.doc.name || getOpenedName(), entities: engine.doc.entities.length }; }
  });
}

/** 屏上内容种类（settleActiveTab 用）。 */
function currentKind(): 'drawing' | 'view3d' | 'docview' | 'archive' {
  const ui = useUiStore();
  if (ui.view3dOpen) return 'view3d';
  if (ui.docViewOpen) return 'docview';
  if (ui.archiveId) return 'archive';
  return 'drawing';
}

/* ---------------- 载入一个矢量文档 ---------------- */

/** 宿主转换好的文档上屏：文档就位，余下的打开流程就是第一笔画出来。 */
export function loadEmbedData(data: DocData, name?: string): void {
  invalidateLastDwg();
  close3dIfOpen();
  closeDocView();
  clearMeasureAll();
  const doc = new Doc(data);
  engine.setDoc(doc);
  clearPages();
  const pageIndex = setPlainPages((data.pages || []).map((p) => ({ name: p.name, entities: (p.entities || []) as never[] })));
  if (hasPages()) engine.doc.entities = pageEntitiesAt(pageIndex);
  engine.invalidateExtents();
  /* 图幅尺寸说明图纸用的是 mm、cm 还是英寸 */
  engine.inferUnit();
  doc.name = name || data.name || t('doc.untitled') + '.hcad';
  doc.dirty = false;
  applyStoredTextNudge();
  engine.selection.clear();
  /* 图纸以"适合"开场：整张图纸铺满窗口。 */
  engine.resetDrawBudget();
  engine.fitView();
  publishDocState();
  setTool('select');
  engine.requestDraw();
  const loadedDoc = doc;
  void loadDocFonts(loadedDoc).then(() => { if (engine.doc === loadedDoc) engine.requestDraw(); });
  const zoom = Number(urlParams.get('zoom'));
  if (zoom > 0) { engine.view.scale = clamp(zoom, 0.02, 80); engine.fitMode = false; engine.requestDraw(); }
}

/* ---------------- 启动与宿主转交 ---------------- */

/** 启动文件：只认 ?file=；刷新后从空白开始（会话不做自动重开）。 */
export function loadStartupFile(): void {
  const file = urlParams.get('file');
  if (!file) return;
  void openerLoadEmbedUrl(file).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), 6000));
}

/** 启动器转交的待打开文件（Explorer 里双击另一张图纸）：OrCAD 的导出 PDF 优先。 */
export async function openPendingItem(item: { url?: string; name?: string; pdf?: string }): Promise<void> {
  const target = item.pdf || item.url;
  if (!target) return;
  const host = useHostStore();
  host.pendingOpen = true;
  if (item.pdf) toast(t('doc.orcadPdfAutoOpened'), 5000);
  try {
    await openerLoadEmbedUrl(target);
    rememberOpen({ kind: 'url', url: target });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 6000);
  } finally {
    host.pendingOpen = false;
  }
}

/** 用户打开一个文件（打开按钮 / 拖放 / Ctrl+O 的统一落点）：
 *  先把屏上状态收进当前页签，再开一个空白页签让新文件落在上面。
 *  活动页签还是空白（未命名且无内容）时直接复用它，不堆积空页签。 */
export async function loadFileInTab(file: File): Promise<void> {
  const ui = useUiStore();
  const blank = !ui.archiveId && !ui.docViewOpen && !ui.view3dOpen && !engine.doc.entities.length
    && useDocStore().docName === t('doc.untitled');
  if (!blank) newTab();
  try {
    await openLocalFile(file);
    /* 单图纸策略：同一时间只保留一张图纸——新图纸打开成功后，
     * 自动关闭之前打开的图纸页签（PDF / Office / 压缩包等非图纸页签不受影响）。 */
    const tabs = useTabsStore();
    for (const t of [...tabs.tabs]) {
      if (t.id !== tabs.activeId && t.kind === 'drawing') closeTab(t.id);
    }
    /* 记住文件字节（导出 PDF 的源）；打开成功才进"最近打开"清单 */
    rememberOpen({ kind: 'file', file });
    addRecent(file);
  } catch (err) {
    /* 统一兜底：所有打开入口（菜单/拖放/最近打开）都经这里，转换失败必须给出提示
     * 而不是变成未处理的 rejection（loading 关了却像什么都没发生）。吞掉异常：
     * 调用方都是 void 触发，屏上已有 toast。 */
    toast(t('toast.openFailed', { reason: err instanceof Error ? err.message : String(err) }), 8000);
  }
}

/* ---------------- 压缩包条目 ---------------- */

/** 关闭压缩包面板：条目清出 store，服务端会话释放（cmdCloseCurrent / 3D beforeOpen）。 */
export function closeArchiveView(): void {
  const ui = useUiStore();
  if (!ui.archiveId && !ui.archiveEntries.length) return;
  ui.archiveId = '';
  ui.archiveEntries = [];
  closeArchiveSession();
}

/** 压缩包里的一个条目解压并按扩展名打开（ArchiveDialog 的点击落点）。 */
export async function openArchiveEntry(path: string): Promise<void> {
  try {
    const blob = await extractArchiveToBlob(path);
    closeArchiveSession();
    await openBlobByExt(blob, path);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 6000);
  }
}

export { openLocalFile as loadFileRaw, openerLoadEmbedUrl as loadEmbedUrl, loadFileInTab as loadFile };
