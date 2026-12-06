/* 文档级命令（app.ts cmdSave/cmdPng/cmdExportPdf/cmdCloseCurrent/cmdNew 3674-3800）：
 * 保存 .hcad、导出 PNG（离屏白底重绘）、导出 PDF（缓存的源字节走 /api/convert/pdf）、
 * 关闭当前（压缩包 → 3D → 覆盖层 → 图纸，逐层让位）。 */

import { bboxOf, clamp, sample } from '@shared/core';
import type { Pt } from '@shared/core';
import { api } from '../api/client';
import { ElLoading, ElMessageBox } from 'element-plus';
import { takeSourceBytes } from '../core/session';
import { engine } from './instance';
import { useUiStore } from '../stores/ui';
import { toast } from './useToast';
import { i18n } from '../i18n';
import { publishDocState } from './usePagedDoc';
import { useTabsStore, closeTab } from '../stores/tabs';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/* ---------------- 保存 ---------------- */

/** 屏上图纸存回 .hcad（引擎的 serialize → JSON 下载）。 */
export function cmdSave(): void {
  const doc = engine.doc;
  const name = (doc.name || t('doc.untitled')).replace(/\.hcad$/i, '') + '.hcad';
  const data = JSON.stringify(doc.serialize(), null, 1);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  doc.dirty = false;
  publishDocState();
  toast(t('doc.saved', { name }));
}

/* ---------------- 导出 PNG ---------------- */

/** 可见实体离屏重绘成白底 PNG（cmdPng 3751-3797）。 */
export function cmdPng(): void {
  const doc = engine.doc;
  const es = doc.entities.filter((e) => doc.visible(e));
  if (!es.length) { toast(t('doc.empty')); return; }
  const b = bboxOf(es);
  if (!b) return;
  const bw = Math.max(b.x2 - b.x1, 1e-6), bh = Math.max(b.y2 - b.y1, 1e-6);
  const W = 1600, H = clamp(Math.round((W * bh) / bw), 300, 1600);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  const s = Math.min((W - 80) / bw, (H - 80) / bh);
  const ox = (b.x1 + b.x2) / 2, oy = (b.y1 + b.y2) / 2;
  const toS = (p: Pt): Pt => ({ x: (p.x - ox) * s + W / 2, y: H / 2 - (p.y - oy) * s });
  const color = (hex: string): string => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#111';
    const r = parseInt(m[1].slice(0, 2), 16), gg = parseInt(m[1].slice(2, 4), 16), bb = parseInt(m[1].slice(4, 6), 16);
    return 0.2126 * r + 0.7152 * gg + 0.0722 * bb > 205 ? '#111111' : hex;
  };
  for (const e of es) {
    if (e.type === 'text') {
      const p = toS(e.p);
      g.fillStyle = color(doc.layerColor(e));
      g.font = `${Math.max(8, e.h * s)}px "Microsoft YaHei UI",sans-serif`;
      g.fillText(e.text, p.x, p.y);
      continue;
    }
    g.strokeStyle = color(doc.layerColor(e));
    g.lineWidth = 2;
    g.beginPath();
    for (const seg of sample(e)) {
      const p0 = toS(seg.pts[0]); g.moveTo(p0.x, p0.y);
      for (let i = 1; i < seg.pts.length; i++) { const p = toS(seg.pts[i]); g.lineTo(p.x, p.y); }
      if (seg.closed && seg.pts.length > 2) g.closePath();
    }
    g.stroke();
  }
  c.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (doc.name || t('doc.untitled')).replace(/\.hcad$/i, '') + '.png';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }, 'image/png');
}

/* ---------------- 导出 PDF ---------------- */

/** 源字节经宿主转回 PDF 再下载（cmdExportPdf 3711-3749）。字节数据来自会话缓存 ——
 *  导出的正是打开屏上的那份；不是从文件打开的图纸（嵌入数据/新建）没有字节可转。 */
export async function cmdExportPdf(): Promise<void> {
  const name = engine.doc.name || t('doc.nameFallback');
  if (!engine.doc.entities.length) { toast(t('doc.noExportContent'), 3000); return; }
  let file: File | null = null;
  try {
    const bytes = await takeSourceBytes();
    if (bytes) file = new File([bytes], name);
  } catch { /* 没有缓存字节：继续走下面已载入文档的判断 */ }
  if (!file) {
    toast(t('doc.notFromFile'), 5000);
    return;
  }
  const load = ElLoading.service({ lock: true, text: t('doc.exporting', { name }) });
  try {
    const pdf = await api.convertPdf(await file.arrayBuffer(), name);
    const out = name.replace(/\.[^.]+$/, '') + '.pdf';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pdf);
    link.download = out;
    document.body.appendChild(link); link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 400);
    toast(t('doc.exported', { name: out, size: (pdf.size / 1024 / 1024).toFixed(2) }), 6000);
  } catch (err) {
    toast(t('doc.exportFailed', { message: err instanceof Error ? err.message : String(err) }), 7000);
  } finally {
    load.close();
  }
}

/* ---------------- 关闭当前 ---------------- */

/** 关闭一个页签（带未保存确认）：菜单"关闭当前"与页签 × 都走这里。
 *  只有活动页签才有活文档可丢——非活动页签的快照本来就是落盘过的状态。 */
export async function closeTabConfirmed(id: string): Promise<void> {
  const tabs = useTabsStore();
  const target = tabs.tabs.find((t) => t.id === id);
  if (!target) return;
  if (tabs.activeId === id && engine.doc.dirty) {
    try {
      await ElMessageBox.confirm(t('doc.closeConfirmText', { name: target.title || engine.doc.name || t('doc.closeFallbackName') }), t('doc.closeConfirmTitle'), {
        confirmButtonText: t('doc.closeConfirmOk'),
        cancelButtonText: t('doc.closeCancel'),
        type: 'warning'
      });
    } catch { return; }
  }
  closeTab(id);
  toast(t('doc.closeToast'), 3000);
}

/** 关闭正在显示的东西：压缩包 → 3D → 文档覆盖层 → 图纸（cmdCloseCurrent 3695-3709）。
 *  多页签：这里的"关闭"就是关掉活动页签——快照随之丢弃，相邻页签换上屏。 */
export async function cmdCloseCurrent(): Promise<void> {
  const tabs = useTabsStore();
  const ui = useUiStore();
  /* 屏上什么都没有：没有页签可关 */
  const active = tabs.active;
  const hasContent = !!active && (!!active.snapshot || !!ui.archiveId || ui.docViewOpen || ui.view3dOpen || engine.doc.entities.length);
  if (!active || !hasContent) { toast(t('doc.noOpenDrawing'), 3000); return; }
  await closeTabConfirmed(active.id);
}
