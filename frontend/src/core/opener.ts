/* 打开文件：按扩展名分发到对应的转换/显示路径。
 * 自 app.ts 3525-3673 与 4212-4351 段移植（convertDwgBuffer 含 Creo 字体重转换与
 * lastDwg 缓存）；所有 API 契约（x-font-mode / X-File-Name 等）经 ../api/client 逐字保留。
 * DOM 展示（blob/text/pdf/3D/压缩包面板）经 OpenerHost 回调交给 Vue 侧。 */

import { api } from '../api/client';
import type { DocMetaPayload } from '../api/client';
import { i18n } from '../i18n';
import { ElLoading } from 'element-plus';
import type { DocData, Entity } from '@shared/core';
import { postToHost } from './host';
import { rememberOpen } from './session';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/* 扩展名分类（与 app.ts 逐字一致）。 */
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
export const OFFICE_EXT = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
/* 需要专有软件（Creo）才能解析、当前明确不支持的格式：给出解释而不是当成坏文件。 */
export const PENDING_EXT = ['pvs', 'drw', 'prt', 'asm'];
export const GERBER_EXT = ['art', 'gbr', 'ger'];
export const ORCAD_EXT = ['dsn', 'dsa'];

export function extOf(name: string): string { return (name.split('.').pop() || '').toLowerCase(); }
export function isOdbName(name: string): boolean {
  const n = name.toLowerCase();
  return n.endsWith('.tgz') || n.endsWith('.tar.gz');
}
export function isGerberExt(ext: string): boolean { return GERBER_EXT.includes(ext); }
export function isOrcadExt(ext: string): boolean { return ORCAD_EXT.includes(ext); }
export function isTextExt(ext: string): boolean { return ext === 'txt' || ext === 'md' || ext === 'log' || ext === 'csv'; }
export function is3dExt(ext: string): boolean { return ext === 'stp' || ext === 'step' || ext === 'igs' || ext === 'iges'; }
export function isArchiveExt(ext: string): boolean { return ext === 'zip' || ext === 'rar' || ext === '7z'; }

/* 展示层的回调面：谁调用 opener 谁注入（Vue 的 store / App 装配）。 */
export interface OpenerHost {
  toast(msg: string, ms?: number): void;
  /** 名字上屏（标题 + doc.name）。 */
  setOpened(name: string): void;
  loadEmbedData(data: DocData, name?: string): void;
  showBlob(blob: Blob, name: string, kind: 'pdf' | 'image' | 'text', pages?: number): void;
  showText(text: string): void;
  beginPagedDoc(meta: DocMetaPayload, name: string, load: (index: number) => Promise<Entity[]>): void;
  prefetchPages(total: number): void;
  show3d(buf: ArrayBuffer, name: string, kind: 'step' | 'iges'): Promise<void>;
  close3dIfOpen(): void;
  showArchive(id: string, entries: Array<{ path: string; size: number }>): void;
  getFontMode(): string;
  setFontMode(mode: string): void;
  isCreoDoc(): boolean;
  markOpenStart(): void;
  markOpenConverted(): void;
  /** 屏上文档摘要（postToHost('hicad:loaded') 的载荷）。 */
  snapshot(): { name: string; entities: number };
}

let host: OpenerHost | null = null;
export function setOpenerHost(h: OpenerHost): void { host = h; }
function h(): OpenerHost {
  if (!host) throw new Error('opener: OpenerHost 未注入（setOpenerHost）');
  return host;
}

/* ---------------- 打开序号 ----------------
 * 屏上文件的名字。矢量图纸保存在 doc 里，但 3D、PDF、文本与压缩包没有文档，所以打开
 * 的名字记在这里，标题回退到它。每打开一个文件序号加一：一次转换可能花几秒，它记住
 * 自己启动时的序号，若期间打开了别的文件就丢掉结果 —— 慢 DWG 不能把新文件顶下去。 */
let openedName = '';
let openSeq = 0;
export const sameOpen = (seq: number): boolean => seq === openSeq;
export function getOpenedName(): string { return openedName; }

function setOpenedName(name: string): void {
  openedName = String(name || '').trim();
  openSeq++;
  h().setOpened(openedName);
}
/** 覆盖层/3D 面板的显示路径也要上屏名字（旧 app.ts 的 setOpenedName 是全局函数）。 */
export { setOpenedName };

