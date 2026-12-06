/* OrCAD Capture schematic (.DSN/.DSA) -> a readable page index.
 *
 * A .DSN is an OLE compound document holding a symbol cache, a symbol library and one
 * stream per schematic page. The page streams keep their text objects as
 *   <4-byte object id><u16 length><ASCII text><NUL>
 * which is enough to recover the net labels, reference designators and part names of every
 * page. Their vector geometry uses OrCAD's packed record format (the subject of
 * OpenOrCadParser); drawing it is out of scope here, so each page is presented as a
 * searchable index sheet instead of a fake schematic. */
import { readCompoundFile, type CompoundFile } from './ole.js';
import type { ConvertedDoc, ConvertStats } from './dwg.js';

export interface OrcadPage { name: string; labels: string[] }
export interface OrcadDesign { pages: OrcadPage[]; parts: string[]; title: string }

const PART = /^[A-Za-z0-9_.+\-/ ]{2,40}\.Normal$/;

/** Text stored with the `<4-byte id><u16 length><ASCII text><NUL>` record layout.
 * The id varies between record kinds, so the shape of the record is what we key on; a
 * candidate must be printable, sensibly long and mostly alphanumeric. */
function recordStrings(data: Buffer): string[] {
  const out: string[] = [];
  for (let i = 0; i + 6 <= data.length; i++) {
    const len = data.readUInt16LE(i + 4);
    if (len < 2 || len > 96) continue;
    const start = i + 6;
    const end = start + len;
    if (end >= data.length || data[end] !== 0) continue;
    let letters = 0;
    let ok = true;
    for (let k = start; k < end; k++) {
      const b = data[k];
      if (b < 0x20 || b > 0x7e) { ok = false; break; }
      if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f) letters++;
    }
    if (!ok) continue;
    if (letters < 2 || letters / len < 0.5) continue;
    const text = data.subarray(start, end).toString('latin1').trim();
    if (!text) continue;
    out.push(text);
    i = end;
  }
  return out;
}

function pickPages(cf: CompoundFile): { view: string; name: string; data: Buffer }[] {
  const pages: { view: string; name: string; data: Buffer }[] = [];
  /* page streams live at Views\<view>\Pages\<page name> */
  for (const [path, data] of cf.streams) {
    const m = /^Views\\([^\\]+)\\Pages\\([^\\]+)$/.exec(path);
    if (!m) continue;
    if (data.length < 64) continue;
    pages.push({ view: m[1], name: m[2], data });
  }
  return pages;
}

export function readOrcadDesign(bytes: Uint8Array): OrcadDesign {
  const cf = readCompoundFile(Buffer.from(bytes));
  const library = cf.streams.get('Library') || cf.streams.get('Cache');
  if (!library) throw new Error('不是 OrCAD Capture 原理图（缺少 Library/Cache 流）');

  /* views in the order their Schematic stream appears, pages by their numbered prefix */
  const views: string[] = [];
  for (const [path] of cf.streams) {
    const m = /^Views\\([^\\]+)\\Schematic$/.exec(path);
    if (m && !views.includes(m[1])) views.push(m[1]);
  }

  const collected = pickPages(cf).map((page) => {
    const labels = recordStrings(page.data);
    const uniq = [...new Set(labels)].filter((s) => s.length >= 2);
    return { view: page.view, name: page.name, labels: uniq };
  }).filter((p) => p.labels.length > 0);

  const viewRank = (v: string): number => {
    const i = views.indexOf(v);
    return i < 0 ? 999 : i;
  };
  collected.sort((a, b) => {
    const va = viewRank(a.view), vb = viewRank(b.view);
    if (va !== vb) return va - vb;
    const num = (s: string): number => {
      const m = /^\s*(\d+)/.exec(s);
      return m ? Number(m[1]) : 999;
    };
    const na = num(a.name), nb = num(b.name);
    if (na !== nb) return na - nb;
    return a.name.localeCompare(b.name);
  });

  const pages: OrcadPage[] = collected.map((p) => ({
    name: views.length > 1 ? `${p.view} / ${p.name}` : p.name,
    labels: p.labels
  }));

  const parts = new Set<string>();
  for (const page of pages) for (const l of page.labels) if (PART.test(l)) parts.add(l);

  const title = (() => {
    const all = recordStrings(library);
    const t = all.find((s) => /\.DSN$|\.dsn$/i.test(s));
    return t ? (t.split(/[\\/]/).pop() || t) : 'OrCAD 原理图';
  })();

  if (!pages.length) throw new Error('OrCAD 文件中没有可读的页数据');
  return { pages, parts: [...parts], title };
}

