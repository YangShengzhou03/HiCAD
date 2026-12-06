/* 拖放打开（app.ts bindDrop 589-640）：
 * 整个窗口都是拖放目标 —— 用户拖到看得见的任何地方，而不是一条 20 px 的窄带；
 * 拖进文件夹/链接时明说，而不是没有反应。 */

import { onBeforeUnmount, onMounted } from 'vue';
import { useUiStore } from '../stores/ui';
import { loadFile } from './useFileOpen';
import { toast } from './useToast';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

let dropDepth = 0;
let dropHideTimer = 0;

function hasFiles(ev: DragEvent): boolean {
  const types = ev.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
  return false;
}

/** 绑定窗口级拖放。返回解绑函数。 */
export function bindDrop(): () => void {
  const onDragEnter = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    /* enter/leave 在指针经过的每个元素上都触发：计数器让提示在拖动还在窗口里时保持 */
    dropDepth++;
    if (dropHideTimer) { window.clearTimeout(dropHideTimer); dropHideTimer = 0; }
    useUiStore().dropHint = true;
  };
  const onDragOver = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    dropDepth = Math.max(0, dropDepth - 1);
    if (dropDepth === 0) {
      if (dropHideTimer) window.clearTimeout(dropHideTimer);
      dropHideTimer = window.setTimeout(() => { dropHideTimer = 0; useUiStore().dropHint = false; }, 120);
    }
  };
  const onDrop = (ev: DragEvent): void => {
    if (!ev.dataTransfer) return;
    ev.preventDefault();
    dropDepth = 0;
    useUiStore().dropHint = false;
    const files = Array.from(ev.dataTransfer.files || []);
    if (!files.length) {
      /* 文件夹、链接或选中的文本：说发生了什么，而不是装作无事 */
      toast(t('drop.noFiles'), 4000);
      return;
    }
    if (files.length > 1) toast(t('drop.multiFiles', { count: files.length }), 4000);
    void loadFile(files[0]);
  };
  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  return () => {
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
  };
}

/** 组件侧组合器。 */
export function useDropOpen(): void {
  let unbind: (() => void) | null = null;
  onMounted(() => { unbind = bindDrop(); });
  onBeforeUnmount(() => { unbind?.(); unbind = null; });
}