export function beginOpen(): void {
  h().markOpenStart();
}

/* ---------------- DWG 源缓存 ----------------
 * 最近一份 DWG 的源字节：字体方案切换时对屏上图纸重新转换，而不只是下一个文件。 */
let lastDwg: { buf: ArrayBuffer; name: string } | null = null;
export function getLastDwg(): { buf: ArrayBuffer; name: string } | null { return lastDwg; }
/** 新文档上屏时调用：缓存 DWG 源失效（字体重转换不得指向旧图）。 */
export function invalidateLastDwg(): void { lastDwg = null; }

/** 字体方案按图纸记忆：用户切成仿宋的图纸下次原样打开，其余保持图纸自身的样式。 */
export function fontModeFor(name: string): string {
  try {
    const saved = localStorage.getItem(`hicad.fontMode.${name}`);
    if (saved === 'creo') return saved;
    if (saved && /^[A-Za-z0-9_.\-]*(\.(ttf|otf|ttc))?$/i.test(saved)) return saved;
  } catch { /* ignore */ }
  return 'auto';
}

/* ---------------- 本地文件 / URL 分发 ---------------- */

/* 解析/转换期间的全屏 loading（ElLoading 服务）：比 toast 更准确地表达"忙"，
 * 完成或失败都立即关闭，成功/失败提示沿用原有 toast。 */
async function withLoading<T>(text: string, fn: () => Promise<T>): Promise<T> {
  const inst = ElLoading.service({ lock: true, text });
  try { return await fn(); } finally { inst.close(); }
}

export async function openLocalFile(file: File): Promise<void> {
  beginOpen();
  setOpenedName(file.name);
  const ext = extOf(file.name);
  if (isOdbName(file.name)) { const b = await file.arrayBuffer(); await withLoading(t('opener.parseOdb'), () => convertOdbBuffer(b, file.name)); return; }
  if (ext === 'dwg' || ext === 'dxf') {
    const b = await file.arrayBuffer();
    await withLoading(t('opener.parsing', { ext: ext.toUpperCase() }), () => convertCadBuffer(b, file.name, ext));
    return;
  }
  if (isGerberExt(ext)) {
    const b = await file.arrayBuffer();
    await withLoading(t('opener.parseGerber'), () => convertGerberBuffer(b, file.name));
    return;
  }
  if (isOrcadExt(ext)) {
    const b = await file.arrayBuffer();
    await withLoading(t('opener.parseOrcad'), () => convertOrcadBuffer(b, file.name, file));
    return;
  }
  if (IMAGE_EXT.includes(ext)) { h().showBlob(file, file.name, 'image'); return; }
  if (ext === 'pdf') { await showPdfBytes(await file.arrayBuffer(), file.name); return; }
  if (isTextExt(ext)) { h().showText(await file.text()); return; }
  if (OFFICE_EXT.includes(ext)) { const b = await file.arrayBuffer(); await withLoading(t('opener.convertOffice'), () => convertOfficeBuffer(b, file.name)); return; }
  if (ext === 'cdr') { const b = await file.arrayBuffer(); await withLoading(t('opener.convertCdr'), () => convertCdrBuffer(b, file.name)); return; }
  if (isArchiveExt(ext)) { const b = await file.arrayBuffer(); await withLoading(t('opener.parseArchive'), () => openArchiveBuffer(b, file.name)); return; }
  if (is3dExt(ext)) { await show3dFile(await file.arrayBuffer(), file.name); return; }
  if (PENDING_EXT.includes(ext)) { h().toast(t('opener.creoRequiredToast', { ext }), 8000); return; }
  /* 最后的兜底只服务 .hcad（JSON 文本）：全文读入前先按大小拦住误拖的大文件，
   * 否则一个几百 MB 的二进制会被整读成字符串再把主线程卡死。 */
  if (file.size > 64 * 1024 * 1024) { h().toast(t('opener.notPreviewable', { ext: ext || t('opener.unknownFormat') }), 6000); return; }
  const text = await file.text();
  let data: DocData;
  try { data = JSON.parse(text) as DocData; } catch { throw new Error(t('opener.invalidHcad')); }
  h().loadEmbedData(data, file.name);
  h().toast(t('opener.opened', { name: file.name }));
}

