/* Archive listing/extraction: zip/7z via 7za, rar via node-unrar-js. */
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { path7za } from '7zip-bin';
import { createExtractorFromData } from 'node-unrar-js';
import iconv from 'iconv-lite';

export interface ArchiveEntry { path: string; size: number }

const cache = new Map<string, { dir: string; file: string; kind: 'zip' | 'rar'; bytes: Uint8Array }>();

export async function openArchive(bytes: Uint8Array, fileName: string): Promise<{ id: string; entries: ArchiveEntry[] }> {
  const ext = extname(fileName).toLowerCase();
  const kind: 'zip' | 'rar' = ext === '.rar' ? 'rar' : 'zip';
  const dir = await mkdtemp(join(tmpdir(), 'hicad-arc-'));
  const file = join(dir, `input${ext || '.bin'}`);
  await writeFile(file, bytes);
  const entries = kind === 'rar' ? await listRar(bytes) : await list7za(file);
  const id = randomUUID();
  cache.set(id, { dir, file, kind, bytes });
  setTimeout(() => { void dropArchive(id); }, 20 * 60 * 1000).unref();
  return { id, entries };
}

export async function extractArchiveEntry(id: string, entryPath: string): Promise<Buffer> {
  const item = cache.get(id);
  if (!item) throw new Error('压缩包会话已过期，请重新打开');
  if (item.kind === 'rar') {
    const extractor = await createExtractorFromData({ data: toArrayBuffer(item.bytes) });
    const result = extractor.extract({ files: [entryPath] });
    for (const f of result.files) {
      if (f.extraction) return Buffer.from(f.extraction);
    }
    throw new Error('RAR 解压失败');
  }
  return await extract7za(item.file, entryPath);
}

export async function dropArchive(id: string): Promise<void> {
  const item = cache.get(id);
  if (!item) return;
  cache.delete(id);
  await rm(item.dir, { recursive: true, force: true }).catch(() => { /* ignore */ });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function run7za(args: string[], maxBuffer = 512 * 1024 * 1024): Promise<Buffer> {
  const exe = path7za;
  if (!existsSync(exe)) return Promise.reject(new Error('7za.exe 缺失，请重新 npm install'));
  return new Promise((resolve, reject) => {
    execFile(exe, args, { encoding: 'buffer', maxBuffer, windowsHide: true }, (err, stdout) => {
      if (err) { reject(new Error(`7-Zip 失败：${err.message}`)); return; }
      resolve(stdout as Buffer);
    });
  });
}

/* 7-Zip prints the entry names in the OEM console codepage (GBK on a Chinese Windows), so
 * reading its output as UTF-8 turned every Chinese file name into "◆◆◆" boxes. Ask it for
 * UTF-8 with -sccUTF-8, and if an older build still answers in GBK, decode that instead. */
function decodeListing(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    const gbk = iconv.decode(buf, 'gbk');
    return gbk.includes('\uFFFD') ? utf8 : gbk;
  } catch {
    return utf8;
  }
}

async function list7za(file: string): Promise<ArchiveEntry[]> {
  const out = await run7za(['l', '-slt', '-ba', '-sccUTF-8', file]);
  const text = decodeListing(out);
  const entries: ArchiveEntry[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const map: Record<string, string> = {};
    for (const line of block.split(/\r?\n/)) {
      const i = line.indexOf(' = ');
      if (i > 0) map[line.slice(0, i)] = line.slice(i + 3);
    }
    if (!map.Path) continue;
    if (map.Folder === '+') continue;
    if (map.Path === file || (!map.Folder && map.Type)) continue;
    entries.push({ path: map.Path, size: Number(map.Size) || 0 });
  }
  return entries;
}

async function listRar(bytes: Uint8Array): Promise<ArchiveEntry[]> {
  const extractor = await createExtractorFromData({ data: toArrayBuffer(bytes) });
  const entries: ArchiveEntry[] = [];
  for (const h of extractor.getFileList().fileHeaders) {
    if (h.flags.directory) continue;
    entries.push({ path: h.name, size: h.unpSize || 0 });
  }
  return entries;
}

function extract7za(file: string, entryPath: string): Promise<Buffer> {
  /* -spd: treat the name literally (entries often contain [] or () ), -sccUTF-8 keeps the
   * console charset at UTF-8 so the UTF-16 argument matches the stored name. */
  return run7za(['x', '-so', '-spd', '-sccUTF-8', file, entryPath]);
}
