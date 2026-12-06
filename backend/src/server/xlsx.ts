/* Embedded Excel workbooks inside OLE objects.

 * A DWG OLE2FRAME can hold an Excel range pasted as a *linked/embedded workbook*: the
 * compound file then has no CONTENTS bitmap, only a `Package` stream (the .xlsx itself) and
 * an `OlePres000` presentation metafile. The metafile's bit-blits reference offscreen DC
 * bitmaps that are NOT stored in the file, so the picture cannot be replayed - but the
 * workbook holds the same table as real text, which is what the sheet is meant to show.
 * Read the sheet and lay it out as a grid the renderers can draw. */

import { inflateRawSync } from 'node:zlib';

/** One cell rectangle in grid units (column/row indices, 0-based). */
export interface SheetCell {
  /** column index of the merge origin, 0-based */
  c: number;
  /** row index of the merge origin, 0-based */
  r: number;
  /** span in columns */
  cs: number;
  /** span in rows */
  rs: number;
  text: string;
  /** horizontal alignment: 'left' | 'center' | 'right' */
  align: 'left' | 'center' | 'right';
  bold: boolean;
  /** solid fill as #rrggbb, or null when the cell has none */
  fill: string | null;
}

export interface SheetTable {
  cells: SheetCell[];
  /** column widths in Excel character units */
  colWidths: number[];
  /** row heights in points */
  rowHeights: number[];
  cols: number;
  rows: number;
  /** sheet title when the workbook names one */
  name: string;
}

/* ---------- minimal ZIP reader (stored + deflate) ---------- */

function readZipEntries(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let p = 0;
  while (p + 30 <= zip.length) {
    if (zip.readUInt32LE(p) !== 0x04034b50) break;
    const method = zip.readUInt16LE(p + 8);
    const compSize = zip.readUInt32LE(p + 18);
    const nameLen = zip.readUInt16LE(p + 26);
    const extraLen = zip.readUInt16LE(p + 28);
    if (p + 30 + nameLen + extraLen + compSize > zip.length) break;
    const name = zip.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const dataAt = p + 30 + nameLen + extraLen;
    const raw = zip.subarray(dataAt, dataAt + compSize);
    try {
      out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    } catch { /* skip a corrupt member rather than failing the whole picture */ }
    p = dataAt + compSize;
  }
  return out;
}

/* ---------- tiny, dependency-free XML scanning ---------- */
/* The parts we need are flat attribute/value lists; a full parser would be overkill and a
 * DOM dependency would not run in the browser bundle. */

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]) : null;
}

function colToIndex(ref: string): { c: number; r: number } | null {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { c: c - 1, r: Number(m[2]) - 1 };
}

/** Rich-text runs and plain strings both live in <si>/<c> as one or more <t> elements. */
function textOf(xml: string): string {
  const runs = [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1]));
  return runs.join('');
}

function readSharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
}

/* An Excel colour is either a literal rgb or a reference into the workbook theme with a
 * tint. Table shading in a pasted range is almost always a theme accent, so the palette has
 * to be resolved or every shaded row would come out plain. */
function readThemePalette(xml: string): string[] {
  const scheme = /<a:clrScheme[^>]*>([\s\S]*?)<\/a:clrScheme>/.exec(xml)?.[1] || '';
  /* the schema order is dk1 lt1 dk2 lt2 accent1..6 hlink folHlink, which is what
   * theme="0..9" indexes */
  const out: string[] = [];
  for (const m of scheme.matchAll(/<a:(\w+)>([\s\S]*?)<\/a:\1>/g)) {
    const rgb = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(m[2])?.[1] || /<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(m[2])?.[1];
    if (rgb) out.push('#' + rgb.toLowerCase());
  }
  return out;
}

/* Apply Excel's tint to a colour: positive tints move toward white, negative toward black. */
function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const n = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const f = (v: number): number => (tint < 0 ? v * (1 + tint) : v * (1 - tint) + 255 * tint);
  return '#' + [f(r), f(g), f(b)].map((v) => n(v).toString(16).padStart(2, '0')).join('');
}