/* ---- present the design as index sheets ---- */
const LINE_H = 4;
const COLS = 3;
const ROWS_PER_COL = 60;                       /* keeps each sheet roughly A4-ish */
const PER_SHEET = COLS * ROWS_PER_COL;

export function convertOrcad(bytes: Uint8Array, fileName: string): { doc: ConvertedDoc; stats: ConvertStats } {
  const startedAt = Date.now();
  const design = readOrcadDesign(bytes);
  const pages: { name: string; entities: ConvertedDoc['entities'] }[] = [];
  let id = 0;

  /* One sheet per block of at most PER_SHEET names, laid out in COLS columns, so a long
   * list wraps into columns instead of growing into a 1000-line strip. */
  const sheet = (baseName: string, title: string, subtitle: string, items: string[]): void => {
    const chunks = items.length ? Math.ceil(items.length / PER_SHEET) : 1;
    for (let part = 0; part < chunks; part++) {
      const slice = items.slice(part * PER_SHEET, (part + 1) * PER_SHEET);
      const entities: ConvertedDoc['entities'] = [];
      const push = (text: string, x: number, y: number, h: number, color: string): void => {
        entities.push({ id: `o${++id}`, layer: 'OrCAD', color, type: 'text', p: { x, y }, text, h, rot: 0, fontFamily: '"FangSong","仿宋","SimSun","宋体",sans-serif' });
      };
      const label = chunks > 1 ? `${title}（${part + 1}/${chunks}）` : title;
      push(label, 0, 0, 6, '#ffd479');
      push(subtitle, 0, -9, 3, '#8fa2bb');
      push('看原理图原图：OrCAD 中 File → Export → PDF，再把 PDF 拖入本窗口（同目录同名 PDF 会自动打开）', 0, -15, 2.4, '#6f8db0');
      const rows = Math.min(ROWS_PER_COL, Math.max(1, Math.ceil(slice.length / COLS)));
      const colWidth = 110;
      slice.forEach((item, i) => {
        const col = Math.floor(i / rows);
        const row = i % rows;
        push(item, 2 + col * colWidth, -24 - row * LINE_H, 2.6, '#cfe0f5');
      });
      pages.push({ name: chunks > 1 ? `${baseName} ${part + 1}` : baseName, entities });
    }
  };

  for (const page of design.pages) {
    sheet(page.name, page.name, `${page.labels.length} 项 · OrCAD 文本索引（本页图形需在 OrCAD 中导出 PDF 查看）`, page.labels);
  }

  /* a design-wide summary first: every net and part, sorted, so the whole netlist can be
   * read (and searched) without walking page by page */
  const all = new Set<string>();
  for (const page of design.pages) for (const label of page.labels) all.add(label);
  const sorted = [...all].sort((a, b) => a.localeCompare(b));
  const summary: { name: string; entities: ConvertedDoc['entities'] }[] = [];
  const before = pages.length;
  sheet('全部网络', '全部网络 / 位号（汇总）', `${design.pages.length} 页 · ${all.size} 项 · ${design.parts.length} 种封装`, sorted);
  summary.push(...pages.splice(before));
  pages.unshift(...summary);

  const doc: ConvertedDoc = {
    format: 'HiCAD',
    version: 1,
    name: fileName,
    currentLayer: 'OrCAD',
    layers: [{ name: 'OrCAD', color: '#ffd479', visible: true, locked: false }],
    entities: pages[0]?.entities || [],
    pages
  };

  const byType: Record<string, number> = { text: pages.reduce((n, p) => n + p.entities.length, 0) };
  const stats: ConvertStats = {
    source: 'orcad',
    sourceEntities: design.pages.reduce((n, p) => n + p.labels.length, 0),
    outputEntities: byType.text,
    layers: 1,
    blocks: 0,
    skipped: 0,
    byType,
    ms: Date.now() - startedAt
  };
  return { doc, stats };
}
