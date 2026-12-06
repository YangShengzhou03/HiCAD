/* 转换对话框的编排（src/web/convert.ts 全量移植）：
 * 多选输入文件 + 输出文件夹（File System Access API），逐个 POST /api/convert/pdf，
 * 写回所选文件夹；没有文件夹能力（HTTP 部署 / Firefox）或写入被拒时改为下载，
 * 多个文件打包成一个 stored ZIP。选过的目录句柄存 IndexedDB，名字存 localStorage，
 * 重开对话框时先展示记忆的名字再去验证授权。 */

import { nextTick } from 'vue';
import { ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useConvertStore } from '../stores/convert';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/** File System Access API 的目录句柄（权限查询/申请在 Chromium 上可用，其余浏览器没有）。 */
export type DirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
  removeEntry?: (name: string) => Promise<void>;
};

/* ---------- 记住输出文件夹（IndexedDB） ---------- */

const DB_NAME = 'hicad';
const STORE = 'handles';
const DIR_KEY = 'convOutDir';

function idb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      /* 版本 2 用于修复早期构建遗留在版本 1 且没有对象仓库的数据库：以版本 1 打开
       * 永远不会触发 onupgradeneeded。 */
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(key: string): Promise<DirHandle | null> {
  const db = await idb();
  if (!db) return null;
  try {
    return await new Promise<DirHandle | null>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as DirHandle) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: DirHandle): Promise<void> {
  const db = await idb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ } finally {
    db.close();
  }
}

async function idbDel(key: string): Promise<void> {
  const db = await idb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ } finally {
    db.close();
  }
}

/* ---------- 标签 ---------- */

/* 文件夹句柄存放在 IndexedDB，浏览器可能拒绝或丢弃；文件夹名字很小，也存进
 * localStorage，这样即使只剩名字幸存，面板也能说明将要重开的是哪个文件夹。 */
const DIR_NAME_KEY = 'hicad.outDirName';

function rememberDirName(name: string): void {
  try { localStorage.setItem(DIR_NAME_KEY, name); } catch { /* 隐私模式 */ }
}

function lastDirName(): string {
  try { return localStorage.getItem(DIR_NAME_KEY) || ''; } catch { return ''; }
}

/* 文件夹选择器是 Chromium 的 API，只在安全上下文中存在。 */
export const canPickFolder = typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
const secureContext = (window as unknown as { isSecureContext?: boolean }).isSecureContext !== false;

/** 无文件夹能力时说明原因 + 替代方案（convert.ts 的 conv-note 文案）。 */
export function folderNote(): string {
  if (canPickFolder) return '';
  const why = secureContext
    ? t('conv.noteNoApi')
    : t('conv.noteHttp');
  return t('conv.noteBase', { why });
}

/* ---------- 状态镜像 ---------- */

let dir: DirHandle | null = null;
let timer: number | null = null;
let started = 0;

