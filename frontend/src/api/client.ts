/* HiCAD 宿主 API 的类型化客户端（见 src/server/server.ts）。UI 要访问的每个端点在
 * 这里都是一个函数，组件从不手工拼 fetch 调用。 */

import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export interface ConvertStats {
  sourceEntities?: number;
  outputEntities?: number;
  layers?: number;
  ms?: number;
  tables?: number;
}

export interface FontChoice {
  file: string;
  label: string;
  kind?: 'shx' | 'ttf';
  big?: string;
  hint?: string;
  url?: string;
}

export interface DocMetaPayload {
  name: string;
  layers: Array<{ name: string; color: string; visible: boolean }>;
  currentLayer: string;
  lineScale?: number;
  format?: string;
  version?: number;
  pages: Array<{ name: string; count: number }>;
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  try {
    const payload = (await res.json()) as { error?: string };
    return payload.error || `${fallback}${t('api.httpError', { status: res.status })}`;
  } catch {
    return `${fallback}${t('api.httpError', { status: res.status })}`;
  }
}

/** GET 一个 JSON 端点；任何失败都返回 null（调用方把它当作“没有返回内容”）。 */
export async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** 向转换端点 POST 原始字节并读取 JSON 应答。 */
async function postBytesJson<T>(url: string, buf: ArrayBuffer, headers: Record<string, string> = {}, fallback: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
    body: buf
  });
  const payload = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error((payload as { error?: string }).error || (await errorOf(res, fallback)));
  return payload as T;
}

export const api = {
  health: () => fetchJson<{ app: string; build?: number }>('/api/health'),
  ping: (sid: string) => fetchJson<{ build?: number }>(`/api/ping?sid=${encodeURIComponent(sid)}`),
  fonts: () =>
    fetchJson<{ stroke?: FontChoice[]; outline?: FontChoice[]; fonts?: FontChoice[] }>('/api/fonts'),
  openPending: () => fetchJson<{ url?: string; name?: string; pdf?: string } | null>('/api/open/pending'),
  taskbarStrip: () => fetchJson<{ strip?: string } | null>('/api/window?action=taskbar'),
  windowCommand: (action: 'minimize' | 'close') =>
    fetch(`/api/window?action=${action}`, { cache: 'no-store' }).then((r) => r.status),

  convertDwg: (buf: ArrayBuffer, fontMode: string) =>
    postBytesJson<{ doc: unknown; stats?: ConvertStats }>('/api/convert/dwg', buf, { 'x-font-mode': fontMode }, t('api.dwgFailed')),
  convertDxf: (buf: ArrayBuffer) =>
    postBytesJson<{ doc: unknown; stats?: ConvertStats }>('/api/convert/dxf', buf, {}, t('api.dxfFailed')),
  convertGerber: (buf: ArrayBuffer) =>
    postBytesJson<{ doc: unknown; stats?: ConvertStats }>('/api/convert/gerber', buf, {}, t('api.gerberFailed')),
  convertDsnPaged: (buf: ArrayBuffer, name: string) =>
    postBytesJson<{ token: string; pages?: number; stats?: ConvertStats }>(
      '/api/convert/dsn?paged=1', buf, { 'X-File-Name': encodeURIComponent(name) }, t('api.dsnFailed')),
  convertOdb: (buf: ArrayBuffer, name: string) =>
    postBytesJson<{ doc: unknown; stats?: ConvertStats }>(
      '/api/convert/tgz', buf, { 'x-file-name': encodeURIComponent(name) }, t('api.odbFailed')),
  convertOffice: async (buf: ArrayBuffer, name: string): Promise<ArrayBuffer> => {
    const res = await fetch('/api/convert/office', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
      body: buf
    });
    if (!res.ok) throw new Error(await errorOf(res, t('api.officeFailed')));
    return await res.arrayBuffer();
  },
  convertCdr: async (buf: ArrayBuffer): Promise<ArrayBuffer> => {
    const res = await fetch('/api/convert/cdr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buf
    });
    if (!res.ok) throw new Error(await errorOf(res, t('api.cdrFailed')));
    return await res.arrayBuffer();
  },
  convertPdf: async (buf: ArrayBuffer, name: string, font = 'auto'): Promise<Blob> => {
    const res = await fetch(`/api/convert/pdf?filename=${encodeURIComponent(name)}&font=${encodeURIComponent(font)}&inline=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buf
    });
    if (!res.ok) throw new Error(await errorOf(res, t('api.pdfExportFailed')));
    return await res.blob();
  },

  docMeta: (token: string) => fetchJson<DocMetaPayload>(`/api/doc/meta?t=${encodeURIComponent(token)}`),
  docPage: (token: string, index: number) =>
    fetchJson<{ index: number; pages: number; entities: unknown[] }>(`/api/doc/page?t=${encodeURIComponent(token)}&i=${index}`),

  /** 图纸自带 TTF/OTF 的字节（loadDocFonts 注册 FontFace 用）；null = 宿主没有。 */
  font: async (name: string): Promise<ArrayBuffer | null> => {
    try {
      const res = await fetch(`/api/font?name=${encodeURIComponent(name)}`, { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  },

  archiveOpen: async (buf: ArrayBuffer, name: string) => {
    const res = await fetch('/api/archive/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
      body: buf
    });
    const payload = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    if (!res.ok) throw new Error((payload as { error?: string }).error || t('api.archiveOpenFailed'));
    return payload as { id: string; entries: Array<{ path: string; size: number }> };
  },
  archiveExtract: async (id: string, path: string): Promise<Blob> => {
    const res = await fetch('/api/archive/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, path })
    });
    if (!res.ok) throw new Error(await errorOf(res, t('api.extractFailed')));
    return await res.blob();
  },
  archiveClose: (id: string) =>
    fetch('/api/archive/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }),
  probeReport: (body: unknown) =>
    fetch('/api/probe-report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined),
  captureScreen: async (): Promise<Blob> => {
    const res = await fetch('/api/capture/screen', { method: 'POST', cache: 'no-store' });
    if (!res.ok) throw new Error(await errorOf(res, t('api.captureFailed')));
    return await res.blob();
  }
};
