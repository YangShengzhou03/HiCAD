/* 页签注册表：多文件并行打开的核心（类似 Photoshop 的文档页签）。
 *
 * 方案：引擎是单例，屏上同一时刻只有一份"活"状态。每个页签保存一份状态快照；
 * 打开新文件前把屏上状态收进当前页签，切页签时把目标页签的状态放回屏上。
 * 快照分两类：
 *  - 矢量图纸：引擎侧的普通对象状态（doc、view、测量、选择）+ pagedDoc 的图页数据
 *  - 覆盖层内容：PDF/图片/文本 blob、3D 模型（引擎资源，换页签时整体换出/换入）
 */

import { defineStore } from 'pinia';
import { Doc } from '@shared/core';
import type { View } from '../core/coords';
import { engine } from '../composables/instance';
import { i18n } from '../i18n';
import { useDocStore } from './doc';
import { useUiStore } from './ui';
import { useFontStore } from './font';
import { useViewStore } from './view';
import { useToolStore } from './tool';
import {
  pageRows, pageEntitiesAt, setPlainPages, clearPages, publishDocState
} from '../composables/usePagedDoc';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

let tabSeq = 0;

/** 一个页签的完整屏上状态（除 3D / 覆盖层 blob 由各自模块托管的部分）。 */
export interface TabSnapshot {
  /* 矢量文档（非矢量页签 doc 为空） */
  doc: Doc | null;
  docName: string;
  pages: Array<{ name: string; entities: never[] }>;
  pageIndex: number;
  view: View;
  fitMode: boolean;
  selection: string[];
  measureMarks: unknown[];
  measureInfo: unknown;
  grid: boolean;
  snap: boolean;
  fontMode: string;
  textNudge: { x: number; y: number };
}

export interface DocTab {
  id: string;
  title: string;
  /** 页签内容种类：决定切换时恢复什么。 */
  kind: 'drawing' | 'view3d' | 'docview' | 'archive';
  snapshot: TabSnapshot | null;
}

export const useTabsStore = defineStore('tabs', {
  state: () => ({
    tabs: [] as DocTab[],
    activeId: ''
  }),
  getters: {
    active(state): DocTab | null {
      return state.tabs.find((t) => t.id === state.activeId) || null;
    }
  }
});

/** 当前页签是否已有内容（空白页签不算）。 */
function activeTabHasContent(): boolean {
  const ui = useUiStore();
  return !!engine.doc.entities.length || ui.docViewOpen || ui.view3dOpen || !!ui.archiveId;
}

/** 收集屏上全部状态（活状态 → 快照对象）。引擎引用直接持有，不复制实体数组。 */
function captureLiveSnapshot(): TabSnapshot {
  const view = useViewStore();
  const font = useFontStore();
  return {
    doc: engine.doc,
    docName: useDocStore().docName,
    pages: (pageRows().map((r, i) => ({ name: r.name, entities: pageEntitiesAt(i) }))) as never,
    pageIndex: engine.pageIndex,
    view: { ...engine.view },
    fitMode: engine.fitMode,
    selection: [...engine.selection],
    measureMarks: engine.measureMarks,
    measureInfo: engine.measureInfo,
    grid: view.grid,
    snap: view.snap,
    fontMode: font.fontMode,
    textNudge: { ...engine.textNudge }
  };
}

/** 把快照放回屏上（快照 → 活状态）。 */
function applySnapshot(snap: TabSnapshot): void {
  const view = useViewStore();
  const font = useFontStore();
  const tool = useToolStore();
  const docStore = useDocStore();

  if (snap.doc) {
    engine.setDoc(snap.doc);
    clearPages();
    if (snap.pages.length) engine.doc.entities = (snap.pages[snap.pageIndex]?.entities || []) as never[];
    setPlainPages(snap.pages.map((p) => ({ name: p.name, entities: (p.entities || []) as never[] })));
    engine.pageIndex = snap.pageIndex;
    engine.pageCount = snap.pages.length;
    engine.invalidateExtents();
    engine.selection = new Set(snap.selection);
    engine.measureMarks = snap.measureMarks as never;
    engine.measureInfo = snap.measureInfo as never;
    engine.measurePoints = [];
    engine.measureHit = null;
    engine.textNudge = { ...snap.textNudge };
    engine.applyView({
      x: snap.view.x, y: snap.view.y, scale: snap.view.scale, rot: snap.view.rot
    });
    engine.fitMode = snap.fitMode;
    font.fontMode = snap.fontMode;
    view.grid = snap.grid;
    view.snap = snap.snap;
    /* 主题是全局设置（useUiTheme），不随页签恢复，避免切页签把 UI 明暗也带走。 */
    publishDocState();
    /* publishDocState 会按引擎里的 doc.name 回填显示名；这里以页签快照为准（转换来的文档名
     * 只存在于 store/页签里，不在 Doc.name 上）。 */
    docStore.docName = snap.docName;
    engine.resetDrawBudget();
    engine.requestDraw();
  }
  tool.tool = 'select';
}

