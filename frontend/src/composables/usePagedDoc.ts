/* 分页文档（app.ts beginPagedDoc/pagedEntities/loadPagedPage/applyLoadedSheet/
 * prefetchPages/showPage 4576-4695）。
 * 大设计不是一次响应：宿主留着转换好的文档，页面按图页逐张取。图页列表从第一刻
 * 起就是完整的（名字来自 meta 端点），屏上那张立即加载，其余后台跟随，翻页不卡。
 * pages/paged 是普通对象状态（实体数组绝不进 Pinia）；发布值经 publishDocState()。 */

import { Doc } from '@shared/core';
import type { DocData, Entity } from '@shared/core';
import type { DocMetaPayload } from '../api/client';
import { fetchJson } from '../api/client';
import { getOpenedName } from '../core/opener';
import { engine } from './instance';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import { toast } from './useToast';
import { i18n } from '../i18n';
import { clearMeasureAll } from './useMeasure';
import { close3dIfOpen } from './use3d';
import { closeDocView } from './useDocView';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export interface PageData { name: string; entities: Entity[] }
interface PagedSource {
  total: number;
  load: (index: number) => Promise<Entity[]>;
  pending: Map<number, Promise<Entity[]>>;
}

/* 屏上文档的图页：分页文档的图页实体按需到达；一次性文档（data.pages）开局就有。 */
let pages: PageData[] = [];
let paged: PagedSource | null = null;

export function pagedTotal(): number {
  return paged ? paged.total : pages.length;
}

/** 图页行的发布值（图页面板的数据源）。 */
export function pageRows(): Array<{ index: number; name: string }> {
  return pages.map((p, i) => ({ index: i, name: p.name || t('pager.sheet', { index: i + 1 }) }));
}

/** 把文档的发布值写进 store（loadEmbedData / showPage / 图层变化后调用）。 */
export function publishDocState(): void {
  const doc = useDocStore();
  const d = engine.doc;
  doc.docName = d.name || getOpenedName() || t('doc.untitled');
  doc.dirty = d.dirty;
  doc.entityCount = d.entities.length;
  doc.layers = d.layers.map((l) => ({ name: l.name, color: l.color, visible: l.visible !== false, count: d.layerCount(l.name) }));
  doc.currentLayer = d.currentLayer;
  doc.pages = pages.map((p, i) => ({ index: i, name: p.name || t('pager.sheet', { index: i + 1 }) }));
  doc.pageIndex = engine.pageIndex;
  doc.pagedTotal = pagedTotal();
  useUiStore().empty = !d.entities.length && !getOpenedName();
}

/** 清空图页状态（loadEmbedData 装入一次性文档前调用）。 */
export function clearPages(): void {
  pages = [];
  paged = null;
  engine.pageIndex = 0;
  engine.pageCount = 0;
}

/** 一次性文档自带的图页（data.pages）：开局就有实体。跳过开头的空页，返回选中的页号。 */
export function setPlainPages(list: PageData[]): number {
  pages = list;
  paged = null;
  let index = 0;
  if (pages.length) {
    const firstNonEmpty = pages.findIndex((p) => p.entities.length > 0);
    if (firstNonEmpty >= 0) index = firstNonEmpty;
    else pages = [];
  }
  engine.pageIndex = index;
  engine.pageCount = pages.length;
  return index;
}

export function pageEntitiesAt(index: number): Entity[] {
  return pages[index]?.entities ?? [];
}

export function hasPages(): boolean {
  return pages.length > 0;
}

/** 已装载几何的图页数（probe-report 的 loaded）。 */
export function loadedPageCount(): number {
  return pages.filter((p) => p.entities.length > 0).length;
}

/** 装入宿主按页转换的文档：图页列表立即完整，实体逐张到达。 */
export function beginPagedDoc(meta: DocMetaPayload, name: string, load: (index: number) => Promise<Entity[]>): void {
  close3dIfOpen();
  closeDocView();
  clearMeasureAll();
  const doc = new Doc({
    format: 'HiCAD',
    version: 1,
    name,
    currentLayer: meta.currentLayer || '',
    layers: meta.layers || [],
    entities: [],
    lineScale: meta.lineScale
  } as DocData);
  engine.setDoc(doc);
  /* 每张图页从第一刻起就保有名字；实体由 loadPagedPage 在首次显示时装入。
   * 没有几何的图页被 fit 与搜索跳过。 */
  pages = meta.pages.map((p) => ({ name: p.name, entities: [] }));
  paged = { total: meta.pages.length, load, pending: new Map() };
  engine.pageIndex = 0;
  engine.pageCount = meta.pages.length;
  doc.name = name;
  doc.dirty = false;
  engine.selection.clear();
  publishDocState();
  void loadPagedPage(0, true);
}

