#!/usr/bin/env node
/* HiCAD CAD -> PDF command line.
 *
 *   node dist/server/pdf-cli.js <input.dwg|input.dxf> [output.pdf] [--font <face>]
 *
 * --font accepts a catalogue entry (simfang.ttf, simhei.ttf, ...) or auto (default:
 * follow the drawing's own text styles). Writes to <input>.pdf when no output is given.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { convertDwg } from './dwg.js';
import { convertDxf } from './dxf.js';
import { convertGerber } from './gerber.js';
import { convertOrcad } from './orcad.js';
import { convertDocToPdf } from './pdf.js';
import { listFontChoices, resolveFontChoice } from './fonts.js';

function usage(): never {
  console.error('用法: node dist/server/pdf-cli.js <输入.dwg|.dxf|.art|.gbr|.ger|.dsn> [输出.pdf] [--font 字体]');
  console.error('可用字体: auto, ' + listFontChoices().map((f) => `${f.file}(${f.label})`).join(', '));
  process.exit(2);
}

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('-h') || argv.includes('--help')) usage();

let fontArg = 'auto';
const rest: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--font' || a === '-f') { fontArg = argv[++i] || 'auto'; continue; }
  if (a.startsWith('--font=')) { fontArg = a.slice(7); continue; }
  rest.push(a);
}
const input = rest[0];
if (!input) usage();
if (!existsSync(input)) {
  console.error(`找不到文件: ${input}`);
  process.exit(2);
}
const fontMode = resolveFontChoice(fontArg);
if (!fontMode) {
  console.error(`未知字体: ${fontArg}`);
  usage();
}
const output = resolve(rest[1] || join(dirname(input), basename(input).replace(/\.[^.]+$/, '') + '.pdf'));

const started = Date.now();
const bytes = new Uint8Array(readFileSync(input));
const ext = (input.split('.').pop() || '').toLowerCase();
try {
  const { doc, stats } = ext === 'dxf'
    ? await convertDxf(bytes, basename(input))
    : ext === 'art' || ext === 'gbr' || ext === 'ger'
      ? convertGerber(Buffer.from(bytes).toString('latin1'), basename(input))
      : ext === 'dsn' || ext === 'dsa'
        ? convertOrcad(bytes, basename(input))
        : await convertDwg(bytes, basename(input), { fontMode });
  const pdf = await convertDocToPdf(doc);
  writeFileSync(output, pdf);
  const pages = doc.pages && doc.pages.length ? doc.pages.length : 1;
  console.log(`OK ${output}  ${pages} 页, ${pdf.length} 字节, ${stats.outputEntities} 图元, ${Date.now() - started} ms`);
} catch (err) {
  console.error('转换失败: ' + (err instanceof Error ? err.message : String(err)));
  process.exit(1);
}
