/* 字体方案（app.ts loadFontChoices/syncFontButton/rerenderWithFontMode/loadDocFonts）：
 * 候选列表来自 /api/fonts；方案按图纸记忆；切换对屏上 DWG 原地重转换，
 * 保留当前图页与缩放（变的只是字形，不是几何）。 */

import { api } from '../api/client';
import type { Doc } from '@shared/core';
import { convertDwgBuffer, getLastDwg } from '../core/opener';
import { engine, urlParams } from './instance';
import { useDocStore } from '../stores/doc';
import { useFontStore } from '../stores/font';
import { toast } from './useToast';
import { i18n } from '../i18n';
import { showPage } from './usePagedDoc';
import { isKnownFontMode } from './font-mode';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export { isKnownFontMode };

/** boot 的 ?font= 参数：第一次转换就带着它发请求（工具的 A/B 开关）。 */
export function applyFontParam(): void {
  const font = urlParams.get('font');
  if (font) useFontStore().fontMode = font;
}

/** /api/fonts 的候选列表（笔画字体在前，轮廓字体在后）。 */
export async function loadFontChoices(): Promise<void> {
  const store = useFontStore();
  try {
    const payload = await api.fonts();
    store.strokeChoices = payload?.stroke || [];
    store.outlineChoices = payload?.outline || payload?.fonts || [];
  } catch {
    store.strokeChoices = [];
    store.outlineChoices = [];
  }
  /* 打开 DWG 可以在工具栏首次绘制之后带回按图纸记忆的方案 */
  syncFontPublish();
}

/** 让发布值与真实方案一致：未知值回落 auto（旧 syncFontButton 的语义）。 */
export function syncFontPublish(): void {
  const store = useFontStore();
  const wanted = store.fontMode || 'auto';
  if (!isKnownFontMode(wanted, store.strokeChoices, store.outlineChoices)) store.fontMode = 'auto';
}

/** host 回调的裸设置（convertDwgBuffer 的自动 Creo 切换）：只改值，不重转换。 */
export function setFontModeRaw(mode: string): void {
  useFontStore().fontMode = mode;
}

/** 用户在下拉框里换方案：按图纸记忆；屏上有 DWG 就原地重转换。 */
export async function applyFontChoice(value: string, label: string): Promise<void> {
  const store = useFontStore();
  store.fontMode = value;
  try {
    const name = useDocStore().docName || '';
    if (name) localStorage.setItem(`hicad.fontMode.${name}`, value);
  } catch { /* ignore */ }
  if (!getLastDwg()) {
    toast(t('fonts.applied', { font: label || value }), 3000);
    return;
  }
  if (store.busy) return;
  store.busy = true;
  toast(t('fonts.converting', { font: label || value }), 4000);
  try {
    await rerenderWithFontMode();
    toast(t('fonts.converted', { font: label || value }), 3000);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 6000);
  } finally {
    store.busy = false;
  }
}

/** 对已打开的 DWG 原地重转换，保留当前图页与视图（只有字形变）。 */
export async function rerenderWithFontMode(): Promise<void> {
  const last = getLastDwg();
  if (!last) return;
  const page = engine.pageIndex;
  const view = { ...engine.view };
  await convertDwgBuffer(last.buf.slice(0), last.name, true);
  if (pageRowsCount() > page) {
    showPage(page);
    engine.applyView(view);
    engine.requestDraw();
  }
}

function pageRowsCount(): number {
  return useDocStore().pageCount;
}

/** 图纸自带的 TTF/OTF 注册为 FontFace 并把文字指到它。 */
const loadedTtf = new Map<string, string>();

export async function loadDocFonts(doc: Doc): Promise<void> {
  const files = new Set<string>();
  for (const e of doc.entities) {
    if (e.type === 'text' && e.fontFile && /\.(ttf|otf)$/i.test(e.fontFile)) files.add(e.fontFile.toLowerCase());
  }
  if (!files.size) return;
  await Promise.all([...files].map(async (file) => {
    if (loadedTtf.has(file)) return;
    try {
      const buf = await api.font(file);
      if (!buf) return;
      const family = 'HiCAD_' + file.replace(/[^a-z0-9]/gi, '_');
      const face = new FontFace(family, buf);
      await face.load();
      document.fonts.add(face);
      loadedTtf.set(file, family);
    } catch { /* 保持映射的 family 回退 */ }
  }));
  for (const e of doc.entities) {
    if (e.type !== 'text' || !e.fontFile) continue;
    const family = loadedTtf.get(e.fontFile.toLowerCase());
    if (family) e.fontFamily = `"${family}"`;
  }
}