/** 换到另一张图页（统一分页与一次性文档两条路径）。 */
export function showPage(index: number): void {
  if (!pages.length && !paged) return;
  const total = pagedTotal();
  if (!total) return;
  engine.pageIndex = ((index + total) % total + total) % total;
  engine.doc.entities = pages[engine.pageIndex]?.entities ?? [];
  engine.invalidateExtents();
  engine.setSelection([]);
  clearMeasureAll();
  publishDocState();
  /* 另一张图页是另一份开销：重新测渲染预算，而不是继承上一张的裁决 */
  engine.resetDrawBudget();
  engine.fitView();
  engine.requestDraw();
  if (paged) void loadPagedPage(engine.pageIndex, true);
}

/** 一张图页的几何：取过一次就留着。图页还没到时解析为 null（先显示空页），不阻塞绘制。 */
function pagedEntities(index: number): Entity[] | null {
  const src = paged;
  if (!src) return pages[index]?.entities ?? null;
  const page = pages[index];
  if (!page) return null;
  if (page.entities.length) return page.entities;
  if (!src.pending.has(index)) {
    const promise = src.load(index).then((entities) => {
      page.entities = entities;
      src.pending.delete(index);
      if (engine.pageIndex === index) applyLoadedSheet(index);
      return entities;
    }, (err: unknown) => {
      src.pending.delete(index);
      toast(err instanceof Error ? err.message : String(err), 5000);
      return [] as Entity[];
    });
    src.pending.set(index, promise);
  }
  return null;
}

/** 立即加载一张图页（正在显示的那张），不等后台的顺序批次。 */
export async function loadPagedPage(index: number, fit: boolean): Promise<void> {
  const src = paged;
  if (!src) return;
  const page = pages[index];
  if (!page) return;
  const docAtStart = engine.doc;
  let entities: Entity[];
  if (page.entities.length) {
    entities = page.entities;
  } else {
    const ready = src.pending.get(index) || src.load(index);
    src.pending.set(index, ready);
    try {
      entities = await ready;
    } catch (err) {
      src.pending.delete(index);
      toast(err instanceof Error ? err.message : String(err), 5000);
      return;
    }
    src.pending.delete(index);
    page.entities = entities;
  }
  if (engine.doc !== docAtStart || engine.pageIndex !== index) return;
  engine.doc.entities = page.entities;
  /* 图页在它被 fit 之后才到达时，保留它被 fit 的视图 */
  if (fit) engine.fitView();
  engine.invalidateExtents();
  publishDocState();
  engine.requestDraw();
}

/** 一张后到的图页：放回窗口并绘制。不重新 fit 的话，第二张起的图页会沿用上一张的
 *  缩放 —— 尺寸不同（或原理图的更大文字）就落到可见区域之外了。 */
function applyLoadedSheet(index: number): void {
  const page = pages[index];
  if (!page) return;
  engine.doc.entities = page.entities;
  engine.invalidateExtents();
  engine.fitView();
  engine.resetDrawBudget();
  publishDocState();
  engine.requestDraw();
}

/** 其余图页按阅读顺序一张张到达，节奏放慢以不与可见的绘制打架。 */
export async function prefetchPages(total: number): Promise<void> {
  const pagedAtStart = paged;
  for (let i = 0; i < total; i++) {
    if (paged !== pagedAtStart) return;
    if (pages[i]?.entities.length) continue;
    await new Promise((r) => window.setTimeout(r, 120));
    void pagedEntities(i);
  }
}

/** 调试工具的 loadPages：图页数组在手或凭 token 向宿主按页取。 */
export function loadPages(meta: DocMetaPayload, name: string, pageArr: Entity[][], token?: string): void {
  beginPagedDoc(meta, name, async (index) => {
    if (pageArr[index]) return pageArr[index];
    if (!token) throw new Error(t('doc.noPageData'));
    const page = await fetchJson<{ entities: Entity[] }>(`/api/doc/page?t=${encodeURIComponent(token)}&i=${index}`);
    if (!page || !Array.isArray(page.entities)) throw new Error(t('doc.pageInvalid'));
    return page.entities as Entity[];
  });
}