/* ---------------- 页签操作 ---------------- */

/** 确保存在一个页签；返回活动页签。 */
export function ensureTab(): DocTab {
  const tabs = useTabsStore();
  if (!tabs.tabs.length) {
    const tab: DocTab = { id: `t${++tabSeq}`, title: t('doc.untitled'), kind: 'drawing', snapshot: null };
    tabs.tabs.push(tab);
    tabs.activeId = tab.id;
  }
  /* activeId 可能指向刚被关掉的页签（关闭活动页签的瞬间）：回落到最后一个，别返回 null。 */
  if (!tabs.active && tabs.tabs.length) tabs.activeId = tabs.tabs[tabs.tabs.length - 1].id;
  return tabs.active!;
}

/** 屏上状态收进活动页签（打开新文件 / 切页签前调用）。 */
export function stashActiveTab(): void {
  const active = ensureTab();
  const ui = useUiStore();
  active.title = useDocStore().docName || active.title;
  if (ui.view3dOpen) active.kind = 'view3d';
  else if (ui.docViewOpen) active.kind = 'docview';
  else if (ui.archiveId) active.kind = 'archive';
  else if (activeTabHasContent()) active.kind = 'drawing';
  if (!activeTabHasContent()) { active.snapshot = null; active.kind = 'drawing'; active.title = t('doc.untitled'); return; }
  active.snapshot = captureLiveSnapshot();
}

/** 把一个页签的状态放回屏上（切页签）。
 *  `stash: false` 用于「活动页签刚被关掉」的场景：那页的屏上状态已经没有归属，不该再收集。 */
export function activateTab(id: string, options: { stash?: boolean } = {}): void {
  const tabs = useTabsStore();
  if (tabs.activeId === id) return;
  if (options.stash !== false) stashActiveTab();
  const target = tabs.tabs.find((t) => t.id === id);
  if (!target) return;
  tabs.activeId = id;
  /* 先清屏（覆盖层/3D/压缩包全部让位），再放回目标页签 */
  clearLiveUi();
  if (target.snapshot) applySnapshot(target.snapshot);
  const ui = useUiStore();
  ui.empty = !engine.doc.entities.length && !ui.docViewOpen && !ui.view3dOpen && !ui.archiveId;
}

/** 清掉屏上的覆盖层类状态（不动页签注册表）。 */
function clearLiveUi(): void {
  const ui = useUiStore();
  ui.docViewOpen = false;
  ui.docViewKind = 'pdf';
  ui.docViewText = '';
  ui.docViewUrl = '';
  ui.view3dOpen = false;
  ui.archiveId = '';
  ui.archiveEntries = [];
}

/** 新页签：把屏上状态收进旧页签后开一个空白页签并返回它。 */
export function newTab(): DocTab {
  stashActiveTab();
  clearLiveUi();
  const tabs = useTabsStore();
  const tab: DocTab = { id: `t${++tabSeq}`, title: t('doc.untitled'), kind: 'drawing', snapshot: null };
  tabs.tabs.push(tab);
  tabs.activeId = tab.id;
  /* 空文档：引擎放回一个干净 Doc，屏上回到空白 */
  engine.setDoc(new Doc());
  clearPages();
  setPlainPages([]);
  engine.selection.clear();
  publishDocState();
  useDocStore().docName = t('doc.untitled');
  const ui = useUiStore();
  ui.empty = true;
  engine.fitView();
  engine.requestDraw();
  return tab;
}

/** 把当前载入的文档"落"到活动页签上（打开流程的最后一步，更新标题与快照源）。 */
export function settleActiveTab(title: string, kind: DocTab['kind']): void {
  const active = ensureTab();
  active.title = title || t('doc.untitled');
  active.kind = kind;
  useDocStore().docName = title;
}

/** 关闭一个页签；关闭的是活动页签时把相邻页签换上屏。 */
export function closeTab(id: string): void {
  const tabs = useTabsStore();
  const idx = tabs.tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const wasActive = tabs.activeId === id;
  tabs.tabs.splice(idx, 1);
  if (!tabs.tabs.length) {
    tabs.activeId = '';
    /* 最后一个页签：回到空白 */
    clearLiveUi();
    engine.setDoc(new Doc());
    clearPages();
    setPlainPages([]);
    engine.selection.clear();
    publishDocState();
    useUiStore().empty = true;
    useDocStore().docName = t('doc.untitled');
    engine.fitView();
    engine.requestDraw();
    return;
  }
  if (wasActive) {
    const next = tabs.tabs[Math.min(idx, tabs.tabs.length - 1)];
    /* 活动页签已经被移除：不要再把它（已不存在的）屏上状态收进任何页签。 */
    activateTab(next.id, { stash: false });
  }
}
