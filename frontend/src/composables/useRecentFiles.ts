/* 最近打开的文件：localStorage 存清单，文件字节存 Cache API（'hicad-recent'）。
 * 浏览器拿不到本地路径，重开只能凭字节：点"最近打开"里的条目时从缓存取回 File 再走
 * 打开流程。上限 8 条，超出时淘汰最旧的（清单与缓存一起删）。 */

import { ref } from 'vue';
import { toast } from './useToast';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

const LIST_KEY = 'hicad.recent';
const CACHE_NAME = 'hicad-recent';
const MAX = 8;

export interface RecentEntry {
  /** 缓存里的 key（含时间戳，重名不冲突） */
  key: string;
  name: string;
  size: number;
  type: string;
  ts: number;
}

export const recents = ref<RecentEntry[]>(loadList());

function loadList(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    const list = raw ? (JSON.parse(raw) as RecentEntry[]) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function saveList(): void {
  try { localStorage.setItem(LIST_KEY, JSON.stringify(recents.value)); } catch { /* ignore */ }
}

/** 打开成功后记一条（同一文件按 name+size 去重，提到最前）。 */
export function addRecent(file: File): void {
  const existing = recents.value.findIndex((r) => r.name === file.name && r.size === file.size);
  if (existing >= 0) {
    const hit = recents.value.splice(existing, 1)[0];
    hit.ts = Date.now();
    recents.value.unshift(hit);
    saveList();
    return;
  }
  const key = `/hicad/recent/${Date.now()}/${file.name}`;
  void (async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(key, new Response(file));
    } catch { /* 没有缓存：这条只留清单，点开时提示文件失效 */ }
  })();
  recents.value.unshift({ key, name: file.name, size: file.size, type: file.type, ts: Date.now() });
  while (recents.value.length > MAX) {
    const dropped = recents.value.pop();
    if (dropped) void caches.open(CACHE_NAME).then((c) => c.delete(dropped.key)).catch(() => {});
  }
  saveList();
}

/** 重开一条最近文件：缓存里取回字节，交给调用方注入的统一打开入口。
 *  loader 由 MenuBar 传入（loadFile），避免本模块与 useFileOpen 相互依赖。 */
export async function openRecent(entry: RecentEntry, load: (file: File) => Promise<void>): Promise<void> {
  try {
    const cache = await caches.open(CACHE_NAME);
    const res = await cache.match(entry.key);
    if (!res) throw new Error(t('recent.cacheExpired'));
    const blob = await res.blob();
    await load(new File([blob], entry.name, { type: entry.type || blob.type }));
  } catch (err) {
    toast(t('recent.reopenFailed', { name: entry.name, reason: err instanceof Error ? err.message : String(err) }), 5000);
  }
}