const pad = (n: number): string => String(n).padStart(2, '0');

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}.${Math.floor((ms % 1000) / 100)}`;
}

function updateOutLabel(needsPermission = false): void {
  const store = useConvertStore();
  if (!canPickFolder) { store.outLabel = t('conv.outDownload'); store.outReady = false; return; }
  if (!dir) {
    const last = lastDirName();
    store.outLabel = last ? t('conv.outNeedRepick', { name: last }) : t('conv.notSelected');
    store.outReady = false;
    return;
  }
  store.outLabel = needsPermission ? t('conv.outNeedAuth', { name: dir.name }) : dir.name;
  store.outReady = true;
}

/* ---------- 打开对话框 / 恢复目录 ---------- */

/** 存储的句柄仍指向文件夹，但浏览器重启后写入授权会被丢弃：转换时重新询问；
 * 文件夹已不存在时回退到选择器。 */
async function restoreDir(): Promise<void> {
  if (!canPickFolder) { updateOutLabel(); return; }
  updateOutLabel();
  const saved = await idbGet(DIR_KEY);
  if (!saved) { updateOutLabel(); return; }
  dir = saved;
  rememberDirName(saved.name || '');
  try {
    const state = await saved.queryPermission?.({ mode: 'readwrite' });
    updateOutLabel(state !== 'granted');
  } catch {
    /* 文件夹自上次后被移动或删除：丢弃句柄但保留名字 */
    dir = null;
    await idbDel(DIR_KEY);
    updateOutLabel();
  }
}

export async function openConvertDialog(): Promise<void> {
  const store = useConvertStore();
  store.files = [];
  store.busy = false;
  store.progressText = '—';
  store.progressPct = -1;
  store.elapsedLabel = '00:00.0';
  store.failures = [];
  store.open = true;
  await nextTick();
  void restoreDir();
}

export function closeConvertDialog(): void {
  useConvertStore().open = false;
  if (timer !== null) { window.clearInterval(timer); timer = null; }
}

/* ---------- 输入文件 / 输出文件夹 ---------- */

export function setConvertFiles(files: File[]): void {
  const store = useConvertStore();
  store.files = files.map((f) => ({ name: f.name, size: f.size }));
}

export async function pickOutputFolder(): Promise<void> {
  if (!canPickFolder) return;
  const picker = (window as unknown as { showDirectoryPicker?: (o?: { mode?: 'readwrite'; id?: string; startIn?: DirHandle }) => Promise<DirHandle> }).showDirectoryPicker;
  if (!picker) return;
  try {
    dir = await picker({ mode: 'readwrite', id: 'hicad-out', startIn: dir ?? undefined });
    await idbSet(DIR_KEY, dir);
    rememberDirName(dir.name);
    updateOutLabel();
  } catch (err) {
    const e = err as { name?: string; message?: string };
    if (e && e.name !== 'AbortError') void ElMessageBox.alert(t('conv.pickOutFailed', { message: e.message || e }), t('conv.title'));
  }
}

/* ---------- 写盘 / 下载 / ZIP ---------- */

/* 向所选文件夹写入时，若同名 PDF 已存在，Chromium File System Access 可能报错：
 * 清除陈旧条目并重试一次，再失败则回退为普通下载，保证用户仍能拿到文件。 */
async function writeToDir(target: DirHandle, outName: string, blob: Blob): Promise<void> {
  try { await target.removeEntry?.(outName); } catch { /* ignore */ }
  const handle = await target.getFileHandle(outName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

function downloadBlob(blob: Blob, outName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = outName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ---------- 下载回退用的 ZIP（stored，不压缩） ----------
 * 服务器部署无法写入本地文件夹：一个 stored（未压缩）ZIP 只需一次点击、得到一个文件；
 * PDF 本身已是 deflate 压缩。名字带 UTF-8 标志，中文图纸名解压后不乱码。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipBlob(entries: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);      /* 所需版本 */
    lv.setUint16(6, 0x0800, true);  /* UTF-8 文件名 */
    lv.setUint16(8, 0, true);       /* stored（不压缩） */
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    parts.push(local, entry.data);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    central.push(cd);
    offset += local.length + size;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end] as BlobPart[], { type: 'application/zip' });
}

const outNameFor = (name: string): string => name.replace(/\.[^.]+$/, '') + '.pdf';

function stopTimer(): void {
  if (timer !== null) { window.clearInterval(timer); timer = null; }
}

/* ---------- 转换 ---------- */

export async function startConvert(): Promise<void> {
  const store = useConvertStore();
  if (store.busy) return;
  const names = store.files.map((f) => f.name);
  if (!names.length) { void ElMessageBox.alert(t('conv.needInput'), t('conv.title')); return; }
  if (canPickFolder && !dir) { void ElMessageBox.alert(t('conv.needOutput'), t('conv.title')); return; }

  /* 这次点击是用户手势，允许我们重新授予记忆文件夹的权限 */
  if (canPickFolder && dir) {
    rememberDirName(dir.name);
    try {
      const state = await dir.queryPermission?.({ mode: 'readwrite' });
      if (state !== 'granted') {
        const asked = await dir.requestPermission?.({ mode: 'readwrite' });
        if (asked !== 'granted') {
          void ElMessageBox.alert(t('conv.permissionDenied'), t('conv.title'));
          return;
        }
      }
    } catch (err) {
      void ElMessageBox.alert(t('conv.accessOutFailed', { message: (err as Error)?.message ?? err }), t('conv.title'));
      return;
    }
  }

  store.busy = true;
  store.progressPct = 0;
  started = Date.now();
  store.elapsedLabel = '00:00.0';
  timer = window.setInterval(() => { store.elapsedLabel = fmt(Date.now() - started); }, 100);

  const failures: string[] = [];
  let downloaded = 0;
  let done = 0;
  /* 没有文件夹选择器时，多个 PDF 打包成一个 ZIP，而不是每个文件各触发一次下载
   * （浏览器会要求用户逐一确认） */
  const bundle = !canPickFolder && names.length > 1;
  const bundled: { name: string; data: Uint8Array }[] = [];

  for (let i = 0; i < names.length; i++) {
    const f = store.files[i];
    done++;
    store.progressText = t('conv.progressRow', { done, total: names.length, name: f.name });
    store.progressPct = Math.round((done / names.length) * 100);
    const outName = outNameFor(f.name);
    try {
      /* --- 第 1 步：服务器转换；它的错误信息已是面向用户的中文 --- */
      const blob = await api.convertPdf(await fileBlob(f), f.name);

      /* --- 第 2 步：保存进所选文件夹；没有文件夹选择器时改为下载——多个 PDF 打包成
       * 一个 ZIP。写入被拒同样回退为下载，文件不会丢失。 --- */
      if (canPickFolder && dir) {
        try {
          await writeToDir(dir, outName, blob);
        } catch {
          downloadBlob(blob, outName);
          downloaded++;
          await new Promise((r) => setTimeout(r, 400));
        }
      } else if (bundle) {
        bundled.push({ name: outName, data: new Uint8Array(await blob.arrayBuffer()) });
      } else {
        downloadBlob(blob, outName);
        downloaded++;
        /* 浏览器会丢弃同一 tick 里触发的下载，因此拉开间隔 */
        await new Promise((r) => setTimeout(r, 400));
      }
    } catch (err) {
      failures.push(t('conv.failureRow', { name: f.name, message: err instanceof Error ? err.message : String(err) }));
    }
  }

  /* 整批打包成一个 ZIP；打包失败仍逐个下载 */
  let zipped = 0;
  if (bundled.length) {
    try {
      const base = (names[0] || t('doc.nameFallback')).replace(/\.[^.]+$/, '');
      downloadBlob(zipBlob(bundled), t('conv.zipName', { base, count: bundled.length }));
      zipped = bundled.length;
      await new Promise((r) => setTimeout(r, 400));
    } catch {
      for (const entry of bundled) {
        downloadBlob(new Blob([entry.data] as BlobPart[], { type: 'application/pdf' }), entry.name);
        downloaded++;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  store.elapsedLabel = fmt(Date.now() - started);
  stopTimer();
  store.busy = false;
  store.failures = failures;

  const ok = names.length - failures.length;
  if (failures.length) {
    const summary = t('conv.doneFailed', { ok, fail: failures.length });
    store.progressText = summary;
    void ElMessageBox.alert(
      `${summary}\n\n` + failures.slice(0, 8).join('\n')
      + (failures.length > 8 ? t('conv.moreFailures', { count: failures.length - 8 }) : ''),
      t('conv.title')
    );
  } else if (zipped) {
    store.progressText = t('conv.doneZipped', { ok, zipped });
  } else if (downloaded) {
    if (canPickFolder) {
      void ElMessageBox.alert(t('conv.donePartial', { ok, downloaded }), t('conv.title'));
    } else {
      store.progressText = t('conv.doneDownloaded', { ok });
    }
  } else {
    store.progressText = t('conv.doneWritten', { ok });
  }
}

/* files 镜像里只存了名字与大小：真正的 File 对象由选择器经 fileBuckets 交给这里。 */
const fileBuckets: File[] = [];

export function keepConvertFiles(files: File[]): void {
  fileBuckets.length = 0;
  for (const f of files) fileBuckets.push(f);
  setConvertFiles(files);
}

function fileBlob(row: { name: string }): Promise<ArrayBuffer> {
  const f = fileBuckets.find((x) => x.name === row.name) || null;
  if (!f) return Promise.reject(new Error(t('conv.fileRemoved')));
  return f.arrayBuffer();
}
