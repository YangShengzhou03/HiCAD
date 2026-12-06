/* Office (Word/Excel/PowerPoint) -> PDF using the locally installed Microsoft Office COM. */
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { ROOT } from './paths.js';

const SCRIPT = join(ROOT, 'tools', 'office2pdf.vbs');

export type OfficeKind = 'word' | 'excel' | 'ppt';
const EXT_KIND: Record<string, OfficeKind> = {
  '.doc': 'word', '.docx': 'word',
  '.xls': 'excel', '.xlsx': 'excel',
  '.ppt': 'ppt', '.pptx': 'ppt'
};

export function officeKind(name: string): OfficeKind | null {
  return EXT_KIND[extname(name).toLowerCase()] || null;
}

/* Serialize conversions: parallel Office COM instances can exhaust desktop heap / thread data. */
let queue: Promise<void> = Promise.resolve();

export function convertOfficeToPdf(bytes: Uint8Array, fileName: string): Promise<Buffer> {
  const task = queue.then(() => doConvert(bytes, fileName));
  queue = task.then(() => undefined, () => undefined);
  return task;
}

async function doConvert(bytes: Uint8Array, fileName: string): Promise<Buffer> {
  const kind = officeKind(fileName);
  if (!kind) throw new Error('不支持的 Office 后缀（支持 doc/docx/xls/xlsx/ppt/pptx）');
  const dir = await mkdtemp(join(tmpdir(), 'hicad-office-'));
  const ext = extname(fileName).toLowerCase();
  const input = join(dir, `input${ext}`);
  const output = join(dir, 'output.pdf');
  try {
    await writeFile(input, bytes);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await runPdfScript(input, output, kind);
        return await readFile(output);
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    throw lastError;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => { /* ignore */ });
  }
}

function runPdfScript(input: string, output: string, kind: OfficeKind): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile('wscript.exe', [
      '//B', '//Nologo', SCRIPT, input, output, kind
    ], { timeout: 180000, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(`Office 转换失败（wscript exit ${err.code ?? '?'}）：${String(stderr || err.message).trim().slice(0, 300)}`));
        return;
      }
      resolvePromise();
    });
  });
}