/* fills[] entries -> solid colour (or null). theme= and indexed= are both handled. */
function readFills(xml: string, theme: string[]): (string | null)[] {
  const block = /<fills[^>]*>([\s\S]*?)<\/fills>/.exec(xml)?.[1] || '';
  return [...block.matchAll(/<fill>([\s\S]*?)<\/fill>/g)].map((m) => {
    if (!/patternType="solid"/.test(m[1])) return null;
    const fg = /<fgColor([^>]*)\/>/.exec(m[1])?.[1];
    if (!fg) return null;
    const tint = Number(/tint="(-?[\d.]+)"/.exec(fg)?.[1] ?? '0');
    const rgb = /rgb="([0-9A-Fa-f]{6})"/.exec(fg)?.[1];
    if (rgb) return applyTint('#' + rgb.toLowerCase(), tint);
    const themeIdx = /theme="(\d+)"/.exec(fg)?.[1];
    if (themeIdx != null && theme[Number(themeIdx)]) return applyTint(theme[Number(themeIdx)], tint);
    /* the legacy 64-entry indexed palette: only the light defaults are worth mapping */
    const idx = /indexed="(\d+)"/.exec(fg)?.[1];
    if (idx != null) {
      const base = Number(idx);
      if (base >= 8 && base <= 15) return '#' + ['ffffff', 'ff0000', '00ff00', '0000ff', 'ffff00', 'ff00ff', '00ffff', '000000'][base - 8];
    }
    return null;
  });
}

/* xlsx cellXfs give the alignment, font and fill of a style index; only what a table needs. */
function readStyles(xml: string, theme: string[]): { align: 'left' | 'center' | 'right'; bold: boolean; fill: string | null }[] {
  const fontsBlock = /<fonts[^>]*>([\s\S]*?)<\/fonts>/.exec(xml)?.[1] || '';
  const fonts = [...fontsBlock.matchAll(/<font>([\s\S]*?)<\/font>/g)].map((m) => /<b\s*\/>|<b>/.test(m[1]));
  const fills = readFills(xml, theme);
  const xfBlock = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] || '';
  return [...xfBlock.matchAll(/<xf[^>]*?(?:\/>|>([\s\S]*?)<\/xf>)/g)].map((m) => {
    const open = /^<xf[^>]*/.exec(m[0])?.[0] || '';
    const fontId = Number(attr(open, 'fontId') ?? '0');
    const fillId = Number(attr(open, 'fillId') ?? '0');
    const align = /horizontal="(\w+)"/.exec(m[1] || '')?.[1];
    return {
      align: align === 'center' || align === 'centerContinuous' ? 'center' : align === 'right' ? 'right' : 'left',
      bold: fonts[fontId] === true,
      fill: fills[fillId] ?? null
    };
  });
}

/** Excel column width (in characters) -> column widths array, 1-based file indices 0-based here. */
function readCols(xml: string): number[] {
  const block = /<cols>([\s\S]*?)<\/cols>/.exec(xml)?.[1] || '';
  const widths: number[] = [];
  for (const m of block.matchAll(/<col ([^>]*)\/>/g)) {
    const min = Number(attr(m[1], 'min') ?? '1');
    const max = Math.min(Number(attr(m[1], 'max') ?? String(min)), min + 200);
    const w = Number(attr(m[1], 'width') ?? '8.43');
    for (let i = min; i <= max; i++) widths[i - 1] = w;
  }
  /* trailing phantom columns (the `16..16384` default entry) must not stretch the table */
  while (widths.length && widths[widths.length - 1] === 9 && widths.length > 40) widths.pop();
  return widths;
}

function readRows(xml: string): number[] {
  const heights: number[] = [];
  for (const m of xml.matchAll(/<row ([^>]*)>/g)) {
    const r = Number(attr(m[1], 'r') ?? '0');
    if (!r) continue;
    const ht = Number(attr(m[1], 'ht') ?? '15');
    heights[r - 1] = ht;
  }
  return heights;
}

