/* 会话字节缓存：只负责把「当前打开的文件字节」存进 Cache API，
 * 供导出 PDF（useDocCommands.cmdExportPdf）读取原始源文件。
 * 不再做刷新自动重开（用户明确不要）：刷新后从空白开始。 */

const SESSION_CACHE = 'hicad-session-file';
const SESSION_CACHE_KEY = '/session/source';

/** 记住当前打开的文件字节（供导出 PDF 用）；同名同大小跳过，避免重复写缓存。 */
export async function rememberOpen(entry: { kind: 'file'; file: File } | { kind: 'paged'; file: File; pages: string[] } | { kind: 'url'; name?: string; url: string }): Promise<void> {
  if (entry.kind === 'url') return;
  try {
    const cache = await caches.open(SESSION_CACHE);
    const old = await cache.match(SESSION_CACHE_KEY);
    if (old) {
      const buf = await old.arrayBuffer();
      if (buf.byteLength === entry.file.size) return;
    }
    await cache.put(SESSION_CACHE_KEY, new Response(entry.file));
  } catch { /* 缓存失败不影响打开 */ }
}

/** 导出 PDF 用：取回源文件字节；没有就返回 null。 */
export async function takeSourceBytes(): Promise<ArrayBuffer | null> {
  try {
    const cache = await caches.open(SESSION_CACHE);
    const hit = await cache.match(SESSION_CACHE_KEY);
    return hit ? await hit.arrayBuffer() : null;
  } catch { return null; }
}