export async function openEmbedUrl(url: string): Promise<void> {
  beginOpen();
  const path = String(url).split(/[?#]/)[0];
  const ext = extOf(path);
  /* 启动器 token 把文件名放在最后一段 URL 里，百分号编码 */
  let name = path.split('/').pop() || `file.${ext}`;
  try { name = decodeURIComponent(name); } catch { /* 保持原样 */ }
  setOpenedName(name);
  const get = async (): Promise<Response> => {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  };
  if (isOdbName(name)) {
    await convertOdbBuffer(await (await get()).arrayBuffer(), name);
    postLoaded({ url, name, entities: h().snapshot().entities });
    return;
  }
  if (ext === 'dwg' || ext === 'dxf') {
    await convertCadBuffer(await (await get()).arrayBuffer(), name, ext);
    postLoaded({ url, name: h().snapshot().name, entities: h().snapshot().entities });
    return;
  }
  if (isGerberExt(ext)) {
    await convertGerberBuffer(await (await get()).arrayBuffer(), name);
    postLoaded({ url, name: h().snapshot().name, entities: h().snapshot().entities });
    return;
  }
  if (isOrcadExt(ext)) {
    await convertOrcadBuffer(await (await get()).arrayBuffer(), name);
    postLoaded({ url, name: h().snapshot().name, entities: h().snapshot().entities });
    return;
  }
  if (isTextExt(ext)) {
    h().showText(await (await get()).text());
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (IMAGE_EXT.includes(ext) || ext === 'pdf') {
    h().showBlob(await (await get()).blob(), name, ext === 'pdf' ? 'pdf' : 'image');
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (OFFICE_EXT.includes(ext)) {
    const b = await (await get()).arrayBuffer();
    await withLoading(t('opener.convertOffice'), () => convertOfficeBuffer(b, name));
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (ext === 'cdr') {
    const b = await (await get()).arrayBuffer();
    await withLoading(t('opener.convertCdr'), () => convertCdrBuffer(b, name));
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (isArchiveExt(ext)) {
    const b = await (await get()).arrayBuffer();
    await withLoading(t('opener.parseArchive'), () => openArchiveBuffer(b, name));
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (is3dExt(ext)) {
    await show3dFile(await (await get()).arrayBuffer(), name);
    postLoaded({ url, name, entities: 0 });
    return;
  }
  if (PENDING_EXT.includes(ext)) throw new Error(t('opener.creoRequired', { ext }));
  const data = (await (await get()).json()) as DocData;
  h().loadEmbedData(data, name);
  postLoaded({ url, name: h().snapshot().name, entities: h().snapshot().entities });
}

function postLoaded(payload: Record<string, unknown>): void {
  postToHost('hicad:loaded', payload);
}

/** 嵌入页 / 启动器的 URL 入口：失败提示并回帖 hicad:error。 */
export async function loadEmbedUrl(url: string): Promise<void> {
  try {
    await openEmbedUrl(url);
    rememberOpen({ kind: 'url', url, name: openedName });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    h().toast(t('opener.convertFailed', { message }), 5000);
    postToHost('hicad:error', { message, url });
  }
}

/* ---------------- 转换器 ---------------- */

export async function convertDwgBuffer(buf: ArrayBuffer, name: string, quiet = false): Promise<void> {
  const seq = openSeq;
  /* 图纸以用户上次为它选的方案打开，否则图纸原样 */
  const payload = await api.convertDwg(buf, h().getFontMode());
  if (!payload.doc) throw new Error(t('api.dwgFailed'));
  if (!sameOpen(seq)) return;
  h().markOpenConverted();
  h().loadEmbedData(payload.doc as DocData, name);
  lastDwg = { buf, name };
  /* 图纸用它自己的字体绘制。每次转换立即带回其样式指定的字体（x-font-mode: auto =
   * 图纸原样）；其上只套用户为这张图纸明确选的面 —— 以及对 Creo 图层组的自动 CreoView
   * 切换（其仿宋发丝印出来发白），见 isCreoDrawing。 */
  const explicit = fontModeFor(name);
  if (!quiet && h().getFontMode() !== 'creo' && explicit === 'creo' && h().isCreoDoc()) {
    h().setFontMode('creo');
    await convertDwgBuffer(buf, name, true);
    return;
  }
  if (quiet) return;
}

export async function convertCadBuffer(buf: ArrayBuffer, name: string, kind: 'dwg' | 'dxf'): Promise<void> {
  if (kind === 'dwg') { await convertDwgBuffer(buf, name); return; }
  const seq = openSeq;
  const payload = await api.convertDxf(buf);
  if (!payload.doc) throw new Error(t('api.dxfFailed'));
  if (!sameOpen(seq)) return;
  h().markOpenConverted();
  h().loadEmbedData(payload.doc as DocData, name);
  const st = payload.stats;
  const tm = st && st.tables ? t('opener.dxfFlattened', { tables: st.tables }) : '';
  h().toast(st ? t('opener.cadConverted', { kind: kind.toUpperCase(), entities: st.sourceEntities, layers: st.layers, ms: st.ms, extra: tm }) : t('opener.cadDone', { kind: kind.toUpperCase() }), tm ? 12000 : 7000);
}

export async function convertGerberBuffer(buf: ArrayBuffer, name: string): Promise<void> {
  const seq = openSeq;
  const payload = await api.convertGerber(buf);
  if (!payload.doc) throw new Error(t('api.gerberFailed'));
  if (!sameOpen(seq)) return;
  h().markOpenConverted();
  h().loadEmbedData(payload.doc as DocData, name);
  const st = payload.stats;
  h().toast(st ? t('opener.gerberConverted', { entities: st.outputEntities, ms: st.ms }) : t('opener.gerberDone'), 7000);
}

/* OrCAD Capture 原理图（.dsn/.dsa）在 HiCAD 内部解析（无需 Cadence、无 PDF 步骤），
 * 以普通图纸返回：每张原理图一页，导线与网络名各占图层。大设计是几十 MB 的 JSON，
 * 宿主保存它并回答一个 token：图页列表立即出现，屏幕上的那页先要，其余后台跟随。 */
export async function convertOrcadBuffer(buf: ArrayBuffer, name: string, source?: File): Promise<void> {
  const seq = openSeq;
  const dbg = (window as unknown as { __steps?: unknown[] }).__steps;
  const mark = (stage: string): void => { if (dbg) dbg.push(stage); };
  mark('convert:start');
  mark('convert:fetch');
  const payload = await api.convertDsnPaged(buf, name);
  mark('convert:converted');
  if (!payload.token) throw new Error(t('api.dsnFailed'));
  const meta = await api.docMeta(payload.token);
  mark('convert:meta');
  if (!sameOpen(seq)) return;
  if (!meta || !meta.pages?.length) throw new Error(t('opener.orcadNoPages'));
  const token = payload.token;
  const names = meta.pages.map((p) => p.name);
  h().markOpenConverted();
  h().beginPagedDoc(meta, name, async (index) => {
    if (seq !== openSeq) throw new Error(t('opener.anotherOpen'));
    const page = await api.docPage(token, index);
    if (!page || !Array.isArray(page.entities)) throw new Error(t('doc.pageInvalid'));
    return page.entities as Entity[];
  });
  h().toast(t('opener.orcadPages', { count: names.length }), 8000);
  mark(`convert:loaded(${names.length})`);
  /* 记住源字节（导出 PDF 用） */
  if (source) rememberOpen({ kind: 'file', file: source });
  /* 其余图页按阅读顺序在后台到达，翻页即时不卡 */
  void h().prefetchPages(meta.pages.length);
}

export async function convertOdbBuffer(buf: ArrayBuffer, name: string): Promise<void> {
  const seq = openSeq;
  const payload = await api.convertOdb(buf, name);
  if (!payload.doc) throw new Error(t('api.odbFailed'));
  if (!sameOpen(seq)) return;
  h().markOpenConverted();
  h().loadEmbedData(payload.doc as DocData, name);
  const st = payload.stats;
  h().toast(st ? t('opener.odbConverted', { entities: st.outputEntities, layers: st.layers, ms: st.ms }) : t('opener.odbDone'), 7000);
}

export async function convertOfficeBuffer(buf: ArrayBuffer, name: string): Promise<void> {
  const seq = openSeq;
  const pdf = await api.convertOffice(buf, name);
  if (!sameOpen(seq)) return;
  await showPdfBytes(pdf, name.replace(/\.[^.]+$/, '.pdf'));
}

export async function convertCdrBuffer(buf: ArrayBuffer, name: string): Promise<void> {
  const seq = openSeq;
  const pdf = await api.convertCdr(buf);
  if (!sameOpen(seq)) return;
  await showPdfBytes(pdf, name.replace(/\.cdr$/i, '.pdf'));
}

/* 覆盖层里 PDF 的页数：多数导出的 PDF 的 page 对象是明文，页树的 "/Count" 覆盖其余。
 * 0 表示读不出页数，页按钮保持隐藏而不是撒谎。 */
export function countPdfPages(buf: ArrayBuffer): number {
  try {
    const text = new TextDecoder('latin1').decode(new Uint8Array(buf));
    const pages = text.match(/\/Type\s*\/Page[^s]/g);
    if (pages && pages.length > 0) return pages.length;
    const count = /\/Count\s+(\d+)/.exec(text);
    return count ? Number(count[1]) : 0;
  } catch {
    return 0;
  }
}

export async function showPdfBytes(buf: ArrayBuffer, name: string): Promise<void> {
  const pages = countPdfPages(buf);
  h().showBlob(new Blob([buf], { type: 'application/pdf' }), name, 'pdf', pages);
}

/* ---------------- 3D / 压缩包 ---------------- */

export async function show3dFile(buf: ArrayBuffer, name: string): Promise<void> {
  setOpenedName(name);
  const seq = openSeq;
  const ext = extOf(name);
  await h().show3d(buf, name, ext === 'igs' || ext === 'iges' ? 'iges' : 'step');
  /* 网格在用户转向另一文件之后才到：不要把它留在屏上 */
  if (!sameOpen(seq)) h().close3dIfOpen();
}

let archiveId: string | null = null;

export async function openArchiveBuffer(buf: ArrayBuffer, name: string): Promise<void> {
  setOpenedName(name);
  const seq = openSeq;
  h().close3dIfOpen();
  const payload = await api.archiveOpen(buf, name);
  if (!payload.id) throw new Error(t('api.archiveOpenFailed'));
  if (!sameOpen(seq)) return;
  archiveId = payload.id;
  h().showArchive(payload.id, payload.entries || []);
}

export async function extractArchiveToBlob(path: string): Promise<Blob> {
  if (!archiveId) throw new Error(t('opener.archiveClosed'));
  return await api.archiveExtract(archiveId, path);
}

export function closeArchiveSession(): void {
  const id = archiveId;
  archiveId = null;
  if (id) void api.archiveClose(id).catch(() => {});
}

/** 压缩包条目的打开：非 DWG 文档顶替屏上的图纸，缓存的 DWG 源不得再被复用。 */
export async function openBlobByExt(blob: Blob, name: string): Promise<void> {
  setOpenedName(name);
  const ext = extOf(name);
  if (ext !== 'dwg') lastDwg = null;
  if (isTextExt(ext)) { h().showText(await blob.text()); return; }
  if (IMAGE_EXT.includes(ext)) { h().showBlob(blob, name, 'image'); return; }
  if (ext === 'pdf') { await showPdfBytes(await blob.arrayBuffer(), name); return; }
  if (OFFICE_EXT.includes(ext)) { await convertOfficeBuffer(await blob.arrayBuffer(), name); return; }
  if (ext === 'dwg' || ext === 'dxf') { await convertCadBuffer(await blob.arrayBuffer(), name, ext); return; }
  if (isGerberExt(ext)) { await convertGerberBuffer(await blob.arrayBuffer(), name); return; }
  if (isOrcadExt(ext)) { await convertOrcadBuffer(await blob.arrayBuffer(), name); return; }
  if (ext === 'cdr') { await convertCdrBuffer(await blob.arrayBuffer(), name); return; }
  if (isArchiveExt(ext)) { await openArchiveBuffer(await blob.arrayBuffer(), name); return; }
  if (is3dExt(ext)) { await show3dFile(await blob.arrayBuffer(), name); return; }
  h().toast(t('opener.archiveNoPreview', { ext }), 5000);
}