/** Parse an .xlsx held in memory into the first sheet's table. */
export function readWorkbookTable(xlsx: Buffer): SheetTable | null {
  const parts = readZipEntries(xlsx);
  const sheetXml = parts.get('xl/worksheets/sheet1.xml')?.toString('utf8');
  if (!sheetXml) return null;
  const ssXml = parts.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const styleXml = parts.get('xl/styles.xml')?.toString('utf8') || '';
  const sst = readSharedStrings(ssXml);
  const theme = readThemePalette(parts.get('xl/theme/theme1.xml')?.toString('utf8') || '');
  const xf = readStyles(styleXml, theme);

  /* merges: origin cell -> span */
  const spans = new Map<string, { cs: number; rs: number }>();
  const covered = new Set<string>();
  for (const m of sheetXml.matchAll(/<mergeCell ref="([^"]+)"\/>/g)) {
    const [a, b] = m[1].split(':');
    const from = a ? colToIndex(a) : null;
    const to = b ? colToIndex(b) : null;
    if (!from || !to) continue;
    const cs = to.c - from.c + 1, rs = to.r - from.r + 1;
    if (cs < 1 || rs < 1) continue;
    spans.set(`${from.c},${from.r}`, { cs, rs });
    for (let r = from.r; r <= to.r; r++) {
      for (let c = from.c; c <= to.c; c++) if (c !== from.c || r !== from.r) covered.add(`${c},${r}`);
    }
  }

  const cells: SheetCell[] = [];
  let maxC = 0, maxR = 0;
  for (const m of sheetXml.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = attr(m[1], 'r') || '';
    const at = colToIndex(ref);
    if (!at) continue;
    const type = attr(m[1], 't');
    const body = m[2] || '';
    let text = '';
    if (type === 's') {
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (v != null) text = sst[Number(v)] ?? '';
    } else if (type === 'inlineStr') {
      text = textOf(body);
    } else {
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (v != null) text = unescapeXml(v);
    }
    if (!text) continue;
    if (covered.has(`${at.c},${at.r}`)) continue;
    /* used range counts only cells that actually carry a value; blank styled cells would
     * otherwise stretch the table to the sheet's full extent */
    if (at.c + 1 > maxC) maxC = at.c + 1;
    if (at.r + 1 > maxR) maxR = at.r + 1;
    const s = Number(attr(m[1], 's') ?? '0');
    const style = xf[s] || { align: 'left' as const, bold: false, fill: null };
    const span = spans.get(`${at.c},${at.r}`) || { cs: 1, rs: 1 };
    cells.push({ c: at.c, r: at.r, cs: span.cs, rs: span.rs, text, align: style.align, bold: style.bold, fill: style.fill });
  }
  if (!cells.length) return null;

  /* Blank cells carry a style but no value, so the used range comes from the cells that do.
   * Merges can reach past the last non-empty cell (a merged label column), so count them
   * too - otherwise the table would be padded with dozens of empty rows and the picture
   * would be squashed into a corner of its frame. */
  for (const [key, span] of spans) {
    const [c, r] = key.split(',').map(Number);
    if (c + span.cs > maxC) maxC = c + span.cs;
    if (r + span.rs > maxR) maxR = r + span.rs;
  }

  const name = /<sheet [^>]*name="([^"]*)"/.exec(
    parts.get('xl/workbook.xml')?.toString('utf8') || ''
  )?.[1] || 'Sheet1';

  const allCols = readCols(sheetXml);
  const allRows = readRows(sheetXml);
  return {
    cells,
    colWidths: allCols.slice(0, maxC),
    rowHeights: allRows.slice(0, maxR),
    cols: maxC,
    rows: maxR,
    name: unescapeXml(name)
  };
}

/** Find an embedded workbook in a compound file's streams (the OLE `Package` stream). */
export function packageStream(streams: Map<string, Buffer>): Buffer | null {
  for (const [path, data] of streams) {
    const leaf = path.replace(/^[\u0000-\u001f]+/, '');
    if (/^Package$/i.test(leaf) && data.length > 4 && data.readUInt32LE(0) === 0x04034b50) return data;
  }
  return null;
}
