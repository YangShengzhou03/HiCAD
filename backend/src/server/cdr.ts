/* CDR -> PDF via Inkscape (libcdr). Server-side only. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './paths.js';

/* The bundled Inkscape is resolved from the APP ROOT first, so the deploy package works wherever it is
 * unpacked. The absolute E:/HiCAD path is kept last for this development checkout, and HICAD_INKSCAPE wins over
 * everything. */
const CANDIDATES = [
  process.env.HICAD_INKSCAPE || '',
  join(ROOT, 'tools', 'inkscape-portable', 'inkscape', 'bin', 'inkscape.com'),
  join(ROOT, 'tools', 'inkscape-portable', 'inkscape.com'),
  process.env.PORTABLE_EXECUTABLE_DIR ? join(process.env.PORTABLE_EXECUTABLE_DIR, 'HiCAD-tools', 'inkscape', 'bin', 'inkscape.com') : '',
  'C:/Program Files/Inkscape/bin/inkscape.com',
  'C:/Program Files (x86)/Inkscape/bin/inkscape.com',
  /* Linux installs (apt/appimage) - absent entries are skipped by existsSync */
  '/usr/bin/inkscape',
  '/usr/local/bin/inkscape',
  '/snap/bin/inkscape'
];

function findInkscape(): string | null {
  for (const p of CANDIDATES) if (p && existsSync(p)) return p;
  return null;
}

let queue: Promise<unknown> = Promise.resolve();

export function convertCdr(bytes: Uint8Array): Promise<Buffer> {
  const job = queue.then(async () => {
    const exe = findInkscape();
    if (!exe) throw new Error('未找到 Inkscape（CDR 转换器），请安装 Inkscape 或配置 HICAD_INKSCAPE');
    const dir = await mkdtemp(join(tmpdir(), 'hicad-cdr-'));
    const input = join(dir, 'input.cdr');
    const output = join(dir, 'out.pdf');
    const profile = join(dir, 'profile');
    try {
      await writeFile(input, bytes);
      await new Promise<void>((resolve, reject) => {
        execFile(exe, [input, '--export-type=pdf', '--export-area-page', '--export-filename=' + output], {
          timeout: 120000,
          windowsHide: true,
          env: { ...process.env, INKSCAPE_PROFILE_DIR: profile }
        }, (err) => {
          if (err && !existsSync(output)) { reject(new Error('CDR 转换失败: ' + err.message)); return; }
          resolve();
        });
      });
      if (!existsSync(output)) throw new Error('CDR 转换未生成 PDF');
      return await readFile(output);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => { /* ignore */ });
    }
  });
  queue = job.catch(() => { /* keep queue alive */ });
  return job as Promise<Buffer>;
}
