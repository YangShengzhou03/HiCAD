#!/usr/bin/env node
/* HiCAD local static host. Zero dependencies. */
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { convertDwg, type FontMode } from './dwg.js';
import { convertDxf } from './dxf.js';
import { convertGerber } from './gerber.js';
import { convertOrcadBest } from './orcad-convert.js';
import { convertOfficeToPdf, officeKind } from './office.js';
import { openArchive, extractArchiveEntry, dropArchive } from './archive.js';
import { convertCdr } from './cdr.js';
import { convertOdbTgz } from './odb.js';
import { convertDocToPdf } from './pdf.js';
import { listFontChoices, listStrokeFonts, resolveFontChoice } from './fonts.js';
import { createFeedbackStore, STATUS_TEXT } from './feedback.js';
import type { FeedbackStatus } from './feedback.js';
import { ROOT } from './paths.js';

const VERSION = '2026.1';

/* Stamp of the newest file the browser actually loads (compiled web scripts, stylesheet,
 * page and server code). The page compares it with its own load time and reloads when a
 * rebuild happened underneath it: without this an already-open window keeps running the old
 * script and shows the old behaviour long after the fix was built. */
let stampCache = 0;
let stampReadAt = 0;
function webBuild(): number {
  const now = Date.now();
  if (now - stampReadAt < 1000) return stampCache;
  stampReadAt = now;
  let newest = 0;
  for (const rel of [
    'dist/server/server.js', 'dist/ui/index.html', 'public/index.html'
  ]) {
    try {
      const mtime = statSync(join(ROOT, rel)).mtimeMs;
      if (mtime > newest) newest = mtime;
    } catch { /* not built yet */ }
  }
  stampCache = Math.round(newest);
  return stampCache;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.hcad': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

/* Client-chosen face for DWG/DXF text. Accepts a catalogue entry (simfang.ttf, simhei.ttf,
 * ...) or a legacy scheme name (fangsong/simsun); anything unknown falls back to auto. */
function fontModeOf(req: IncomingMessage, url?: URL): FontMode {
  const header = req.headers['x-font-mode'];
  const raw = String(Array.isArray(header) ? header[0] : (header || ''));
  const fromQuery = url ? String(url.searchParams.get('font') || '') : '';
  const value = (fromQuery || raw).trim();
  if (!value) return 'auto';
  const resolved = resolveFontChoice(value);
  return resolved || 'auto';
}

/* File name a converted PDF is offered under (UTF-8 safe). */
function pdfDisposition(name: string, inline: boolean): string {
  const base = String(name || 'drawing.dwg').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const ascii = (base.replace(/[^\x20-\x7e]/g, '_') || 'drawing') + '.pdf';
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base + '.pdf')}`;
}

/* Common shape of every CAD converter result (only DWG lifts OLE pictures out today). */
type ConvertResult = { doc: any; stats: any; pictures?: Map<string, { data: Buffer; mime: string }> };

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        reject(new Error(`文件超过 ${Math.round(limit / 1024 / 1024)} MB 限制`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* One stdout line per event, like the other host events: the launcher turns stdout into the
 * log, so a diagnostics line needs no extra channel. */
function logEvent(event: string, detail = ''): void {
  console.log(JSON.stringify(detail ? { event, detail } : { event }));
}

/* ---------- 运行日志 ----------
 * 人读的单行日志：[时间] [标签] 内容，排查问题直接看终端 / dev.mjs 的输出。
 * 访问日志默认开（HICAD_ACCESS_LOG=0 关）；/api/ping 心跳不记——页面几秒一次，只会刷屏。 */
const ACCESS_LOG = process.env.HICAD_ACCESS_LOG !== '0';
function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}
function logInfo(tag: string, message: string): void {
  console.log(`[${stamp()}] [${tag}] ${message}`);
}
function logError(tag: string, message: string, err?: unknown): void {
  const detail = err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err ?? '');
  console.error(`[${stamp()}] [${tag}] ${message}${detail ? `\n${detail}` : ''}`);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

export interface HiCadServer {
  server: Server;
  appDir: string;
  publicDir: string;
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
  closeRequested: () => number;
  /* Clears a close beacon the launcher decided to ignore (the window is in the tray). */
  clearCloseRequest: () => void;
  lastSeen: () => number;
  /** the page asked to quit (toolbar 退出): stop immediately, no grace period */
  quitRequested: () => boolean;
  /** take the pending caption-button request (minimize / maximize / close), if any */
  takeWindowCommand: () => string | null;
  /** open app windows (pages) that pinged within the last two minutes */
  liveClients: () => number;
  /** hand a file on this machine to the page (used by double-click / 打开方式) */
  openFile: (filePath: string) => { url: string; name: string; pdf?: string };
}

/* The launcher used to learn about a caption-button press only from its 2 s poll, so a
 * minimise or a quit took up to two seconds to reach the OS; these hooks let it act on the
 * request as it arrives. The poll stays as a safety net (a request that raced a restart). */
export interface HiCadServerHooks {
  onQuit?: () => void;
  onWindowCommand?: (action: string) => void;
  onClose?: () => void;
  /** the taskbar's live strip as "covers,left,top,right,bottom" ('' when the OS did not say).
   *  Asked by the page every few seconds, so the launcher routes it to the window agent instead
   *  of spawning a helper per request. */
  taskbarStrip?: () => Promise<string>;
  /** the app window's client area as PNG bytes, for a 截图反馈 shot; null when there is no window
   *  the host can read (a plain browser tab, a non-Windows launcher) */
  captureScreen?: () => Promise<Buffer | null>;
}

export function createHiCadServer({ dir = 'dist', publicDir = 'public', port = 0, host = '127.0.0.1', hooks = {} }: { dir?: string; publicDir?: string; port?: number; host?: string; hooks?: HiCadServerHooks } = {}): Promise<HiCadServer> {
  /* `appDir` is the build output (compiled browser code); `pubDir` holds the hand-written
   * static files. A request is looked up in both, build output first, so the page can be
   * served from public/ while its scripts come from dist/. */
  const appDir = resolve(ROOT, dir);
  const pubDir = resolve(ROOT, publicDir);
  const roots = [appDir, pubDir];
  if (!existsSync(join(pubDir, 'index.html'))) {
    throw new Error(`public directory not found: ${pubDir}`);
  }
  let closeRequested = 0;
  let lastSeen = Date.now();
  /* set by /api/quit (the page's 退出 button): stop the host now, do not wait the grace */
  let quitRequested = false;
  /* pending caption-button request (minimize / maximize / close), read by the launcher */
  let windowCommand: string | null = null;
  /* One entry per open app window (the page generates the id, so a reload keeps it). The
   * host may only be stopped when the last window is really gone: closing one of two HiCAD
   * windows must not kill the server the other window is still using. */
  const clients = new Map<string, number>();
  /* The last converted documents, by token. A big OrCAD design converts to tens of megabytes
   * of JSON (97 MB for an 18-sheet DSN with the on-screen grid), which cannot go through the
   * page in one response: the conversion keeps the document here and the page asks for it as a
   * gzip download (so the browser unpacks it off the main thread) - or page by page. */
  const documentCache = new Map<string, { doc: any; at: number }>();
  let documentSeq = 0;
  const putDocument = (doc: any): string => {
    const token = `doc${++documentSeq}-${randomUUID().slice(0, 6)}`;
    documentCache.set(token, { doc, at: Date.now() });
    const now = Date.now();
    for (const [key, entry] of documentCache) {
      if (now - entry.at > 10 * 60 * 1000) documentCache.delete(key);
    }
    while (documentCache.size > 6) documentCache.delete(documentCache.keys().next().value as string);
    return token;
  };
  const liveClients = (): number => {
    const now = Date.now();
    for (const [id, at] of clients) if (now - at > 120000) clients.delete(id);
    return clients.size;
  };
  /* Files handed over by the launcher (double-click in Explorer / 打开方式): a token is
   * created for a path on this machine and the page collects it through /api/open/pending,
   * so a second double-click reuses the window that is already open. */
  const openQueue: Array<{ url: string; name: string; pdf?: string }> = [];
  const localFiles = new Map<string, { path: string; name: string }>();
  /* Pictures extracted from embedded OLE objects, served by token: the document JSON only
   * carries a URL so a 4.5 MB bitmap does not inflate the response. */
  const olePictures = new Map<string, { data: Buffer; mime: string }>();
  /* 截图反馈: reports the user sends about a drawing that looks wrong (see feedback.ts). The
   * pictures are the crop + arrow marks painted here, so the page only has to send the shot and
   * where each phrase points. */
  const feedback = createFeedbackStore();
  const publishPictures = (doc: any, pictures: Map<string, { data: Buffer; mime: string }>): Map<string, { data: Buffer; mime: string }> => {
    const token = randomUUID().slice(0, 8);
    const byUrl = new Map<string, { data: Buffer; mime: string }>();
    const rewrite = (list: any[]): void => {
      for (const e of list || []) {
        const key = typeof e?.ole === 'string' ? e.ole : '';
        if (!key) continue;
        const pic = pictures.get(key);
        if (!pic) { e.ole = undefined; e.placeholder = true; continue; }
        const url = `/api/ole/picture?t=${token}&k=${encodeURIComponent(key)}`;
        olePictures.set(`${token}:${key}`, pic);
        byUrl.set(url, pic);
        e.ole = url;
      }
    };
    rewrite(doc.entities || []);
    for (const p of doc.pages || []) rewrite(p.entities || []);
    if (olePictures.size > 60) {
      for (const k of [...olePictures.keys()].slice(0, olePictures.size - 60)) olePictures.delete(k);
    }
    return byUrl;
  };
  const tokenize = (filePath: string): { url: string; name: string } => {
    const name = filePath.split(/[\\/]/).pop() || 'file';
    const token = randomUUID();
    localFiles.set(token, { path: filePath, name });
    if (localFiles.size > 40) localFiles.delete(localFiles.keys().next().value as string);
    return { url: `/api/local/${token}/${encodeURIComponent(name)}`, name };
  };
  /* OrCAD schematics are handed over as an index; when the same folder already holds the
   * PDF exported from OrCAD (File > Export > PDF), open that instead - it is the drawing. */
  const siblingPdf = (filePath: string): string => {
    if (!/\.(dsn|dsa)$/i.test(filePath)) return '';
    const dir = filePath.replace(/[\\/][^\\/]*$/, '');
    const base = (filePath.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '');
    for (const candidate of [`${base}.pdf`, `${base}.PDF`, `${base}.Pdf`]) {
      const full = join(dir, candidate);
      if (existsSync(full)) return full;
    }
    return '';
  };
  /* `queue` is for the "hand it to the window that is already open" path: a window that is
   * started with ?file=<url> already opens the file, so queueing it as well made the page
   * convert the same drawing twice. */
  const registerLocalFile = (filePath: string, queue = true): { url: string; name: string; pdf?: string } => {
    const item = tokenize(filePath);
    const pdfPath = siblingPdf(filePath);
    const item$ = pdfPath ? { ...item, pdf: tokenize(pdfPath).url } : item;
    if (queue) {
      openQueue.push(item$);
      if (openQueue.length > 20) openQueue.shift();
    }
    return item$;
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/api/health') {
          sendJson(res, 200, {
            app: 'HiCAD',
            version: VERSION,
            build: webBuild(),
            root: ROOT,
            dir: appDir,
            node: process.version,
            pid: process.pid
          });
          return;
        }
        if (url.pathname === '/api/font' && req.method === 'GET') {
          const name = url.searchParams.get('name') || '';
          if (!/^[A-Za-z0-9_. -]+\.(ttf|otf|ttc)$/i.test(name)) { res.writeHead(400); res.end('Bad font name'); return; }
          const dirs = [join(ROOT, 'fonts'), 'C:\\Windows\\Fonts', 'E:\\AIDemo\\CADSee\\fonts'];
          let filePath = '';
          for (const dir of dirs) {
            const candidate = join(dir, name);
            if (existsSync(candidate)) { filePath = candidate; break; }
          }
          if (!filePath) { res.writeHead(404); res.end('Font not found'); return; }
          const font = await readFile(filePath);
          res.writeHead(200, { 'Content-Type': 'font/ttf', 'Content-Length': font.length, 'Cache-Control': 'max-age=3600' });
          res.end(font);
          return;
        }
        if (url.pathname === '/api/probe-report' && req.method === 'POST') {
          /* a headless check of the page (?probe-report=1) writes its state into the host log */
          try {
            const body = (await readBody(req, 1024 * 1024)).toString('utf8');
            logEvent('probe-report', body.slice(0, 4000));
          } catch { /* ignore */ }
          res.writeHead(204); res.end();
          return;
        }
        if (url.pathname === '/api/doc' && req.method === 'GET') {
          /* a document kept by a conversion, streamed as gzip: the page hands the compressed
           * bytes to DecompressionStream so a 40 MB JSON tree never has to be one JS string */
          const token = url.searchParams.get('t') || '';
          const entry = documentCache.get(token);
          if (!entry) { sendJson(res, 404, { error: '文档已过期，请重新打开' }); return; }
          const body = Buffer.from(JSON.stringify(entry.doc), 'utf8');
          const gz = gzipSync(body, { level: 4 });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': gz.length,
            'Cache-Control': 'no-store'
          });
          res.end(gz);
          return;
        }
        if (url.pathname === '/api/doc/meta' && req.method === 'GET') {
          /* the page-list data without any geometry: names, sizes and the document header, so a
           * big design shows its sheets while the pages behind them are still being fetched */
          const token = url.searchParams.get('t') || '';
          const entry = documentCache.get(token);
          if (!entry) { sendJson(res, 404, { error: '文档已过期，请重新打开' }); return; }
          const doc = entry.doc;
          sendJson(res, 200, {
            name: doc.name,
            layers: doc.layers,
            currentLayer: doc.currentLayer,
            lineScale: doc.lineScale,
            format: doc.format,
            version: doc.version,
            pages: (doc.pages || []).map((p: { name?: string; entities?: unknown[] }) => ({
              name: p.name || '', count: (p.entities || []).length
            }))
          });
          return;
        }
        if (url.pathname === '/api/doc/page' && req.method === 'GET') {
          const token = url.searchParams.get('t') || '';
          const index = Number(url.searchParams.get('i') || '-1');
          const entry = documentCache.get(token);
          if (!entry) { sendJson(res, 404, { error: '文档已过期，请重新打开' }); return; }
          const pages = entry.doc.pages || [];
          if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
            sendJson(res, 400, { error: '页号超出范围' });
            return;
          }
          sendJson(res, 200, { index, pages: pages.length, entities: pages[index].entities || [] });
          return;
        }
        const cadMatch = /^\/api\/convert\/(dwg|dxf|gerber|dsn)$/.exec(url.pathname);
        if (cadMatch && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 120 * 1024 * 1024);
            const kind = cadMatch[1];
            logInfo('convert', `${kind} 收到 ${Math.round(body.length / 1024)} KB，开始转换`);
            const converted = (kind === 'dwg'
              ? await convertDwg(new Uint8Array(body), 'drawing.dwg', { fontMode: fontModeOf(req) })
              : kind === 'dxf'
                ? await convertDxf(new Uint8Array(body), 'drawing.dxf')
                : kind === 'dsn'
                  ? convertOrcadBest(new Uint8Array(body), (() => {
                      const raw = req.headers['x-file-name'];
                      const header = Array.isArray(raw) ? raw[0] : raw;
                      return header ? decodeURIComponent(header) : 'drawing.dsn';
                    })())
                  : convertGerber(Buffer.from(body).toString('latin1'), 'drawing.art')) as ConvertResult;
            const { doc, stats } = converted;
            const entityCount = Array.isArray(doc?.entities)
              ? doc.entities.length
              : (doc?.pages || []).reduce((sum: number, p: { entities?: unknown[] }) => sum + (p.entities?.length || 0), 0);
            logInfo('convert', `${kind} 完成：${entityCount} 图元，${Date.now() - t0} ms`);
            if (converted.pictures?.size) publishPictures(doc, converted.pictures);
            /* a page-by-page viewer on offer: the page reads the names from /api/doc/meta and
             * draws each sheet from /api/doc/page, so this response only carries the small
             * index instead of every entity of every sheet */
            const pages = Array.isArray((doc as { pages?: unknown[] }).pages) ? (doc as { pages: unknown[] }).pages : [];
            if (url.searchParams.get('paged') === '1' && pages.length) {
              const token = putDocument(doc);
              sendJson(res, 200, { token, stats, pages: pages.length });
              return;
            }
            sendJson(res, 200, { doc, stats });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logError('convert', `${cadMatch[1]} 转换失败（${Date.now() - t0} ms）`, err);
            sendJson(res, message.includes('超过') ? 413 : 422, { error: message });
          }
          return;
        }
        if (url.pathname === '/api/convert/tgz' && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 200 * 1024 * 1024);
            const rawName = req.headers['x-file-name'];
            const name = decodeURIComponent(Array.isArray(rawName) ? rawName[0] : (rawName || 'board.tgz'));
            const { doc, stats } = convertOdbTgz(new Uint8Array(body), name);
            logInfo('convert', `tgz ← ${name}：${(doc?.entities || []).length} 图元，${Date.now() - t0} ms`);
            sendJson(res, 200, { doc, stats });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logError('convert', `tgz 转换失败（${Date.now() - t0} ms）`, err);
            sendJson(res, message.includes('超过') ? 413 : 422, { error: message });
          }
          return;
        }
        /* ---------------- standard CAD -> PDF conversion ----------------
         * POST /api/convert/pdf
         *   body                 raw drawing bytes (DWG, DXF, PDF, Office, CDR)
         *   ?filename=<name>     file name; also accepted as the x-file-name header
         *   ?font=<face>         outline font for DWG text (see GET /api/fonts) or auto
         *   ?inline=1            show in the browser instead of downloading
         * 200 -> application/pdf; 4xx/5xx -> {"error": "..."} JSON. */
        if (url.pathname === '/api/convert/pdf' && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 200 * 1024 * 1024);
            const headerName = req.headers['x-file-name'];
            const fromQuery = url.searchParams.get('filename') || url.searchParams.get('name') || '';
            const rawName = fromQuery || (Array.isArray(headerName) ? headerName[0] : (headerName || 'drawing.dwg'));
            const name = decodeURIComponent(rawName);
            logInfo('convert', `pdf ← ${name}（${Math.round(body.length / 1024)} KB），开始转换`);
            const ext = (name.split('.').pop() || '').toLowerCase();
            let pdf: Uint8Array;
            if (ext === 'pdf') {
              pdf = new Uint8Array(body);
            } else if (ext === 'dwg' || ext === 'dxf' || ext === 'art' || ext === 'gbr' || ext === 'ger' || ext === 'dsn' || ext === 'dsa') {
              const converted = (ext === 'dwg'
                ? await convertDwg(new Uint8Array(body), name, { fontMode: fontModeOf(req, url) })
                : ext === 'dxf'
                  ? await convertDxf(new Uint8Array(body), name)
                  : ext === 'dsn' || ext === 'dsa'
                    ? convertOrcadBest(new Uint8Array(body), name)
                    : convertGerber(Buffer.from(body).toString('latin1'), name)) as ConvertResult;
              const { doc } = converted;
              const byUrl = converted.pictures?.size ? publishPictures(doc, converted.pictures) : undefined;
              pdf = await convertDocToPdf(doc, byUrl);
            } else if (officeKind(name)) {
              pdf = await convertOfficeToPdf(new Uint8Array(body), name);
            } else if (ext === 'cdr') {
              pdf = await convertCdr(new Uint8Array(body));
            } else {
              throw new Error('PDF 转换暂支持 DWG/DXF/PDF/Office/CDR');
            }
            const inline = url.searchParams.get('inline') === '1';
            logInfo('convert', `pdf ← ${name} 完成：${Math.round(pdf.length / 1024)} KB，${Date.now() - t0} ms`);
            res.writeHead(200, {
              'Content-Type': 'application/pdf',
              'Content-Length': pdf.length,
              'Content-Disposition': pdfDisposition(name, inline),
              'Cache-Control': 'no-store'
            });
            res.end(pdf);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logError('convert', `pdf 转换失败（${Date.now() - t0} ms）`, err);
            sendJson(res, message.includes('超过') ? 413 : 422, { error: message });
          }
          return;
        }
        /* Available faces for the viewer's font dropdown: HiCAD's own drafting stroke
         * fonts first (工程字 ...), then outline fonts. */
        if (url.pathname === '/api/fonts' && req.method === 'GET') {
          const stroke = listStrokeFonts().map((f) => ({
            file: f.file,
            label: f.label,
            kind: f.kind,
            big: f.big,
            hint: f.big ? `${f.file} + ${f.big}` : f.file
          }));
          const outline = listFontChoices().map((f) => ({
            ...f,
            url: `/api/font?name=${encodeURIComponent(f.file)}`
          }));
          sendJson(res, 200, { default: 'auto', stroke, outline, fonts: outline });
          return;
        }
        if (url.pathname === '/api/convert/office' && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 120 * 1024 * 1024);
            const rawName = req.headers['x-file-name'];
            const name = decodeURIComponent(Array.isArray(rawName) ? rawName[0] : (rawName || 'document.docx'));
            if (!officeKind(name)) throw new Error('不支持的 Office 后缀（支持 doc/docx/xls/xlsx/ppt/pptx）');
            logInfo('convert', `office ← ${name}（${Math.round(body.length / 1024)} KB），开始转换`);
            const pdf = await convertOfficeToPdf(new Uint8Array(body), name);
            logInfo('convert', `office ← ${name} 完成：${Math.round(pdf.length / 1024)} KB，${Date.now() - t0} ms`);
            res.writeHead(200, {
              'Content-Type': 'application/pdf',
              'Content-Length': pdf.length,
              'Cache-Control': 'no-store'
            });
            res.end(pdf);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logError('convert', `office 转换失败（${Date.now() - t0} ms）`, err);
            sendJson(res, message.includes('超过') ? 413 : 422, { error: message });
          }
          return;
        }
        /* GET /api/ole/picture?t=<token>&k=<handle> : a picture lifted out of an OLE object */
        if (url.pathname === '/api/ole/picture' && req.method === 'GET') {
          const key = `${url.searchParams.get('t') || ''}:${url.searchParams.get('k') || ''}`;
          const pic = olePictures.get(key);
          if (!pic) { res.writeHead(404); res.end('no picture'); return; }
          res.writeHead(200, {
            'Content-Type': pic.mime,
            'Content-Length': pic.data.length,
            'Cache-Control': 'max-age=300'
          });
          res.end(pic.data);
          return;
        }
        /* Keeps the page alive and tells it which build the files on disk are: the page
         * reloads itself when that is newer than the script it is running. */
        if (url.pathname === '/api/ping') {
          lastSeen = Date.now();
          closeRequested = 0;
          const sid = String(url.searchParams.get('sid') || '');
          if (sid) clients.set(sid, lastSeen);
          sendJson(res, 200, { build: webBuild() });
          return;
        }
        /* launcher -> running window: open this file */
        if (url.pathname === '/api/open' && req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as { path?: string; url?: string };
            lastSeen = Date.now();
            if (body.path) {
              if (!existsSync(body.path)) throw new Error(`找不到文件：${body.path}`);
              const item = registerLocalFile(body.path);
              sendJson(res, 200, item);
              return;
            }
            if (body.url) {
              const name = decodeURIComponent(String(body.url).split('/').pop() || 'file');
              openQueue.push({ url: String(body.url), name });
              sendJson(res, 200, { url: String(body.url), name });
              return;
            }
            throw new Error('缺少 path');
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            sendJson(res, 422, { error: message });
          }
          return;
        }
        /* page polls this: what should I open next? */
        if (url.pathname === '/api/open/pending' && req.method === 'GET') {
          lastSeen = Date.now();
          const next = openQueue.shift() || null;
          sendJson(res, 200, next ? next : {});
          return;
        }
        /* the bytes behind a launcher token */
        if (url.pathname.startsWith('/api/local/') && req.method === 'GET') {
          const token = url.pathname.split('/')[3] || '';
          const entry = localFiles.get(token);
          if (!entry) { res.writeHead(404); res.end('expired'); return; }
          try {
            const info = await stat(entry.path);
            /* A directory must be refused here: createReadStream on one emits EISDIR, and an unhandled stream
             * error used to take the whole server down (POST /api/open accepts any existing path). */
            if (!info.isFile()) { res.writeHead(400); res.end('not a file'); return; }
            const ext = extname(entry.name).toLowerCase();
            const type = MIME[ext] || 'application/octet-stream';
            res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-store' });
            const stream = createReadStream(entry.path);
            stream.on('error', () => { res.destroy(); });
            stream.pipe(res);
          } catch (err) {
            res.writeHead(404); res.end(String(err));
          }
          return;
        }
        if (url.pathname === '/api/window') {
          /* Caption buttons of the frameless window: the page cannot minimise a kiosk window
           * from script, so it asks here and the launcher calls the Win32 API. */
          const action = String(url.searchParams.get('action') || '');
          /* only minimise reaches the OS; maximise is the page's own full-window view */
          if (action === 'minimize' || action === 'close') {
            windowCommand = action;
            res.writeHead(204); res.end();
            hooks.onWindowCommand?.(action);
            return;
          }
          /* live work-area measurement for the page's taskbar reservation: a kiosk window
           * cannot be resized to the work area, and the taskbar moves, auto-hides or restarts
           * while the app runs, so the strip has to be measured again, not remembered */
          if (action === 'taskbar') {
            const strip = hooks.taskbarStrip ? await hooks.taskbarStrip() : '';
            logEvent('taskbar-strip', strip || 'no answer');
            sendJson(res, strip ? 200 : 204, strip ? { strip } : null);
            return;
          }
          sendJson(res, 400, { error: 'action must be minimize / close / taskbar' });
          return;
        }
        if (url.pathname === '/api/quit') {
          /* The toolbar's 退出 button. Unlike the close beacon (which a reload cancels, so it
           * waits out the grace period) this is an explicit quit: the host stops at once and
           * the launcher closes the frameless window. */
          quitRequested = true;
          /* logged: the launcher closes the window on this, so the log must say who asked */
          console.log(JSON.stringify({ event: 'quit-requested', ua: String(req.headers['user-agent'] || '').slice(0, 60), sid: String(url.searchParams.get('sid') || '') }));
          res.writeHead(204); res.end();
          hooks.onQuit?.();
          return;
        }
        if (url.pathname === '/api/close') {
          const sid = String(url.searchParams.get('sid') || '');
          if (sid) clients.delete(sid);
          /* Another window still showing a page keeps the host alive; only the last one
           * really closes it. A reloading page pings again before the launcher's grace
           * period and clears the request. */
          if (!liveClients()) closeRequested = Date.now();
          res.writeHead(204); res.end();
          hooks.onClose?.();
          return;
        }
        if (url.pathname === '/api/convert/cdr' && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 100 * 1024 * 1024);
            logInfo('convert', `cdr（${Math.round(body.length / 1024)} KB），开始转换`);
            const pdf = await convertCdr(new Uint8Array(body));
            logInfo('convert', `cdr 完成：${Math.round(pdf.length / 1024)} KB，${Date.now() - t0} ms`);
            res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Cache-Control': 'no-store' });
            res.end(pdf);
          } catch (err) {
            logError('convert', `cdr 转换失败（${Date.now() - t0} ms）`, err);
            sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        if (url.pathname === '/api/archive/open' && req.method === 'POST') {
          const t0 = Date.now();
          try {
            const body = await readBody(req, 200 * 1024 * 1024);
            const rawName = req.headers['x-file-name'];
            const name = decodeURIComponent(Array.isArray(rawName) ? rawName[0] : (rawName || 'archive.zip'));
            const result = await openArchive(new Uint8Array(body), name);
            logInfo('archive', `${name} 打开：${result.entries?.length || 0} 项，${Date.now() - t0} ms`);
            sendJson(res, 200, result);
          } catch (err) {
            logError('archive', '压缩包打开失败', err);
            sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (url.pathname === '/api/archive/extract' && req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as { id?: string; path?: string };
            if (!body.id || !body.path) throw new Error('缺少 id/path');
            const data = await extractArchiveEntry(body.id, body.path);
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
            res.end(data);
          } catch (err) {
            sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (url.pathname === '/api/archive/close' && req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as { id?: string };
            if (body.id) await dropArchive(body.id);
          } catch { /* ignore */ }
          res.writeHead(204); res.end();
          return;
        }

        /* ---------------- 截图反馈 ----------------
         * A report is the user's screen capture plus where each phrase points, so the host can
         * crop the shot to the marked area and paint the marks itself (markup.ts). The picture
         * that ends up in the list therefore shows exactly what the user saw, whichever theme,
         * zoom or view rotation was on screen when it was taken.
         *   POST /api/feedback          the report (JSON; images as data:image/png base64)
         *   GET  /api/feedback/list     the reports, newest first
         *   GET  /api/feedback/item?id= one report with its progress
         *   GET  /api/feedback/png?id=&f=  one shot of a report
         *   POST /api/feedback/status   { id, status, note } - the progress */
        if (url.pathname === '/api/feedback') {
          if (req.method === 'GET') {
            sendJson(res, 200, {
              items: feedback.list(),
              statusText: STATUS_TEXT,
              host: feedback.config().host,
              dir: feedback.dir
            });
            return;
          }
          if (req.method !== 'POST') { sendJson(res, 405, { error: 'GET 或 POST' }); return; }
          try {
            const body = JSON.parse((await readBody(req, 64 * 1024 * 1024)).toString('utf8'));
            const item = await feedback.create(body || {});
            console.log(JSON.stringify({ event: 'feedback-created', id: item.id, spots: item.spots.length }));
            sendJson(res, 200, { ok: true, item });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            sendJson(res, message.includes('超过') ? 413 : 422, { error: message });
          }
          return;
        }
        if (url.pathname === '/api/feedback/list' && req.method === 'GET') {
          sendJson(res, 200, {
            items: feedback.list(),
            statusText: STATUS_TEXT,
            host: feedback.config().host
          });
          return;
        }
        if (url.pathname === '/api/feedback/item' && req.method === 'GET') {
          const id = String(url.searchParams.get('id') || '');
          const local = feedback.get(id);
          /* a configured support host is where the progress is kept, so ask it first: what it
           * knows is what the user must see, even when this machine's copy is older */
          const item = (await feedback.remoteItem(id)) || local;
          if (!item) { sendJson(res, 404, { error: '没有这份反馈' }); return; }
          sendJson(res, 200, { ...item, statusText: STATUS_TEXT });
          return;
        }
        /* POST /api/capture/screen : the app window's client area as PNG, for a 截图反馈 shot.
         * The page hides its own dialog first and comes back for the picture, so what is on
         * screen when the copy happens is the drawing with its toolbar. */
        if (url.pathname === '/api/capture/screen' && req.method === 'POST') {
          const png = hooks.captureScreen ? await hooks.captureScreen() : null;
          if (!png) {
            sendJson(res, 503, { error: '宿主截图不可用：请用 scripts\\HiCAD.vbs 或 npm start 打开的窗口截图' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': png.length,
            'Cache-Control': 'no-store'
          });
          res.end(png);
          return;
        }
        /* GET /api/feedback/png?id=&f= : one shot of a report */
        if (url.pathname === '/api/feedback/png' && req.method === 'GET') {
          const png = feedback.picture(String(url.searchParams.get('id') || ''), String(url.searchParams.get('f') || ''));
          if (!png) { res.writeHead(404); res.end('no picture'); return; }
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': png.length,
            'Cache-Control': 'max-age=300'
          });
          res.end(png);
          return;
        }
        if (url.pathname === '/api/feedback/status' && req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as { id?: string; status?: FeedbackStatus; note?: string };
            const item = feedback.setStatus(String(body.id || ''), body.status as FeedbackStatus, String(body.note || ''));
            if (!item) { sendJson(res, 404, { error: '没有这份反馈' }); return; }
            console.log(JSON.stringify({ event: 'feedback-status', id: item.id, status: item.status }));
            sendJson(res, 200, { ok: true, item });
          } catch (err) {
            sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        let pathname = decodeURIComponent(url.pathname);
        /* UI 挂在根路径（http://127.0.0.1:8081/#/）：磁盘上构建产物仍在 dist/ui/（与
         * dist/server 同层，清空产物时不会误删服务端代码），这里做一层 URL 映射。
         * /assets/* 先试构建产物的 /ui/assets/*，再回落到 public/assets/*（icon 等共享
         * 资源就在那里）；/ui/... 旧地址继续可用（文件查找天然命中）。 */
        const candidates: string[] =
          pathname === '/' || pathname === '/index.html' ? ['/ui/index.html']
          : pathname.startsWith('/assets/') ? ['/ui' + pathname, pathname]
          : pathname.endsWith('/') ? [pathname + 'index.html']
          : [pathname];
        let target = '';
        let info = null;
        for (const root of roots) {
          for (const p of candidates) {
            const candidate = normalize(join(root, p));
            if (candidate !== root && !candidate.startsWith(root + sep)) continue;
            try {
              const st = await stat(candidate);
              if (st.isFile()) { target = candidate; info = st; break; }
            } catch { /* try the next candidate */ }
          }
          if (info) break;
        }
        if (!info) {
          if (ACCESS_LOG && !pathname.startsWith('/api/ping')) logInfo('http', `404 ${req.method} ${pathname}`);
          res.writeHead(404); res.end('Not Found'); return;
        }
        const ext = extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Content-Length': info.size,
          'Cache-Control': 'no-store'
        });
        /* an unhandled stream error would take the server down mid-response */
        const body = createReadStream(target);
        body.on('error', () => { res.destroy(); });
        body.pipe(res);
      } catch (err) {
        logError('http', `500 ${req.method} ${req.url}`, err);
        try {
          res.writeHead(500); res.end(`Internal Server Error: ${err instanceof Error ? err.message : String(err)}`);
        } catch { /* headers already sent */ }
      }
    })();
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      const shownHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
      logInfo('host', `服务已启动 ${shownHost}:${actualPort}（dist=${appDir}，public=${pubDir}，pid=${process.pid}）`);
      resolvePromise({
        server,
        appDir,
        publicDir: pubDir,
        port: actualPort,
        host,
        url: `http://${shownHost}:${actualPort}/`,
        /* Page sockets are keep-alive: server.close() alone waits for every one of them to
         * go away, which is why a closed window used to keep the host (and the tray icon)
         * alive for seconds. Drop the connections, then wait for the listener. */
        close: () => new Promise((r) => {
          try { server.closeAllConnections(); } catch { /* older node */ }
          server.close(() => r());
        }),
        closeRequested: () => closeRequested,
        clearCloseRequest: () => { closeRequested = 0; },
        lastSeen: () => lastSeen,
        quitRequested: () => quitRequested,
        takeWindowCommand: () => { const c = windowCommand; windowCommand = null; return c; },
        liveClients,
        openFile: (filePath: string) => registerLocalFile(filePath, false)
      });
    });
  });
}

