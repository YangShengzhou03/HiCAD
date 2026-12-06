/* 文字偏移（app.ts setTextNudge/applyStoredTextNudge/nudgeKey）：
 * Alt+方向键把全部文字挪一个毫米的零头去对齐参考 CAD；数值为打开的图纸记忆，
 * 也作为下一个文件的默认。 */

import { engine } from './instance';
import { requestDraw } from './useTool';

/** 按打开的文件名记忆（hicad.textNudge.<name>）；无名文档只有全局默认。 */
function nudgeKey(): string {
  const name = engine.doc.name || '';
  return name ? `hicad.textNudge.${name}` : '';
}

export function textNudge(): { x: number; y: number } {
  return engine.textNudge;
}

export function setTextNudge(next: { x: number; y: number }): void {
  engine.textNudge = next;
  try {
    localStorage.setItem('hicad.textNudge', JSON.stringify(next));
    const key = nudgeKey();
    if (key) localStorage.setItem(key, JSON.stringify(next));
  } catch { /* ignore */ }
  requestDraw();
}

/** 图纸载入后放回它自己记忆的偏移。 */
export function applyStoredTextNudge(): void {
  const key = nudgeKey();
  if (!key) return;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const n = JSON.parse(raw) as { x?: number; y?: number };
    const nx = Number(n.x);
    const ny = Number(n.y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) engine.textNudge = { x: nx, y: ny };
  } catch { /* ignore */ }
  requestDraw();
}

/** boot 的全局默认（hicad.textNudge）。 */
export function loadDefaultTextNudge(): void {
  try {
    const raw = localStorage.getItem('hicad.textNudge');
    if (!raw) return;
    const n = JSON.parse(raw) as { x?: number; y?: number };
    const nx = Number(n.x);
    const ny = Number(n.y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) engine.textNudge = { x: nx, y: ny };
  } catch { /* ignore */ }
}