interface Args { dir: string; publicDir: string; port: number; host: string; open: boolean }

function parseArgs(argv: string[]): Args {
  const out: Args = { dir: 'dist', publicDir: 'public', port: 0, host: '127.0.0.1', open: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') out.dir = argv[++i] ?? out.dir;
    else if (a === '--public') out.publicDir = argv[++i] ?? out.publicDir;
    else if (a === '--port') out.port = Number(argv[++i]) || 0;
    else if (a === '--host') out.host = argv[++i] ?? out.host;
    else if (a === '--open') out.open = true;
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const host = await createHiCadServer({ dir: args.dir, publicDir: args.publicDir, port: args.port, host: args.host });
  logInfo('host', `接口 ${host.url} · 健康检查 ${host.url}api/health`);
  if (args.open) {
    const { spawn } = await import('node:child_process');
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ].filter((p) => existsSync(p));
    /* 不带 --app 参数：作为普通标签页在浏览器中打开，而不是独立的"应用模式"窗口。 */
    if (candidates[0]) spawn(candidates[0], [host.url], { detached: true, stdio: 'ignore' }).unref();
  }
  const shutdown = (): void => {
    logInfo('host', '收到退出信号，停止服务');
    void host.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', (err) => { logError('host', '未捕获异常', err); });
  process.on('unhandledRejection', (reason) => { logError('host', '未处理的 Promise 拒绝', reason); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
