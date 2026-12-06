/* DWG -> HiCAD model conversion using LibreDWG (WASM). Server-side only. */
import { metricStandIn, outlineTextWidth, shxBigFont, shxTextStrokes, ttfFamily } from './fonts.js';
import { readCompoundFile } from './ole.js';
import { bmpToPng } from './bmp.js';
import { packageStream, readWorkbookTable } from './xlsx.js';
import type { SheetTable } from './xlsx.js';
import { Raster } from './raster.js';
import { aci, creoThemeColor, layerColor, paperInk } from './palette.js';
import {
  ID, apply, arcPoints, bulgePoints, ellipsePoints, matrixAngle, matrixFromBlockBase, matrixScale, mul, ocsMatrix, rot, scale, splinePoints, translate
} from './matrix.js';
import type { Mat } from './matrix.js';
import { detectSheetBorder, splitByFrames } from './frames.js';
import { WASM_DIR } from './paths.js';


export interface Pt { x: number; y: number }
export interface Layer { name: string; color: string; visible: boolean; locked: boolean }
type Ent =
  | { type: 'line'; p1: Pt; p2: Pt }
  | { type: 'circle'; c: Pt; r: number }
  | { type: 'polyline'; pts: Pt[]; closed: boolean; filled?: boolean; holes?: Pt[][]; arc?: { c: Pt; r: number; a1: number; a2: number }; placeholder?: boolean; ole?: string; stretch?: boolean }
  | { type: 'text'; p: Pt; text: string; h: number; rot: number; xScale?: number; fontFamily?: string; fontFile?: string; strokes?: { x: number; y: number }[][]; fit?: { x0: number; x1: number; y0: number; y1: number }; align?: { h: number; v: number }; em?: number; bold?: boolean; pen?: number; pitch?: number; lineHeight?: number; maxW?: number };

export type ConvertedEntity = Ent & { id: string; layer: string; color: string | null; clip?: { x1: number; y1: number; x2: number; y2: number }; /** pen weight multiplier, 1 = the document's default pen; 'hair' asks the viewer for its thinnest one (a third of the default) */ w?: number | 'hair'; /** colour to use on the light (paper) background, e.g. black ink for a printed sheet */ paperColor?: string; /** generated hatch line work, not a snap target in the viewer */ hatch?: boolean };
export interface ConvertStats {
  source: string;
  sourceEntities: number;
  outputEntities: number;
  layers: number;
  blocks: number;
  skipped: number;
  tables?: number;
  byType: Record<string, number>;
  ms: number;
}
export interface ConvertedDoc {
  format: 'HiCAD';
  version: 1;
  name: string;
  currentLayer: string;
  layers: Layer[];
  entities: ConvertedEntity[];
  pages?: { name: string; entities: ConvertedEntity[] }[];
  tables?: { name: string; rows: string[][] }[];
  /* Optional stroke multiplier. A PCB layer set is drawn with a visible pen weight by the
   * viewers that produce it, so the picture reads as solid copper rather than hairlines. */
  lineScale?: number;
}

let librePromise: Promise<any> | null = null;
async function libre(): Promise<any> {
  if (!librePromise) {
    const p = (async () => {
      const mod: any = await import('@mlightcad/libredwg-web');
      return await mod.LibreDwg.create(WASM_DIR);
    })();
    librePromise = p;
    /* 初始化失败（比如 wasm 文件缺失）不要把这一个 rejected Promise 永久缓存：
     * 修好文件后下一次转换应当重试，而不是让整个进程一直报同一个错。 */
    p.catch(() => { if (librePromise === p) librePromise = null; });
  }
  return await librePromise;
}

/* True when the polyline is closed. The reader stores the closed flag in bit 512 for
 * LWPOLYLINE (its own polygon builder tests `flag & 512`), while classic POLYLINE uses
 * bit 1; testing only bit 1 dropped the last edge of every closed polyline - which is how
 * a sheet border lost one of its four sides. */
function polylineClosed(e: any): boolean {
  const flag = Number(e?.flag) || 0;
  return !!(flag & 512) || !!(flag & 1) || e?.isClosed === true;
}

/* An OLE2FRAME stores the pasted object as a 128-byte header followed by a real OLE
 * compound file. Two kinds turn up:
 *  - a picture (CONTENTS = Windows bitmap), pasted from a paint program or Allegro;
 *  - an Excel range, whose compound file holds the workbook in `Package` and only a
 *    metafile as its display picture. The metafile's bit-blits read offscreen DC bitmaps
 *    that are not stored in the file, so it cannot be replayed - but the workbook holds the
 *    same table as text, so the table is laid out from it instead of leaving a blank frame.
 * Extract whichever is present so the viewer and the PDF can show the object - no external
 * CAD needed. */
function oleObjectContent(e: any): { data: Buffer; mime: string } | { table: SheetTable } | null {
  const hex = String(e?.binaryData || '');
  if (hex.length < 256) return null;
  let payload: Buffer;
  try { payload = Buffer.from(hex, 'hex'); } catch { return null; }
  const sig = Buffer.from('d0cf11e0a1b11ae1', 'hex');
  const at = payload.indexOf(sig);
  if (at < 0 || at > 4096) return null;
  let cf;
  try { cf = readCompoundFile(payload.subarray(at)); } catch { return null; }
  /* the picture is normally CONTENTS; fall back to any stream that starts with an image */
  const candidates = [cf.streams.get('CONTENTS'), ...cf.streams.values()];
  for (const data of candidates) {
    if (!data || data.length < 64) continue;
    if (data[0] === 0x42 && data[1] === 0x4d) {
      /* Windows bitmap: re-encode as PNG so PDFKit can embed it and it travels small */
      const png = bmpToPng(data);
      return png ? { data: png, mime: 'image/png' } : { data, mime: 'image/bmp' };
    }
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return { data, mime: 'image/png' };
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { data, mime: 'image/jpeg' };
  }
  /* no bitmap: an embedded (Excel) workbook draws the object */
  const pkg = packageStream(cf.streams);
  if (pkg) {
    try {
      const table = readWorkbookTable(pkg);
      if (table) return { table };
    } catch { /* fall through to the placeholder outline */ }
  }
  return null;
}

/* The workbook holds plain strings with no AutoCAD style, so the table borrows a text style
 * from the drawing: the one the sheet's own Chinese labels use. `Standard` points at
 * txt.shx, an SHX Latin font that has no Han glyphs, and every Chinese cell then rendered as
 * a row of substitution marks. Pick the first style that pairs a Latin font with a big font
 * (that pairing is what draws CJK), preferring the 工程字 / 仿宋 names Chinese templates use. */
function sheetTextStyle(styles: Map<string, any>, fallback: string): string {
  const prefer = ['工程字', '仿宋', 'HC_TEXTSTYLE', 'DXFS', 'Harbour', 'UT_cable'];
  for (const name of prefer) {
    for (const key of styles.keys()) {
      if (key === name.toUpperCase() && (styles.get(key)?.bigFont || /\.tt[fc]$/i.test(String(styles.get(key)?.font || '')))) return key;
    }
  }
  for (const [key, style] of styles) {
    if (String(style?.bigFont || '').trim()) return key;
  }
  for (const [key, style] of styles) {
    if (/\.tt[fc]$/i.test(String(style?.font || ''))) return key;
  }
  return fallback;
}

/* Approximate width of a run in ems (multiples of the text height), calibrated against the
 * widths gbenor.shx actually produces: a Latin capital or digit runs about 0.6 em, a Han
 * glyph about 0.72 em of advance in this style. Used to fit a table cell whose contents
 * carry no measured width of their own. */
function textEmWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) || 0;
    if (code >= 0x2e80 && code <= 0xffef) w += 0.72;      /* CJK, kana, fullwidth forms */
    else if (ch === ' ') w += 0.3;
    else if (/[A-Z0-9]/.test(ch)) w += 0.61;
    else w += 0.5;
  }
  return Math.max(0.2, w);
}

/* Measure a run at 1 mm text height with the drawing's own SHX font, so a table cell can
 * be sized from the glyphs the viewer will really draw rather than from a character-count
 * guess. Returns null when the font is an outline face (nothing to measure). */
function measureRunEm(text: string, fontFile: string, bigFont: string): number | null {
  try {
    const strokes = shxTextStrokes(text, 1, fontFile, bigFont, 1);
    const box = strokeBox(strokes);
    if (!box) return null;
    const w = box.x1 - box.x0;
    return w > 0.001 ? w : null;
  } catch {
    return null;
  }
}

/* Break one run into lines that fit `maxW` (world units, at text height `h`). MTEXT does this
 * itself in CAD: its box width is where a long line wraps. Without it, a cell whose text is
 * wider than the cell runs straight over the rule and into the neighbour - the "字体错位超过
 * 表格" a user sees. The estimate uses the em widths calibrated above, so the break lands close
 * to where the viewer will draw it; the viewer still clamps to maxW, so a wide substitute face
 * cannot spill even when the estimate is a little off. */
function wrapToWidth(text: string, maxW: number, h: number): string[] {
  if (!(maxW > 0.05) || !(h > 0.01)) return [text];
  const lines: string[] = [];
  let cur = '';
  let w = 0;
  let lastSpace = -1;
  for (const ch of text) {
    const cw = textEmWidth(ch) * h;
    if (w + cw > maxW && cur) {
      /* prefer breaking at a space when the line has one (a Latin word stays whole) */
      if (lastSpace > 0) {
        lines.push(cur.slice(0, lastSpace).trimEnd());
        cur = cur.slice(lastSpace + 1);
        w = textEmWidth(cur) * h;
      } else {
        lines.push(cur);
        cur = '';
        w = 0;
      }
      lastSpace = -1;
    }
    if (ch === ' ') lastSpace = cur.length;
    cur += ch;
    w += cw;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [text];
}

/* Excel column width (characters) and row height (points) -> millimetres. Excel's default
 * font cell is 7 px per character unit and 0.75 pt per pixel, so a column of width w is
 * about w * 7 px wide; rows are already given in points (1 pt = 25.4/72 mm). */
const XLSX_PX_PER_CHAR = 7;
const PX_TO_MM = 25.4 / 96;
const PT_TO_MM = 25.4 / 72;

/* Draw the workbook as a picture of the sheet and hand back a PNG.
 *
 * The pasted range belongs to the same family as the other OLE blocks on a drawing: a picture
 * stretched inside an object frame. Its own bitmap was never stored in the DWG (Excel keeps
 * the display metafile's bitmaps outside the file), so the picture is drawn here instead, on
 * the sheet's own paper colour with the workbook's own cell shading - which is also what the
 * PDF wants. Drawing it as a picture rather than as loose entities keeps it independent of
 * the viewer's font selection and text nudging, exactly like the neighbouring pasted blocks. */
const SHEET_PX_PER_MM = 8;

function renderSheetTablePng(
  table: SheetTable,
  frame: { x1: number; y1: number; x2: number; y2: number },
  tableFontFile: string,
  tableBigFont: string,
  overlays: { x: number; y: number; text: string }[] = []
): { png: Buffer; widthMm: number; heightMm: number } | null {
  const cols = Math.max(1, table.cols);
  const rows = Math.max(1, table.rows);
  const colW = (i: number): number => (table.colWidths[i] || 9) * XLSX_PX_PER_CHAR * PX_TO_MM;
  const rowH = (i: number): number => (table.rowHeights[i] || 15) * PT_TO_MM;

  const xs: number[] = [0];
  for (let i = 0; i < cols; i++) xs.push(xs[i] + colW(i));
  const ys: number[] = [0];
  for (let i = 0; i < rows; i++) ys.push(ys[i] + rowH(i));
  const gridW = xs[cols] || 1;
  const gridH = ys[rows] || 1;

  /* The picture fills its object frame, so each axis is scaled on its own. */
  const fw = frame.x2 - frame.x1;
  const fh = frame.y2 - frame.y1;
  if (!(fw > 0.5) || !(fh > 0.5)) return null;
  const sx = fw / gridW;
  const sy = fh / gridH;
  const P = SHEET_PX_PER_MM;
  const W = Math.max(2, Math.round(fw * P));
  const H = Math.max(2, Math.round(fh * P));
  const raster = new Raster(W, H, '#ffffff');
  /* local millimetres, y running down like the sheet */
  const X = (gx: number): number => gx * sx * P;
  const Y = (gy: number): number => gy * sy * P;

  const RULE = '#3f3f3f';
  const INK = '#1a1a1a';
  const rulePx = Math.max(1, 0.22 * P);

  /* Cell shading first, in the workbook's own colours, so the rules and text sit on top. */
  for (const cell of table.cells) {
    if (!cell.fill) continue;
    const gx0 = xs[cell.c] ?? 0;
    const gx1 = xs[Math.min(cell.c + cell.cs, cols)] ?? gx0;
    const gy0 = ys[cell.r] ?? 0;
    const gy1 = ys[Math.min(cell.r + cell.rs, rows)] ?? gy0;
    raster.fillRect(X(gx0), Y(gy0), X(gx1) - X(gx0), Y(gy1) - Y(gy0), cell.fill);
  }

  /* Rules. A merged cell has no line inside it, so a segment is drawn only where the two
   * grid positions it separates belong to different cells: 控柜端 stays one wide box across
   * five columns and the connector name one tall box across eighteen rows. */
  const owner = new Map<string, number>();
  table.cells.forEach((cell, i) => {
    for (let r = cell.r; r < cell.r + cell.rs; r++) {
      for (let c = cell.c; c < cell.c + cell.cs; c++) {
        if (c < cols && r < rows) owner.set(`${c},${r}`, i);
      }
    }
  });
  const ownerAt = (c: number, r: number): number => {
    if (c < 0 || r < 0 || c >= cols || r >= rows) return NaN;
    return owner.get(`${c},${r}`) ?? -(r * cols + c + 1);
  };
  for (let i = 0; i <= cols; i++) {
    let runStart = -1;
    for (let r = 0; r <= rows; r++) {
      const need = r < rows && (i === 0 || i === cols || ownerAt(i - 1, r) !== ownerAt(i, r));
      if (need && runStart < 0) runStart = r;
      if (!need && runStart >= 0) {
        raster.line(X(xs[i]), Y(ys[runStart]), X(xs[i]), Y(ys[r]), rulePx, RULE);
        runStart = -1;
      }
    }
  }
  for (let j = 0; j <= rows; j++) {
    let runStart = -1;
    for (let c = 0; c <= cols; c++) {
      const need = c < cols && (j === 0 || j === rows || ownerAt(c, j - 1) !== ownerAt(c, j));
      if (need && runStart < 0) runStart = c;
      if (!need && runStart >= 0) {
        raster.line(X(xs[runStart]), Y(ys[j]), X(xs[c]), Y(ys[j]), rulePx, RULE);
        runStart = -1;
      }
    }
  }

  /* One type size for the whole table, set from the smallest data row: a merged label that
   * spans eighteen rows must not come out larger than the rows beside it. */
  const minRowH = Math.min(...Array.from({ length: rows }, (_, i) => rowH(i) * sy).filter((v) => v > 0.5));
  const tableLineHeight = Math.min(3.2, Math.max(0.6, (Number.isFinite(minRowH) ? minRowH : 4) * 0.62));

  for (const cell of table.cells) {
    const gx0 = xs[cell.c] ?? 0;
    const gx1 = xs[Math.min(cell.c + cell.cs, cols)] ?? gx0;
    const gy0 = ys[cell.r] ?? 0;
    const gy1 = ys[Math.min(cell.r + cell.rs, rows)] ?? gy0;
    const x0 = X(gx0), x1 = X(gx1);
    const yTop = Y(gy0), yBot = Y(gy1);
    const cellH = Math.abs(yBot - yTop);
    const cellW = Math.abs(x1 - x0);
    /* A correction typed over this cell replaces the workbook's stale value; the drafter
     * retypes only the number, so a stale unit suffix is kept (26m corrected by 10 -> 10m). */
    let cellText = cell.text;
    for (const ov of overlays) {
      const lx = (ov.x - frame.x1) * P;
      const ly = (frame.y2 - ov.y) * P;
      if (lx <= x0 || lx >= x1 || ly <= yTop || ly >= yBot) continue;
      const stale = /^([\d.]+)\s*([^\d.\s]+)$/.exec(cellText.trim());
      cellText = stale && /^[\d.]+$/.test(ov.text) ? ov.text + stale[2] : ov.text;
      break;
    }
    const lines = cellText.split(/\r?\n/).map((t) => t.replace(/\u00a0/g, ' ').trimEnd());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    const count = Math.max(1, lines.length);
    /* Reserve the margin and the pen width, so a run that exactly fits does not have its
     * outer stroke land on the column rule. */
    const padX = Math.min(cellW * 0.08, 0.6 * P);
    const penEst = Math.max(1, tableLineHeight * P * 0.055);
    const usable = Math.max(0.2 * P, cellW - 2 * padX - penEst);
    const runEm = (t: string): number => measureRunEm(t, tableFontFile, tableBigFont) ?? textEmWidth(t);
    const widest = Math.max(...lines.map(runEm));
    /* stacked lines share the cell height (both terms in millimetres, then converted) */
    const byStack = cellH / ((count + 0.2) * P);
    const textH = Math.min(usable / (widest * P), byStack, tableLineHeight) * P;
    if (textH < 0.4 * P) continue;
    const pen = Math.max(1, textH * 0.055);
    for (let i = 0; i < count; i++) {
      const line = lines[i] ?? cellText;
      if (!line) continue;
      const strokes = shxTextStrokes(line, textH / P, tableFontFile, tableBigFont, 1);
      if (!strokes) continue;
      const box = strokeBox(strokes);
      if (!box) continue;
      /* the glyph box comes back in millimetres; placement works in pixels */
      const bx0 = box.x0 * P, bx1 = box.x1 * P, by0 = box.y0 * P, by1 = box.y1 * P;
      /* the same alignment rules the sheet uses: centred, right, or flush left */
      const centred = cell.align === 'center' || (cell.rs > 1 && cell.align === 'left');
      let anchorX = x0 + padX - bx0;
      if (centred) anchorX = x0 + (cellW - (bx1 - bx0)) / 2 - bx0;
      else if (cell.align === 'right') anchorX = x0 + cellW - padX - bx1;
      const slotMid = (yTop + yBot) / 2 + (count > 1 ? ((count - 1) / 2 - i) * textH * 1.2 : 0);
      const anchorY = slotMid + (by0 + by1) / 2;
      for (const poly of strokes) {
        if (poly.length < 2) continue;
        const pts = poly.map((q) => ({ x: anchorX + q.x * P, y: anchorY - q.y * P }));
        raster.polyline(pts, pen, INK);
      }
    }
  }
  return { png: raster.toPng(), widthMm: fw, heightMm: fh };
}


/* ---------- conversion ---------- */
/* MTEXT stores its run direction in a vector, not in `rotation`: a vertical label (the
 * frame's 版权所有 line, a stacked note) has direction (0,1) with rotation 0, so trusting
 * `rotation` alone draws it horizontally. Returns null when no usable vector is present. */
function mtextDirRot(e: any): number | null {
  const d = e?.direction;
  if (!d) return null;
  const dx = Number(d.x);
  const dy = Number(d.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return null;
  return Math.atan2(dy, dx);
}

/* Ink box of a glyph outline, or null when nothing was drawn. */
function strokeBox(strokes: { x: number; y: number }[][] | null | undefined): { x0: number; x1: number; y0: number; y1: number } | null {
  if (!strokes || !strokes.length) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const poly of strokes) for (const q of poly) {
    if (q.x < x0) x0 = q.x;
    if (q.x > x1) x1 = q.x;
    if (q.y < y0) y0 = q.y;
    if (q.y > y1) y1 = q.y;
  }
  return x1 - x0 > 0.001 && y1 - y0 > 0.001 ? { x0, x1, y0, y1 } : null;
}

/* Which face all text of a drawing is drawn with:
 *   auto          keep whatever the DWG's text styles say (SHX strokes when the .shx file
 *                 is available on this machine, TTF otherwise) - the CAD-faithful default
 *   'fangsong'    legacy alias for simfang.ttf
 *   'simsun'      legacy alias for simsunb.ttf
 *   '<file>.ttf'  any installed outline font (see listFontChoices), e.g. simhei.ttf */
export type FontMode = 'auto' | 'fangsong' | 'simsun' | 'creo' | string;

/* The Latin drafting face Creo View writes a drawing with ('creo' font mode). */
const CREO_TEXT_FONT = 'gbenor.shx';

export interface ConvertOptions {
  fontMode?: FontMode;
}

export async function convertCad(bytes: Uint8Array, fileName: string, fileType: number, opts: ConvertOptions = {}): Promise<{ doc: ConvertedDoc; stats: ConvertStats; pictures?: Map<string, OlePicture> }> {
  const startedAt = Date.now();
  const lib = await libre();
  const ptr = lib.dwg_read_data(bytes as unknown as ArrayBuffer, fileType);
  if (typeof ptr !== 'number' || ptr === 0) throw new Error('LibreDWG 无法解析该文件（可能版本不受支持或文件损坏）');
  const { database: db, stats: convStats } = lib.convertEx(ptr);
  lib.dwg_free(ptr);
  return mapDatabase(db, fileName, convStats, startedAt, opts);
}


/* Strip MTEXT inline formatting: {\fArial|b0;text}, \H2.5x;, \L \O \K, \S1/2;, etc.
 * Newlines are kept so each MTEXT line becomes its own text entity. */
function cleanText(raw: string): string {
  let t = String(raw ?? '');
  /* Paragraph properties (\pxsm1.5; - alignment, spacing, tab stops) are a formatting run,
   * not a line break. They must be stripped before the newline rule, which is why that rule
   * is case-sensitive: with the `i` flag it also matched the `p` here and turned the code
   * into a newline, leaving the rest of it ("xsm1.5;") visible in the drawing. */
  t = t.replace(/\\p[^;\\]*;/g, '');
  t = t.replace(/\\P/g, '\n');
  t = t.replace(/\\~/g, ' ');
  t = t.replace(/\\S([^;]*);/g, (_m, group: string) => group.replace(/[\^#]/g, '/'));
  /* MTEXT's own unicode escape: \U+00D8 is Ø (the diameter symbol a dimension prefix carries).
   * It has no trailing semicolon, so the formatting-run strip below never matches it, and without
   * this replacement such a run is drawn as the literal text "\U+00D8". */
  t = t.replace(/\\U\+([0-9A-Fa-f]{4,6})/g, (_m, code: string) => {
    const cp = parseInt(code, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
  t = t.replace(/\\[ACcFfHhWwQqTtp][^;\\]*;/g, '');
  t = t.replace(/\\([LlOoKk])/g, '');
  t = t.replace(/\\[\\{}]/g, (m) => m.slice(1));
  t = t.replace(/[{}]/g, '');
  /* AutoCAD escape codes. %%p/%%d/%%c are the special symbols, %%% is one percent sign
   * (the form the 公差表 uses for "±Lx2%"), and %%u / %%o only toggle under/overline. */
  t = t
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%%/g, '%')
    .replace(/%%/g, '%');
  /* The compatibility characters ℃ / ℉ only exist as full-width glyphs in the CJK big
   * font, which draws them a whole em wide and as tall as a Han character; AutoCAD lays
   * them out as "°C" with the small degree sign from the Latin font, which is what the
   * BOM lines of a drawing expect. */
  t = t.replace(/\u2103/g, '°C').replace(/\u2109/g, '°F');
  return t;
}

function mtextLines(raw: string): string[] {
  return cleanText(raw).split('\n');
}

export type OlePicture = { data: Buffer; mime: string };


/* An inserted table (ACAD_TABLE, the 插入表格 object) is stored as an entity plus an
 * anonymous block (*T<n>) that holds the drawn grid and every cell run. The entity itself
 * carries the cell data, but GstarCAD-written files put it in a layout LibreDWG cannot
 * decode (row/col counts and the insertion point all come back zero). The block, however,
 * is complete - so the block is what gets drawn, docked on its sheet the way the importer
 * lays these sheets out. */
/* Distance kept from the inner border and between two tables in the same slot. */
const TABLE_BLOCK_GAP = 5;

function extractTableBlocks(blocks: Map<string, any>): { name: string; rows: string[][] }[] {
  const out: { name: string; rows: string[][] }[] = [];
  const seen = new Set<string>();
  for (const [name, br] of blocks) {
    if (!/^\*T\d+$/i.test(name)) continue;
    const texts: { x: number; y: number; text: string }[] = [];
    for (const e of br.entities || []) {
      if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
      const p = e.startPoint || e.insertionPoint || e.position;
      const text = String(e.text ?? e.textString ?? '').replace(/\\P/g, ' ').trim();
      if (!p || !text) continue;
      texts.push({ x: Number(p.x) || 0, y: Number(p.y) || 0, text });
    }
    if (!texts.length) continue;
    /* Cluster text anchors into rows (Y) and columns (X) so empty cells and the
     * original column positions survive; a flat sort shifted every row left. */
    const rowYs: number[] = [];
    for (const t of texts.sort((a, b) => b.y - a.y)) {
      if (!rowYs.length || Math.abs(rowYs[rowYs.length - 1] - t.y) > 1.5) rowYs.push(t.y);
    }
    const colXs: number[] = [];
    for (const t of [...texts].sort((a, b) => a.x - b.x)) {
      if (!colXs.length || Math.abs(colXs[colXs.length - 1] - t.x) > 2.5) colXs.push(t.x);
    }
    const rows: string[][] = rowYs.map(() => Array(colXs.length).fill(''));
    for (const t of texts) {
      let ri = 0, rbest = Infinity;
      for (let i = 0; i < rowYs.length; i++) { const d = Math.abs(rowYs[i] - t.y); if (d < rbest) { rbest = d; ri = i; } }
      let ci = 0, cbest = Infinity;
      for (let i = 0; i < colXs.length; i++) { const d = Math.abs(colXs[i] - t.x); if (d < cbest) { cbest = d; ci = i; } }
      rows[ri][ci] = rows[ri][ci] ? rows[ri][ci] + ' ' + t.text : t.text;
    }
    const sig = rows.slice(0, 3).map((r) => r.join('|')).join('||');
    if (!sig || seen.has(sig)) continue;
    seen.add(sig);
    out.push({ name, rows });
  }
  return out;
}

/* ---------------- HATCH ---------------- */
/* A HATCH is either a solid fill or one or more families of parallel lines clipped to its
 * boundary. The reader gives the pattern definition (line angle, base point, offset) and
 * the boundary as typed edges (line / arc / ellipse / spline / polyline), so both are
 * rebuilt here: a section view keeps its 45-degree cut hatching instead of coming out as
 * a blank outline, which is what a plain "solid only" conversion left it as. */
function splineSample(edge: any): Pt[] {
  const cps: Pt[] = (edge.controlPoints || []).map((p: any) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }));
  const knots: number[] = (edge.knots || []).map((k: any) => Number(k) || 0);
  const p = Math.max(1, Math.min(6, Number(edge.degree) || 3));
  if (cps.length < 2) return [];
  if (cps.length <= p + 1 || knots.length < cps.length + p + 1) return cps;
  const t0 = knots[p], t1 = knots[knots.length - p - 1];
  if (!(t1 > t0)) return cps;
  const at = (t: number): Pt => {
    let k = p;
    while (k < knots.length - p - 1 && t >= knots[k + 1]) k++;
    const d: Pt[] = [];
    for (let j = 0; j <= p; j++) {
      const c = cps[Math.max(0, Math.min(cps.length - 1, j + k - p))];
      d.push({ x: c.x, y: c.y });
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = j + k - p;
        const den = knots[i + p - r + 1] - knots[i];
        const a = den > 1e-12 ? (t - knots[i]) / den : 0;
        d[j] = { x: (1 - a) * d[j - 1].x + a * d[j].x, y: (1 - a) * d[j - 1].y + a * d[j].y };
      }
    }
    return d[p];
  };
  const out: Pt[] = [];
  const n = 36;
  for (let i = 0; i <= n; i++) out.push(at(t0 + ((t1 - t0) * i) / n));
  return out;
}

/** One boundary edge -> points in the HATCH's own coordinates. */
function hatchEdgePoints(edge: any): Pt[] {
  const kind = Number(edge?.type) || 0;
  const start = edge?.start, end = edge?.end;
  if (kind === 2 && edge.center && Number(edge.radius) > 0) {
    const a1 = Number(edge.startAngle) || 0, a2 = Number(edge.endAngle) || 0;
    const pts = arcPoints(edge.center, Number(edge.radius), a1, a2);
    if (edge.isCCW === 0 || edge.isCCW === false) pts.reverse();
    return pts;
  }
  if (kind === 3 && edge.center && edge.end) {
    const major = edge.end;
    const len = Math.hypot(Number(major.x) || 0, Number(major.y) || 0);
    if (len > 1e-9) {
      const ratio = Number(edge.lengthOfMinorAxis) > 0 ? Number(edge.lengthOfMinorAxis) / len : 1;
      const a1 = Number(edge.startAngle) || 0, a2 = Number(edge.endAngle) || 0;
      return ellipsePoints(edge.center, major, ratio, a1, a2, ID);
    }
  }
  if (kind === 4) {
    const pts = splineSample(edge);
    if (pts.length >= 2) return pts;
  }
  if (start && end) return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
  return [];
}

/** One HATCH boundary path -> a closed polygon (its curve edges sampled). */
function hatchPathPoints(path: any): Pt[] {
  const pts: Pt[] = [];
  const add = (p: Pt): void => {
    if (!p) return;
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) return;
    pts.push({ x: p.x, y: p.y });
  };
  const poly = path?.polyline;
  if (poly?.points?.length) {
    const vs: any[] = poly.points;
    const closed = !!poly.isClosed;
    for (let i = 0; i < vs.length; i++) {
      if (i === vs.length - 1 && !closed) { add(vs[i]); break; }
      const a = { x: Number(vs[i].x) || 0, y: Number(vs[i].y) || 0 };
      const b = { x: Number(vs[(i + 1) % vs.length].x) || 0, y: Number(vs[(i + 1) % vs.length].y) || 0 };
      const seg = bulgePoints(a, b, Number(vs[i].bulge) || 0);
      for (let k = 0; k < seg.length - 1; k++) add(seg[k]);
    }
  } else {
    for (const edge of path?.edges || []) for (const p of hatchEdgePoints(edge)) add(p);
  }
  const first = pts[0], last = pts[pts.length - 1];
  if (first && last && pts.length > 2 && Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) pts.pop();
  return pts;
}

/* Pattern definition lines -> world-space cut segments. Every family is drawn as parallel
 * lines at the definition's angle, spaced by the (already pattern-scaled) offset, and cut
 * against all boundary loops with the even-odd rule so islands stay open. */
function hatchPatternSegments(defs: any[], loops: Pt[][], m: Mat): Pt[][] {
  const out: Pt[][] = [];
  const rings = loops.filter((l) => l.length >= 3);
  if (!rings.length) return out;
  let bx1 = Infinity, by1 = Infinity, bx2 = -Infinity, by2 = -Infinity;
  for (const loop of rings) {
    for (const p of loop) {
      if (p.x < bx1) bx1 = p.x; if (p.x > bx2) bx2 = p.x;
      if (p.y < by1) by1 = p.y; if (p.y > by2) by2 = p.y;
    }
  }
  const corners = [{ x: bx1, y: by1 }, { x: bx2, y: by1 }, { x: bx2, y: by2 }, { x: bx1, y: by2 }];
  const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;
  for (const def of defs) {
    const ang = Number(def?.angle) || 0;
    const base = def?.base || { x: 0, y: 0 };
    const off = def?.offset || { x: 0, y: 0 };
    if (!Number(off.x) && !Number(off.y)) continue;
    const o = apply(m, base);
    const along = apply(m, { x: base.x + Math.cos(ang), y: base.y + Math.sin(ang) });
    const across = apply(m, { x: base.x + Number(off.x), y: base.y + Number(off.y) });
    const dl = Math.hypot(along.x - o.x, along.y - o.y);
    const spacing = Math.hypot(across.x - o.x, across.y - o.y);
    if (!(dl > 1e-9) || !(spacing > 1e-9)) continue;
    const d = { x: (along.x - o.x) / dl, y: (along.y - o.y) / dl };
    const step = { x: across.x - o.x, y: across.y - o.y };
    let k0 = Infinity, k1 = -Infinity;
    for (const c of corners) {
      const v = ((c.x - o.x) * step.x + (c.y - o.y) * step.y) / (spacing * spacing);
      if (v < k0) k0 = v; if (v > k1) k1 = v;
    }
    k0 = Math.max(-20000, Math.floor(k0) - 1);
    k1 = Math.min(20000, Math.ceil(k1) + 1);
    if (!isFinite(k0) || !isFinite(k1) || k1 < k0 || k1 - k0 > 20000) continue;
    for (let k = k0; k <= k1; k++) {
      const q = { x: o.x + step.x * k, y: o.y + step.y * k };
      const hits: number[] = [];
      for (const loop of rings) {
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i], b = loop[(i + 1) % loop.length];
          const ex = b.x - a.x, ey = b.y - a.y;
          const den = cross(d.x, d.y, ex, ey);
          if (Math.abs(den) < 1e-12) continue;
          const qax = q.x - a.x, qay = q.y - a.y;
          const t = -cross(qax, qay, ex, ey) / den;
          const u = cross(qax, qay, d.x, d.y) / cross(ex, ey, d.x, d.y);
          if (u < -1e-9 || u > 1 + 1e-9) continue;
          hits.push(t);
        }
      }
      if (hits.length < 2) continue;
      hits.sort((x, y) => x - y);
      for (let i = 0; i + 1 < hits.length; i += 2) {
        const t0 = hits[i], t1 = hits[i + 1];
        if (!(t1 - t0 > 1e-6)) continue;
        out.push([{ x: q.x + d.x * t0, y: q.y + d.y * t0 }, { x: q.x + d.x * t1, y: q.y + d.y * t1 }]);
        if (out.length > 20000) return out;
      }
    }
  }
  return out;
}

export function mapDatabase(db: any, fileName: string, _convStats: any = null, startedAt: number = Date.now(), opts: ConvertOptions = {}): { doc: ConvertedDoc; stats: ConvertStats; pictures?: Map<string, OlePicture> } {
  const t0 = startedAt;
  /* The chosen face: null keeps the drawing's own styles, otherwise the outline font that
   * replaces every stroke-font run. Legacy scheme names map onto their file. */
  const rawMode = opts.fontMode && opts.fontMode !== 'auto' ? String(opts.fontMode) : '';
  const fontMode = rawMode === 'fangsong' ? 'simfang.ttf'
    : rawMode === 'simsun' ? 'simsunb.ttf'
    : rawMode || null;

  const layers: Layer[] = [];
  const seen = new Set<string>();
  for (const l of (db.tables?.LAYER?.entries || []) as any[]) {
    const name = String(l.name || '0');
    if (seen.has(name)) continue;
    seen.add(name);
    layers.push({ name, color: layerColor(l), visible: !(l.off || l.frozen), locked: !!l.locked });
  }
  if (!seen.has('0')) layers.unshift({ name: '0', color: '#f2f5fa', visible: true, locked: false });
  /* BYLAYER ink on the light theme follows the layer, so the layer's paper colour has to
   * be resolved once for the entities that carry no colour of their own. */
  const layerInk = new Map<string, string>();
  for (const l of layers) { const ink = paperInk(l.color); if (ink) layerInk.set(l.name, ink); }

  const styleEntries = (db.tables?.STYLE?.entries || []) as any[];
  const styles = new Map<string, any>();
  for (const st of styleEntries) styles.set(String(st.name || '').toUpperCase(), st);
  const standardStyle = styles.get('STANDARD');
  const defaultFont = String(standardStyle?.font || 'simfang.ttf');

  const blocks = new Map<string, any>();
  for (const b of (db.tables?.BLOCK_RECORD?.entries || []) as any[]) blocks.set(String(b.name), b);

  let out: ConvertedEntity[] = [];
  let clipRect: { x1: number; y1: number; x2: number; y2: number } | null = null;
  let inDimBlock = false;
  let dimBlockNote = false;
  const byType: Record<string, number> = {};
  let skipped = 0;
  let tableCount = 0;
  let oleCount = 0;
  let idn = 0;
  /* pictures lifted out of OLE2FRAME objects, keyed by the OLE handle */
  const pictures = new Map<string, { data: Buffer; mime: string }>();
  /* A pasted Excel range can go stale: the drafter then types the corrected value straight
   * onto the sheet, inside the table's frame. Those runs are corrections of the picture, so
   * they replace the workbook's value in that cell instead of being drawn over it (which
   * left the old number and the new one overlapping into an unreadable smear). Filled in
   * once the model space is known, before it is walked. */
  type TableOverlay = { x: number; y: number; text: string };
  const tableOverlays = new Set<string>();            /* handles of the correction runs */
  const tableOverlayByFrame = new Map<string, TableOverlay[]>();
  /* Inserted tables (ACAD_TABLE) met while walking. They are expanded after the model space
   * is known, because the sheet a table belongs to and its docking position come from the
   * frame rectangles, not from the entity. */
  const pendingTables: { e: any; m: Mat; layer: string; depth: number }[] = [];

  const push = (e: Ent, layer: string, color: string | null, extra?: { hatch?: boolean }): void => {
    const theme = e.type === 'text' && dimBlockNote ? '#00ff2a' : creoThemeColor(layer || '0', color);
    const item = { id: `d${++idn}`, layer: layer || '0', color: theme, ...e } as ConvertedEntity;
    /* Creo View's paper ink for the light theme: white line work becomes black, the
     * primaries keep their exact RGB (see palette.paperInk). */
    const paper = paperInk(theme ?? layerInk.get(layer || '0') ?? null);
    if (paper) item.paperColor = paper;
    if (extra?.hatch) item.hatch = true;
    if (clipRect) item.clip = { ...clipRect };
    out.push(item);
  };

  /* One text run -> one HiCAD text entity. Shared by TEXT, MTEXT lines and
   * block attribute values (ATTRIB), so all of them resolve fonts the same way. */
  /* DWG justification codes: horizontal 0 left, 1 centre, 2 right, 3 aligned, 4 middle,
   * 5 fit; vertical 0 baseline, 1 bottom, 2 middle, 3 top. For a justified run the
   * alignment point is the one stored in the second alignment point, and the glyphs
   * must be placed relative to it. */
  const pushText = (rawText: string, p: Pt, h: number, rot: number, styleName: string, widthFactor: number, layer: string, color: string | null, justify?: { h?: number; v?: number; width?: number }): boolean => {
    let text = String(rawText ?? '');
    if (!text.trim()) return false;
    if (text.trim() !== text) text = text.trim();
    const style = styles.get(String(styleName || '').toUpperCase()) || standardStyle;
    let fontFile = String(style?.font || defaultFont);
    /* A text style set in the GDT symbol face stores %%c / %%p as the letter whose glyph the
     * symbol font carries for it: 'n' is the diameter sign and 'P' is the ± tolerance pair, which
     * is why a tolerance label read "P 0.1" instead of "±0.1". The letters are translated back to
     * the characters they stand for and drawn with the sheet's own face, so they sit on the
     * baseline like the digits beside them. Any other text in that style keeps its letters. */
    if (/^gdt(\.shx)?$/i.test(fontFile)) {
      text = text.replace(/`/g, 'P');
      if (text === 'n') text = 'Ø';
      else if (text === 'P') text = '±';
      /* a translated symbol is drawn by the sheet's ordinary face, not by the symbol font */
      if (text === 'Ø' || text === '±') fontFile = String(standardStyle?.font || defaultFont);
    }
    const bigFile = String(style?.bigFont || '');
    const styleWidth = Number(style?.widthFactor) || 1;
    /* Entity width factor wins when it carries a real value; otherwise the style's
     * width factor applies. Never multiply them - an entity copied its style width
     * would otherwise be squeezed twice. */
    const entWidth = Number.isFinite(widthFactor) && widthFactor > 0.01 ? widthFactor : 1;
    const wf = Math.max(0.05, Math.min(10, entWidth !== 1 ? entWidth : styleWidth));
    const hh = Math.max(0.2, h);
    const unicodeGdt = /[\u2300\u2312\u2313\u2316\u232D\u23E4\u23E5\u2B20-\u2B2D\u25CE]/.test(text);
    const gdt = /^gdt(\.shx)?$/i.test(fontFile);
    /* AutoCAD stores "txt" for txt.shx, so anything without a TTF extension is a
     * stroke font; a big font (gbcbig/hzdx/...) also implies the SHX path. */
    const isShx = !/\.(ttf|otf|ttc)$/i.test(fontFile) || /\.shx$/i.test(bigFile);
    /* Han runs and ASCII runs are drawn with different faces below, so the split is decided once */
    const cjkRun = /[\u3400-\u9fff]/.test(text);
    /* AutoCAD's text height is the height of a capital letter (the cap line), not the font's em:
     * a run set to 3 mm draws capitals 3 mm tall, which is a font size of about 4 mm. Drawing it at
     * an em of 3 mm (what this viewer used to do) makes every label ~28% smaller than the reference
     * viewer's - the gap a user sees side by side. The factors are a touch gentler than a face's
     * nominal cap/ink ratio so a run on a tight line pitch still clears the line above it. */
    const emH = hh / (cjkRun ? 0.88 : 0.75);
    /* Uniform-TTF schemes replace the drafting stroke fonts (SHX) and the screen fonts
     * that only came along with an embedded WMF/OLE table (微软雅黑 etc.) with the
     * chosen face. A style that already names a drafting CJK face (仿宋/宋体/黑体/楷体)
     * keeps it, so a drawing like the 瞄具 sheet set renders exactly as before while a
     * sheet whose styles were rewritten when drawings were pasted together still looks
     * like its source. Position, height and width factor are untouched. */
    const keepFace = /sim(sun|hei|kai)|simfang|fangso|gdt|宋|黑|楷|仿/i.test(fontFile);
    /* A chosen stroke font (工程字 gbenor.shx, 单线体 txt.shx, ...) is drawn with HiCAD's
     * own SHX renderer for every run, paired with its usual big font, so the whole sheet
     * is written in that drafting face - the common 工程字 / 3 mm case. A chosen outline
     * font replaces the strokes as before. */
    const forcedShx = !!fontMode && /\.shx$/i.test(fontMode);
    const swapped = fontMode && !forcedShx && (isShx || !keepFace) ? fontMode : fontFile;
    /* 'creo' is Creo View's own face pairing for one of these drawings: its drafting pen
     * (gbenor.shx) for Latin and gbcbig.shx for CJK, whatever face the DWG style names.
     * A Creo sheet is laid out for exactly that pair, and a filled 仿宋 substitute reads far
     * thinner at the same height, so this is the setting that reproduces the reference
     * screenshots. */
    const creoPair = fontMode === 'creo';
    const strokes = creoPair || forcedShx
      ? shxTextStrokes(text, hh, creoPair ? CREO_TEXT_FONT : (fontMode as string),
        shxBigFont(creoPair ? CREO_TEXT_FONT : (fontMode as string)), wf)
      /* Creo View draws a drawing's ASCII runs - dimension values, part numbers, the title-block
       * labels - with its own single-stroke lettering face (fonts/chinese_cn/ascii.fnt), while the
       * Han runs come from 微软雅黑. A pure-ASCII run therefore takes the ISO lettering stroke face
       * on a sheet whose style only names a filled TTF, which is what makes the numbers read like
       * the reference viewer's instead of a thin 仿宋 digit. */
      /* Only the drawing's own stroke style uses the lettering path; a filled-face sheet keeps its
       * face, which is the typeface the drafter chose and what "图纸原样" shows. */
      : (!fontMode && isShx ? shxTextStrokes(text, hh, fontFile, bigFile, wf) : null);
    /* The lettering face has its own advances; the drawing's anchors were placed for the width of
     * the face the style names. Stretch the substituted strokes onto that width (within a sane
     * range) so a tolerance label's pieces - "34.96", "±", "0.1" are three separate runs - keep the
     * spacing the drafter saw instead of opening a gap on each side of the ± sign. */
    if (strokes && !isShx) {
      const want = outlineTextWidth(text, swapped, emH * wf);
      const box = strokeBox(strokes);
      const have = box ? box.x1 - box.x0 : 0;
      if (want && have > 0.01) {
        const k = Math.max(0.7, Math.min(1.4, want / have));
        if (Math.abs(k - 1) > 0.02) for (const poly of strokes) for (const pt of poly) pt.x *= k;
      }
    }
    /* A stroke font is what the drawing was laid out with: its glyph box is the space
     * the sheet reserves for this run. When a TTF is substituted, hand that box to the
     * viewer (fit below) so it can scale/position the substitute glyphs onto exactly
     * the same rectangle - otherwise 仿宋 runs come out ~35% wider and ~30% taller than
     * the 工程字 they replace and collide with the title-block rules. Runs whose SHX
     * font is not installed borrow the metrics of a comparable one. */
    let fit: { x0: number; x1: number; y0: number; y1: number } | undefined;
    if (isShx && !gdt && !unicodeGdt) {
      let ref = strokes || shxTextStrokes(text, hh, fontFile, bigFile, wf);
      if (!ref) {
        const mainStand = metricStandIn(fontFile);
        const bigStand = bigFile ? metricStandIn(bigFile) : null;
        if (mainStand || bigStand) ref = shxTextStrokes(text, hh, mainStand || fontFile, bigStand || bigFile, wf);
      }
      if (ref && ref.length) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const poly of ref) for (const q of poly) {
          if (q.x < x0) x0 = q.x;
          if (q.x > x1) x1 = q.x;
          if (q.y < y0) y0 = q.y;
          if (q.y > y1) y1 = q.y;
        }
        if (x1 - x0 > 0.01 && y1 - y0 > 0.01) fit = { x0, x1, y0, y1 };
      }
    }
    /* The drawing's own face is what this viewer shows by default - a 仿宋 sheet reads as 仿宋,
     * a 宋体 sheet as 宋体, which is what "图纸原样" promises. The Creo View look (微软雅黑 for Han,
     * lettering strokes for ASCII) stays available through the font dropdown's "CreoView 字体", but
     * it must not silently replace the sheet's own typeface. */
    const family = gdt ? "'CreoSymbol','CreoGDT','SimSun','宋体',sans-serif"
      : unicodeGdt ? "'CreoGDT','CreoSymbol','SimSun','宋体',sans-serif"
        : ttfFamily(swapped);
    /* Move the glyph outline onto the alignment point. Doing it here rather than in the
     * renderer keeps strokes, the substitute placeholder box and hit-testing in step;
     * runs whose glyphs could not be measured fall back to canvas text alignment. */
    let align: { h: number; v: number } | undefined;
    if (justify && (justify.h || justify.v)) {
      const box = fit ? { ...fit } : strokeBox(strokes);
      if (box) {
        let sc = 1;
        if ((justify.h === 3 || justify.h === 5) && justify.width && justify.width > 0.01) {
          const bw = box.x1 - box.x0;
          if (bw > 0.01) sc = justify.width / bw;
        }
        if (sc !== 1) {
          box.x0 *= sc; box.x1 *= sc;
          if (strokes) for (const poly of strokes) for (const q of poly) q.x *= sc;
          if (fit) { fit.x0 *= sc; fit.x1 *= sc; }
        }
        const v = justify.h === 4 ? 2 : (justify.v || 0);
        const dx = justify.h === 1 || justify.h === 2 || justify.h === 3 || justify.h === 4 || justify.h === 5
          ? (justify.h === 2 ? -box.x1 : -(box.x0 + box.x1) / 2)
          : 0;
        const dy = v === 1 ? -box.y0 : v === 2 ? -(box.y0 + box.y1) / 2 : v === 3 ? -box.y1 : 0;
        if (dx || dy) {
          if (strokes) for (const poly of strokes) for (const q of poly) { q.x += dx; q.y += dy; }
          if (fit) { fit.x0 += dx; fit.x1 += dx; fit.y0 += dy; fit.y1 += dy; }
        }
      } else {
        /* Aligned (3) and Fit (5) runs are anchored on the midpoint of their two alignment
         * points, so the renderer has to draw them centred there. Passing 3/5 through
         * (which canvas/PDFKit do not know) left such a run hanging off its anchor - the
         * title block's 设计时间 then ran into the 名称 label. */
        const centred = justify.h === 3 || justify.h === 4 || justify.h === 5;
        align = { h: centred ? 1 : (justify.h || 0), v: justify.h === 4 ? 2 : (justify.v || 0) };
      }
    }
    /* The width this run is allowed to occupy, in drawing units. Two sources:
     *  - the DWG states it: a justified TEXT run (aligned/fit), an MTEXT box, a table cell;
     *  - the face the drawing names is installed here, so the run is measured with it: "this
     *    string is 37.4 mm wide in 宋体" is exactly the space the drafter saw, and a substitute
     *    face that sets it wider is compressed back onto it instead of running over the next
     *    cell's rule.
     * Nothing is claimed when neither is known - a guessed clamp would clip a run that fits. */
    let clampW = justify?.width && justify.width > 0.01 ? justify.width : undefined;
    if (!clampW && !fit && !strokes) {
      const measured = outlineTextWidth(text, swapped, emH * wf);
      if (measured && measured > 0.01) clampW = measured;
    }
    push({
      type: 'text', p, text, h: hh, rot,
      /* The drawing's width factor applies to every run, not only the ones drawn from stroke
       * glyphs: a title-block cell whose text was set at 0.8 came out 25% too wide when the
       * substitute face drew it at 1.0, which is what pushed 设计时间 over the 名称 cell. */
      xScale: wf !== 1 ? wf : undefined,
      ...(clampW ? { maxW: clampW } : {}),
      fontFamily: family,
      /* a forced stroke font is what the run was drawn with, so report that name */
      fontFile: gdt || unicodeGdt ? '' : (creoPair ? CREO_TEXT_FONT : forcedShx ? (fontMode as string) : swapped),
      strokes: strokes || undefined,
      fit,
      align,
      /* A run whose style already names a TrueType face is drawn at font size = text
       * height, the way AutoCAD does; the viewer would otherwise scale its ink up to the
       * full height and overflow the cell. */
      em: strokes || fit ? undefined : emH
    }, layer, color);
    return true;
  };

  const blockHasCjk = (ents: any[], depth = 0, seen = new Set<string>()): boolean => {
    if (depth > 5) return false;
    for (const ch of ents || []) {
      if ((ch.type === 'TEXT' || ch.type === 'MTEXT') && /[\u4e00-\u9fff]/.test(String(ch.text ?? ch.textString ?? ''))) return true;
      if (ch.type === 'INSERT' && ch.name && !seen.has(String(ch.name))) {
        seen.add(String(ch.name));
        const sub = blocks.get(String(ch.name));
        if (sub && blockHasCjk(sub.entities || [], depth + 1, seen)) return true;
      }
    }
    return false;
  };

  const walk = (e: any, m: Mat, depth: number, stack: Set<string>, ctxLayer?: string, ctxColor?: string | null): void => {
    byType[e.type] = (byType[e.type] || 0) + 1;
    if (e.isVisible === false) return;
    const layer = String(e.layer || '0') === '0' && ctxLayer ? ctxLayer : String(e.layer || '0');
    const color = e.colorIndex === 0 && ctxColor ? ctxColor : (e.colorIndex && e.colorIndex > 0 && e.colorIndex < 256 ? aci(e.colorIndex) : null);
    /* An entity with an extrusion normal (210 group code) stores its geometry in OCS, not
     * world coordinates - a mirrored arc (normal 0,0,-1) is the common case, and ignoring
     * the normal flips it. Folding the OCS->world affine into the block matrix here covers
     * every entity kind below at once; the +Z normal (by far the most) is the identity. */
    const em = ocsMatrix(e.extrusionDirection || e.extrusion);
    if (em) m = mul(m, em);
    const sc = matrixScale(m);
    switch (e.type) {
      case 'LINE':
        push({ type: 'line', p1: apply(m, e.startPoint), p2: apply(m, e.endPoint) }, layer, color);
        return;
      case 'CIRCLE':
        push({ type: 'circle', c: apply(m, e.center), r: Math.abs(e.radius * sc) }, layer, color);
        return;
      case 'ARC': {
        const pts = arcPoints(e.center, e.radius, e.startAngle, e.endAngle).map((p) => apply(m, p));
        /* The renderer's arc fast path reconstructs the arc from centre/radius/angles in
         * world space, so the metadata may only be attached when the world image of this
         * arc really is a circular arc. That holds only when the local 2x2 (with the OCS
         * affine folded in) is a similarity: uniform scale plus rotation. A mirrored block
         * (negative determinant) sweeps the arc the other way, a non-uniform scale turns
         * the circle into an ellipse, and either way the reconstructed arc would bulge the
         * wrong way or the wrong shape - those ship without metadata and are drawn from the
         * (always exact) sampled points. */
        const [ma, mb, mc, md] = m;
        const det = ma * md - mb * mc;
        const sqA = ma * ma + mb * mb, sqC = mc * mc + md * md;
        const dot = ma * mc + mb * md;
        const uniform = Math.abs(sqA - sqC) <= 1e-9 * Math.max(sqA, sqC) && Math.abs(dot) <= 1e-9 * Math.sqrt(sqA * sqC);
        const arc = det > 0 && uniform
          ? { c: apply(m, e.center), r: Math.abs(e.radius * matrixScale(m)), a1: e.startAngle + matrixAngle(m), a2: e.endAngle + matrixAngle(m) }
          : undefined;
        push({ type: 'polyline', pts, closed: false, arc }, layer, color);
        return;
      }
      case 'LWPOLYLINE': {
        const vs: any[] = e.vertices || [];
        const isClosed = polylineClosed(e);
        const pts: Pt[] = [];
        for (let i = 0; i < vs.length; i++) {
          const a = { x: vs[i].x, y: vs[i].y };
          const b = vs[(i + 1) % vs.length];
          if (i === vs.length - 1 && !isClosed) { pts.push(apply(m, a)); break; }
          const seg = bulgePoints(a, { x: b.x, y: b.y }, vs[i].bulge || 0);
          for (let k = 0; k < seg.length - (i === vs.length - 1 ? 0 : 1); k++) pts.push(apply(m, seg[k]));
        }
        if (pts.length >= 2) push({ type: 'polyline', pts, closed: isClosed }, layer, color);
        return;
      }
      case 'POLYLINE2D': case 'POLYLINE3D': case 'POLYLINE': {
        const vs: any[] = e.vertices || [];
        if (!vs.length) { skipped++; return; }
        const pts: Pt[] = [];
        for (let i = 0; i < vs.length; i++) {
          const a = { x: vs[i].x, y: vs[i].y };
          const b = vs[(i + 1) % vs.length];
          if (i === vs.length - 1) { pts.push(apply(m, a)); break; }
          const seg = bulgePoints(a, { x: b.x, y: b.y }, vs[i].bulge || 0);
          for (let k = 0; k < seg.length - 1; k++) pts.push(apply(m, seg[k]));
        }
        push({ type: 'polyline', pts, closed: polylineClosed(e) }, layer, color);
        return;
      }
      case 'TEXT': case 'MTEXT': {
        const isMtext = e.type === 'MTEXT';
        const body = String(e.text ?? e.textString ?? '');
        if (!body) { skipped++; return; }
        /* Text the drafter wrote inside an embedded table is a correction of that table's
         * picture; the table draws it in the right cell instead, so it is not drawn twice. */
        if (e.handle != null && tableOverlays.has(String(e.handle))) return;
        const p = e.startPoint || e.insertionPoint || e.position || { x: 0, y: 0 };
        const h = (e.textHeight || e.height || 2.5) * sc;
        const hh = Math.max(0.2, h);
        const rot = (mtextDirRot(e) ?? (e.rotation || 0)) + matrixAngle(m);
        const local = apply(m, { x: p.x, y: p.y });
        if (!isMtext) {
          /* Justified text keeps its alignment point in the second alignment point;
           * startPoint is only valid for plain left/baseline text. h=3 (aligned) and
           * h=5 (fit) additionally stretch the run to the distance to that point. */
          const halign = Number(e.halign) || 0;
          const valign = Number(e.valign) || 0;
          let anchor = local;
          let targetWidth: number | undefined;
          const ep = e.endPoint || e.alignmentPoint;
          if ((halign || valign) && ep && Number.isFinite(ep.x)) {
            const eLocal = apply(m, { x: ep.x, y: ep.y });
            if (halign === 3 || halign === 5) {
              targetWidth = Math.hypot(eLocal.x - local.x, eLocal.y - local.y);
              anchor = { x: (local.x + eLocal.x) / 2, y: (local.y + eLocal.y) / 2 };
            } else {
              anchor = eLocal;
            }
          }
          if (!pushText(cleanText(body), anchor, hh, rot, String(e.styleName || ''), Number(e.xScale) || 1, layer, color, { h: halign, v: valign, width: targetWidth })) skipped++;
          return;
        }
        /* MTEXT: the insertion point is an attachment point (1..9 = 3x3 grid), not a
         * top-left corner. Lines step one line height along the run's own vertical axis,
         * which for a rotated run (vertical frame labels) is not the world Y axis. */
        const factor = Math.max(0.6, Math.min(5, (Number(e.lineSpacingFactor) || 1) * 1.66));
        /* The MTEXT box width: where a long run wraps, and the width every line is clamped to.
         * 0 (or missing) means "no box": the run keeps its own length. */
        const boxW = Number(e.width) > 0.05 ? Number(e.width) * Math.abs(sc) : 0;
        const rawLines = mtextLines(body);
        const lines = boxW > 0 ? rawLines.flatMap((l) => wrapToWidth(l, boxW, hh)) : rawLines;
        const att = Math.max(1, Math.min(9, Number(e.attachmentPoint) || 1));
        const col = (att - 1) % 3;                 /* 0 left, 1 centre, 2 right */
        const row = Math.floor((att - 1) / 3);     /* 0 top, 1 middle, 2 bottom */
        const lineCount = Math.max(1, lines.filter(Boolean).length);
        const blockH = hh + (lineCount - 1) * hh * factor;
        const drop = row === 1 ? blockH / 2 : row === 2 ? blockH : 0;
        const tilt = mtextDirRot(e) ?? (e.rotation || 0);
        const ct = Math.cos(tilt), st = Math.sin(tilt);
        let wrote = 0;
        lines.forEach((line, i) => {
          if (!line) return;
          /* Offset from the insertion point in the run's own frame, then turned upright.
           * `drop` lifts the top edge of the block to the insertion point for the middle
           * (1) and bottom (2) attachment rows; the first baseline then sits one text
           * height below that top edge, and a bottom-attached run leaves room for the
           * descenders. */
          const oy = drop - hh + (row === 2 ? hh * 0.2 : 0) - i * hh * factor;
          const q = apply(m, { x: p.x - oy * st, y: p.y + oy * ct });
          const jh = col === 1 ? 1 : col === 2 ? 2 : 0;
          if (pushText(line, q, hh, rot, String(e.styleName || ''), Number(e.xScale) || 1, layer, color, { h: jh, v: 0, ...(boxW > 0 ? { width: boxW } : {}) })) wrote++;
        });
        if (!wrote) skipped++;
        return;
      }
      case 'ELLIPSE': {
        const pts = ellipsePoints(e.center, e.majorAxisEndPoint, e.axisRatio || 1, e.startAngle || 0, e.endAngle || Math.PI * 2, m);
        if (pts.length >= 2) push({ type: 'polyline', pts, closed: false }, layer, color);
        return;
      }
      case 'SPLINE': {
        const cps: any[] = e.controlPoints || [];
        const knots: any[] = e.knots || [];
        const deg = Number(e.degree);
        /* With a proper knot vector the curve is evaluated with de Boor; without one, the
         * fit points (which the curve does run through) are the best available fallback. */
        const evalPts = (Array.isArray(cps) && cps.length > 1 && Array.isArray(knots) && deg >= 1)
          ? splinePoints(deg, cps, knots, Array.isArray(e.weights) ? e.weights as number[] : null, Math.min(128, Math.max(24, cps.length * 4)))
          : null;
        const src = evalPts || ((e.fitPoints && e.fitPoints.length >= 2) ? e.fitPoints : null);
        if (!src || src.length < 2) { skipped++; return; }
        push({ type: 'polyline', pts: src.map((p: any) => apply(m, { x: p.x, y: p.y })), closed: false }, layer, color);
        return;
      }
      case 'LEADER': {
        const vs: any[] = e.vertices || [];
        if (vs.length < 2) { skipped++; return; }
        push({ type: 'polyline', pts: vs.map((p: any) => apply(m, { x: p.x, y: p.y })), closed: false }, layer, color);
        return;
      }
      case 'DIMENSION': {
        const br = e.name ? blocks.get(String(e.name)) : null;
        if (br && depth < 8) {
          const local = matrixFromBlockBase(br.basePoint || { x: 0, y: 0, z: 0 });
          const prevDim = inDimBlock, prevNote = dimBlockNote;
          inDimBlock = true;
          dimBlockNote = blockHasCjk(br.entities || []);
          for (const child of br.entities || []) walk(child, mul(m, local), depth + 1, stack, layer, color);
          inDimBlock = prevDim;
          dimBlockNote = prevNote;
          return;
        }
        const a = e.definitionPoint, b = e.textPoint;
        if (a && b) {
          push({ type: 'line', p1: apply(m, a), p2: apply(m, b) }, layer, color);
          if (e.text) pushText(cleanText(String(e.text)), apply(m, { x: b.x, y: b.y }), Math.max(0.5, (e.textHeight || 2.5) * sc), (e.textRotation || 0) + matrixAngle(m), String(e.styleName || ''), Number(e.xScale) || 1, layer, color);
          else skipped++;
        } else skipped++;
        return;
      }
      case 'INSERT': {
        const br = e.name ? blocks.get(String(e.name)) : null;
        if (!br || depth >= 8 || stack.has(String(e.name))) { skipped++; return; }
        const base = br.basePoint || { x: 0, y: 0, z: 0 };
        const ins = mul(m, mul(translate(e.insertionPoint?.x || 0, e.insertionPoint?.y || 0), mul(rot(e.rotation || 0), mul(scale(e.xScale || 1, e.yScale || 1), translate(-base.x, -base.y)))));
        const rows = Math.max(1, Math.min(50, e.rowCount || 1));
        const cols = Math.max(1, Math.min(50, e.columnCount || 1));
        const nextStack = new Set(stack); nextStack.add(String(e.name));
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const cell = mul(ins, translate(c * (e.columnSpacing || 0), r * (e.rowSpacing || 0)));
            for (const child of br.entities || []) walk(child, cell, depth + 1, nextStack, layer, color);
          }
        }
        /* Attribute values (title block fields) live on the INSERT itself and are
         * already stored in parent/world coordinates by the DWG reader. */
        for (const attr of e.attribs || []) {
          if (!attr || attr.isVisible === false) continue;
          const t = attr.text || {};
          const value = String(t.text ?? attr.textString ?? '');
          if (!value.trim()) continue;
          const ap = t.startPoint || attr.startPoint || attr.alignmentPoint;
          if (!ap) continue;
          let styleName = String(t.styleName || '');
          if (!styleName) {
            for (const def of br.entities || []) {
              if (def.type === 'ATTDEF' && String(def.tag || '') === String(attr.tag || '')) { styleName = String(def.styleName || ''); break; }
            }
          }
          const h = (t.textHeight || t.height || 2.5) * sc;
          /* An attribute value can be justified too. Aligned (3) and Fit (5) runs are
           * stretched between the attribute's start point and its alignment point and read
           * as centred on the midpoint - anchoring them on the end point instead put the
           * title block's 设计时间 over the neighbouring 名称 cell. */
          const aH = Number(t.halign ?? attr.halign) || 0;
          const aV = Number(t.valign ?? attr.valign) || 0;
          let anchor: Pt;
          let targetWidth: number | undefined;
          if (aH === 3 || aH === 5) {
            const startPt = t.startPoint || attr.startPoint || ap;
            const endPt = t.endPoint || attr.endPoint || ap;
            const sLocal = apply(m, { x: startPt.x, y: startPt.y });
            const eLocal = apply(m, { x: endPt.x, y: endPt.y });
            targetWidth = Math.hypot(eLocal.x - sLocal.x, eLocal.y - sLocal.y);
            anchor = { x: (sLocal.x + eLocal.x) / 2, y: (sLocal.y + eLocal.y) / 2 };
          } else if (aH || aV) {
            const ept = t.endPoint || attr.endPoint || ap;
            anchor = apply(m, { x: ept.x, y: ept.y });
          } else {
            anchor = apply(m, { x: ap.x, y: ap.y });
          }
          pushText(cleanText(value), anchor, h, (t.rotation || 0) + matrixAngle(m), styleName, Number(t.xScale) || 1, layer, color, { h: aH, v: aV, width: targetWidth });
        }
        return;
      }
      case 'HATCH': {
        const loops: Pt[][] = [];
        for (const p of e.boundaryPaths || []) {
          const pts = hatchPathPoints(p).map((p2) => apply(m, p2));
          if (pts.length >= 3) loops.push(pts);
        }
        if (!loops.length) { skipped++; return; }
        const defs: any[] = e.definitionLines || [];
        const solid = e.solidFill || String(e.patternName || '').toUpperCase() === 'SOLID';
        if (solid || !defs.length) {
          push({ type: 'polyline', pts: loops[0], closed: true, filled: true, holes: loops.slice(1) }, layer, color);
          return;
        }
        const segs = hatchPatternSegments(defs, loops, ID);
        if (!segs.length) { skipped++; return; }
        for (const pts of segs) push({ type: 'polyline', pts, closed: false }, layer, color, { hatch: true });
        return;
      }
      case 'SOLID': case 'TRACE': case '3DFACE': {
        const cs = [e.corner1 || e.points?.[0] || e.firstCorner, e.corner2 || e.points?.[1] || e.secondCorner, e.corner3 || e.points?.[2] || e.thirdCorner, e.corner4 || e.points?.[3] || e.fourthCorner];
        /* SOLID and TRACE (AcDbTrace) store their four corners in the DXF zig-zag order:
         * group 13/14/15/16 = lower-left, upper-left, lower-right, upper-right. The filled
         * quad walks 1 -> 2 -> 4 -> 3 (AutoCAD fills the triangles 1-2-4 and 1-3-4), and
         * when the 4th corner is absent or repeats the 3rd the entity is the triangle
         * 1-2-3. Connecting the corners in file order instead crossed the quad into a
         * bow-tie, whose even-odd fill loses a wing: the slanted bars of the HIKVISION
         * logo's "I"s (three SOLIDs) came out with their top half unfilled. A 3DFACE is
         * not a fill at all - its four vertices already form the natural ring 1-2-3-4. */
        const ring = e.type === '3DFACE' ? [cs[0], cs[1], cs[2], cs[3]] : [cs[0], cs[1], cs[3], cs[2]];
        /* drop absent corners and a 4th corner that repeats the 3rd (the triangle case) */
        const pts = ring.filter((p: any, i: number) => {
          if (!p) return false;
          const prev = ring[i - 1];
          return !(prev && prev.x === p.x && prev.y === p.y);
        });
        if (pts.length >= 3) push({ type: 'polyline', pts: pts.map((p: any) => apply(m, p)), closed: true, filled: true }, layer, color);
        else skipped++;
        return;
      }
      case 'POINT': {
        /* A POINT is a construction mark: AutoCAD draws it according to $PDMODE/$PDSIZE, and
         * the common settings (0 = a dot, 1 = nothing) put no cross on paper. Drawing two
         * crossing strokes for every point added "+" marks the source PDF never had, so the
         * entity is kept out of the page - the reader does not expose the two header variables
         * yet, and a dot that is right by luck is worse than no invented ink. */
        return;
      }
      /* Embedded pictures. An OLE2FRAME carries a pasted object (a Windows metafile or a
       * bitmap) inside the DWG, and an IMAGE points at a raster file; neither is vector
       * data we can draw, so their frame is outlined and labelled instead of silently
       * dropping the content. */
      case 'OLE2FRAME': case 'IMAGE': case 'WIPEOUT': {
        const lu = e.leftUpPoint || e.upperLeftCorner || (e.clipBoundary && e.clipBoundary[0]);
        const rd = e.rightDownPoint || e.lowerRightCorner || (e.clipBoundary && e.clipBoundary[1]);
        if (!lu || !rd) { skipped++; return; }
        const a = apply(m, { x: lu.x, y: lu.y });
        const b = apply(m, { x: rd.x, y: rd.y });
        const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
        const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
        if (x2 - x1 < 0.5 || y2 - y1 < 0.5) { skipped++; return; }
        const content = e.type === 'OLE2FRAME' ? oleObjectContent(e) : null;
        let picture = content && 'data' in content ? content : null;
        const table = content && 'table' in content ? content.table : null;
        /* A pasted Excel range is shown the way the other blocks on the sheet are shown: as a
         * picture stretched inside the object frame. Its own bitmap was never stored in the
         * DWG, so the sheet picture is drawn here and then travels the ordinary picture path
         * (viewer image and PDF image alike). */
        if (table) {
          const cellStyle = sheetTextStyle(styles, String(e.styleName || 'Standard').toUpperCase());
          const st = styles.get(cellStyle);
          const rendered = renderSheetTablePng(
            table, { x1, y1, x2, y2 },
            String(st?.font || defaultFont), String(st?.bigFont || ''),
            (tableOverlayByFrame.get(String(e.handle)) || []).map((o) => {
              const q = apply(m, { x: o.x, y: o.y });
              return { x: q.x, y: q.y, text: o.text };
            })
          );
          if (rendered) picture = { data: rendered.png, mime: 'image/png' };
        }
        const key = picture ? String(e.handle || `ole${oleCount}`) : '';
        if (picture && key) pictures.set(key, picture);
        /* The frame is the picture's clip box. A table picture fills it exactly, so nothing
         * else is drawn over it; an unknown object keeps the outlined placeholder. */
        push({ type: 'polyline', closed: true, placeholder: !picture, ole: picture ? key : undefined, pts: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }] }, layer, color);
        if (!picture) {
          const label = e.type === 'OLE2FRAME' ? 'OLE 图片（内嵌对象，暂不支持显示）' : '光栅图像（未内嵌，暂不支持显示）';
          const hh = Math.max(0.8, Math.min(4, (y2 - y1) * 0.12));
          pushText(label, { x: x1 + (x2 - x1) * 0.02, y: y1 + (y2 - y1) * 0.5 }, hh, matrixAngle(m), 'Standard', 1, layer, color);
        }
        oleCount++;
        return;
      }
      case 'ACAD_TABLE': {
        /* the block it draws is expanded later, once the sheet frames are known */
        tableCount++;
        pendingTables.push({ e, m, layer, depth });
        return;
      }
      default:
        skipped++;
    }
  };

  /* Model space only. LibreDWG's `db.entities` mixes model space, paper space and
   * block-definition entities and its `isInPaperSpace` flag is not populated, so
   * walking it draws the paper-space frame/title block on top of every model
   * sheet ("ghost" overlap). Use the *Model_Space block record instead. */
  const modelBr = blocks.get('*Model_Space');
  const paperHandles = new Set<string>();
  for (const b of (db.tables?.BLOCK_RECORD?.entries || []) as any[]) {
    if (/^\*Paper_Space/i.test(String(b.name)) && b.handle != null) paperHandles.add(String(b.handle));
  }
  const modelEntities: any[] = modelBr?.entities?.length
    ? modelBr.entities
    : ((db.entities || []) as any[]).filter((e: any) => !e.isInPaperSpace && !(e.ownerBlockRecordSoftId != null && paperHandles.has(String(e.ownerBlockRecordSoftId))));
  /* Collect the drafter's own corrections before walking: a text run standing inside the
   * frame of an OLE object that turned out to be a workbook is that table's corrected cell.
   * Only tables are considered - text over a pasted picture is left alone. */
  const tableFrameByHandle = new Map<string, { x1: number; y1: number; x2: number; y2: number }>();
  for (const e of modelEntities) {
    if (e.type !== 'OLE2FRAME' || e.handle == null) continue;
    const lu = e.leftUpPoint, rd = e.rightDownPoint;
    if (!lu || !rd) continue;
    if (!oleObjectContent(e)) continue;
    tableFrameByHandle.set(String(e.handle), {
      x1: Math.min(lu.x, rd.x), y1: Math.min(lu.y, rd.y),
      x2: Math.max(lu.x, rd.x), y2: Math.max(lu.y, rd.y)
    });
  }
  if (tableFrameByHandle.size) {
    for (const e of modelEntities) {
      if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
      const p = e.insertionPoint || e.position || e.startPoint;
      if (!p || !Number.isFinite(p.x)) continue;
      for (const [handle, box] of tableFrameByHandle) {
        if (p.x <= box.x1 || p.x >= box.x2 || p.y <= box.y1 || p.y >= box.y2) continue;
        const text = cleanText(String(e.text ?? e.textString ?? '')).trim();
        if (!text) continue;
        if (e.handle != null) tableOverlays.add(String(e.handle));
        const list = tableOverlayByFrame.get(handle) || [];
        list.push({ x: p.x, y: p.y, text });
        tableOverlayByFrame.set(handle, list);
        break;
      }
    }
  }

  for (const e of modelEntities) walk(e, ID, 0, new Set<string>());

  /* Inserted tables (ACAD_TABLE): draw the anonymous block that holds the grid and every
   * cell run. The block is complete even when the entity's own cell data is not decoded,
   * and the entity's insertion point comes back as (0,0) from these files - so each table
   * is docked into the fixed slot the importer's template reserves for it on its sheet.
   *
   * A drawing that was drafted (or converted) in paper space hands those tables over while
   * a LAYOUT is walked, long after model space has been walked and this pass has already
   * run - which is why the tables of such a sheet used to vanish. Docking is therefore
   * page-scoped: dockTables() is called once for model space and once for every layout page,
   * each time anchored on that page's own inner border. */
  type CropBox = { x1: number; y1: number; x2: number; y2: number };
  const dockTables = (tables: { e: any; m: Mat; layer: string; depth: number }[], areasIn: CropBox[]): void => {
    if (!tables.length) return;
    const blockNameByHandle = new Map<string, string>();
    for (const b of blocks.values()) {
      if (b?.handle != null) blockNameByHandle.set(String(b.handle).toUpperCase(), String(b.name));
    }
    const boxOfPoints = (pts: any[]): { x1: number; y1: number; x2: number; y2: number } | null => {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      const add = (p: any): void => {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
        x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x);
        y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y);
      };
      for (const p of pts) add(p);
      return Number.isFinite(x1) ? { x1, y1, x2, y2 } : null;
    };
    const tableBox = (ents: any[]): { x1: number; y1: number; x2: number; y2: number } | null => {
      const pts: any[] = [];
      for (const e of ents) {
        if (e.type === 'LINE') { pts.push(e.startPoint, e.endPoint); }
        else if (e.type === 'TEXT' || e.type === 'MTEXT') pts.push(e.startPoint || e.insertionPoint);
        else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') pts.push(...(e.vertices || []));
        else if (e.type === 'INSERT') pts.push(e.insertionPoint);
        else if ((e.type === 'CIRCLE' || e.type === 'ARC') && e.center) {
          const r = Number(e.radius) || 0;
          pts.push({ x: e.center.x - r, y: e.center.y - r }, { x: e.center.x + r, y: e.center.y + r });
        }
      }
      return boxOfPoints(pts);
    };
    /* Inner drawing area of each sheet: a framed model-space sheet keeps a 25 mm binding
     * margin on the left and 5 mm on the other sides, so its area is passed in already
     * shrunk. A page whose sheet could not be measured gets one synthetic area around
     * whatever was converted, so its tables are not dropped. */
    const areas = areasIn.length
      ? areasIn
      : (() => {
          const pts: any[] = [];
          for (const e of out) {
            if (e.type === 'line') pts.push(e.p1, e.p2);
            else if (e.type === 'polyline') pts.push(...e.pts);
            else if (e.type === 'text') pts.push(e.p);
            else if (e.type === 'circle') {
              pts.push({ x: e.c.x - e.r, y: e.c.y - e.r }, { x: e.c.x + e.r, y: e.c.y + e.r });
            }
          }
          const b = boxOfPoints(pts);
          return b ? [{ x1: b.x1 + 5, y1: b.y1 + 5, x2: b.x2 - 5, y2: b.y2 - 5 }] : [];
        })();
    /* Does a sheet already carry a drawing of its own? Only the unknown-kind fallback
     * below needs this: a wide unclassified table is then put in the free upper-right of a
     * drawn sheet, while the empty sheet that exists to carry a table uses its lower left.
     * Count geometry that lies wholly inside the inner border and in the lower-left half -
     * the frame's own border and title-block lines touch the border or sit bottom-right. */
    const drawnBox = (e: ConvertedEntity): { x1: number; y1: number; x2: number; y2: number } | null => {
      if (e.type === 'line') return { x1: Math.min(e.p1.x, e.p2.x), y1: Math.min(e.p1.y, e.p2.y), x2: Math.max(e.p1.x, e.p2.x), y2: Math.max(e.p1.y, e.p2.y) };
      if (e.type === 'circle') return { x1: e.c.x - e.r, y1: e.c.y - e.r, x2: e.c.x + e.r, y2: e.c.y + e.r };
      if (e.type === 'polyline') return boxOfPoints(e.pts);
      return { x1: e.p.x, y1: e.p.y, x2: e.p.x, y2: e.p.y };
    };
    const sheetHasDrawing = areas.map((area) => {
      const cx = (area.x1 + area.x2) / 2, cy = (area.y1 + area.y2) / 2;
      let hits = 0;
      for (const e of out) {
        const b = drawnBox(e);
        if (!b) continue;
        if (b.x1 < area.x1 - 0.5 || b.x2 > area.x2 + 0.5 || b.y1 < area.y1 - 0.5 || b.y2 > area.y2 + 0.5) continue;
        if ((b.x1 + b.x2) / 2 < cx && (b.y1 + b.y2) / 2 < cy) { hits++; if (hits > 20) break; }
      }
      return hits > 20;
    });
    /* Bottom edge of the note strip the frame draws under the upper-left corner (the
     * "RoHS现行有效版本" box). The tolerance table is docked 5 mm under it; when a frame has
     * no such strip, the table falls back to a fixed offset from the top border. */
    const noteBottom = areas.map((area) => {
      let low: number | null = null;
      for (const e of out) {
        if (e.type !== 'line' || Math.abs(e.p1.y - e.p2.y) > 0.01) continue;
        const y = e.p1.y;
        if (y <= area.y2 - 34 || y >= area.y2 - 1) continue;
        const x1 = Math.min(e.p1.x, e.p2.x), x2 = Math.max(e.p1.x, e.p2.x);
        if (x2 < area.x1 || x1 > area.x1 + 70) continue;
        if (low === null || y < low) low = y;
      }
      return low;
    });
    /* 1-based sheet number the importer wrote on the table (absent = first sheet) */
    const tablePage = (e: any): number => {
      for (const x of e.xdata || []) {
        if (String(x.appName || '').toUpperCase() !== 'FRAME_PAGE_INDEX') continue;
        const first = (x.value || []).find((v: any) => v.code === 1000 || v.code === 70 || v.code === 90);
        const n = parseInt(String(first?.value ?? ''), 10);
        if (Number.isFinite(n) && n > 0) return n;
      }
      return 1;
    };
    /* The drawn inner border is the only honest anchor these tables have left: with the
     * insertion point gone, a title block that is not placed against it hangs half outside
     * the frame (or ends up in the opposite corner). */
    const sheetBorder = detectSheetBorder(out);
    const sheetOf = (pi: number): { x1: number; y1: number; x2: number; y2: number } =>
      sheetBorder || areas[pi] || { x1: 0, y1: 0, x2: 0, y2: 0 };
    const pageOf = (e: any): number => Math.min(Math.max(1, tablePage(e)) - 1, Math.max(0, areas.length - 1));
    /* a table points at the anonymous block it draws through the field it calls a table
     * style; that block carries the grid plus every text run */
    const resolveTable = (e: any): { name?: string; body?: any[]; box: { x1: number; y1: number; x2: number; y2: number } | null } => {
      const name = blockNameByHandle.get(String(e.tableStyleId || e.blockRecordHandle || '').toUpperCase());
      const body = (name ? blocks.get(name) : null)?.entities as any[] | undefined;
      return { name, body, box: body && body.length ? tableBox(body) : null };
    };
    /* 标题栏 / 修改记录表 / 允许公差表 / 图号竖条：解码出来的单元格是空的，只能按块里的文字认 */
    const templateKind = (body: any[], w: number, h: number): '' | 'title' | 'revision' | 'tolerance' | 'strip' => {
      if (w > 0 && w <= 20 && h >= 25) return 'strip';
      const text = body.map((x) => String(x?.text ?? x?.textString ?? '')).join('\n').toUpperCase();
      const wide = w >= 120 && h >= 18;
      if (wide && /PART\s*NAME|PART\s*NO|DWG\s*NO|APPROVED|DESIGN|图样名称|图号/.test(text)) return 'title';
      if (wide && /修改记录|DESCRIPTION/.test(text)) return 'revision';
      /* 允许公差表 (基本尺寸/线性尺寸/轮廓尺寸...) and 形位公差表 (直线度/平面度/垂直度/
       * 对称度/圆跳动) are the shallow wide tables of this template; they are stacked in the
       * same corner, so all of them have to be recognised and kept in encounter order. */
      if (h <= 20 && w >= 60 && /基本尺寸|线性尺寸|轮廓尺寸|未注.*公差|直线度|平面度|垂直度|对称度|圆跳动|公差要求/.test(text)) return 'tolerance';
      /* A converter that writes the grid without any cell run leaves nothing to read: fall
       * back on the size the template gives each table (a 180x24 title block, a 180x30
       * revision list right above it, the wide shallow tolerance blocks) so the sheet still
       * gets its frame furniture instead of empty paper. */
      if (!text.trim()) {
        if (wide) return h <= 27 ? 'title' : 'revision';
        if (h <= 20 && w >= 100) return 'tolerance';
      }
      return '';
    };
    /* the importer writes its own table kinds into xdata; those keep the slots below */
    const hasImporterMeta = (e: any): boolean =>
      (e.xdata || []).some((x: any) => /^(IS_LIST_BLOCK|TOL_TABLE|TUBE_LABEL|WIRE_TABLE)$/.test(String(x.appName || '').toUpperCase()));
    /* the title block anchors the lower-right corner and the revision table sits on top of
     * it, so its height has to be known before the tables themselves are placed */
    const titleTop = new Map<number, number>();
    for (const { e } of tables) {
      const { body, box } = resolveTable(e);
      if (!box || templateKind(body || [], box.x2 - box.x1, box.y2 - box.y1) !== 'title') continue;
      titleTop.set(pageOf(e), sheetOf(pageOf(e)).y1 + (box.y2 - box.y1));
    }
    /* 线缆清单 prints in the free corner of the FIRST sheet: that corner is what the drawing
     * template reserves for it, and the page index the importer writes for it points at the
     * wire-table sheet on some drawings (two drawings of the same family carry 1 and 3 for
     * the very same table). The list is scaled down when it is taller than that corner, so it
     * never runs into the harness - a 25-row list in a 20-row template is 30 mm too tall. */
    const listFreeTop = ((): number => {
      const area = areas[0];
      if (!area) return 0;
      const mid = (area.x1 + area.x2) / 2;
      let top = area.y1;
      for (const e of out) {
        const b = drawnBox(e);
        if (!b) continue;
        /* the frame's own border and zone ticks sit on the area edge: only content strictly
         * inside the sheet can limit the free corner */
        if (b.x1 < area.x1 + 0.5 || b.x2 > area.x2 - 0.5 || b.y1 < area.y1 + 0.5 || b.y2 > area.y2 - 0.5) continue;
        if ((b.x1 + b.x2) / 2 <= mid) continue;
        if (b.y2 > top) top = b.y2;
      }
      return top;
    })();
    /* two docking cursors: bottom-left flow on an empty sheet, top-right flow on a drawn one */
    const dockSlots = new Map<string, { x: number; y: number }>();
    for (const { e, m, layer, depth } of tables) {
      const { name, body, box } = resolveTable(e);
      if (!box || !(box.x2 - box.x1 > 0.5) || !(box.y2 - box.y1 > 0.5)) { skipped++; continue; }
      /* A table block that carries no text at all (some converters write the grid only)
       * cannot be classified by its cells; the size-based fallback in templateKind still
       * recognises the frame furniture, and what is left unclassified is dropped rather
       * than dropped into a guessed slot on top of the drawing. */
      const hasText = (body || []).some((x: any) => (x.type === 'TEXT' || x.type === 'MTEXT')
        && String(x.text ?? x.textString ?? '').trim() !== '');
      const w = box.x2 - box.x1, h = box.y2 - box.y1;
      if (!hasText && !hasImporterMeta(e) && !templateKind(body || [], w, h)) { skipped++; continue; }
      let mat: Mat = m;
      /* a table nested in a block has no sheet of its own to dock against; the block's
       * coordinate system is the only anchor that is actually recorded */
      if (depth === 0) {
        const pi = pageOf(e);
        const area = areas[pi];
        if (!area) { skipped++; continue; }
        const sheet = sheetOf(pi);
        const kind = hasImporterMeta(e) ? '' : templateKind(body || [], w, h);
        if (kind === 'title') {
          /* 标题栏: bottom-right corner, flush with the inner border (the logo insert that
           * belongs to the block is already drawn at its own place inside this rectangle) */
          mat = mul(m, translate(sheet.x2 - box.x2, sheet.y1 - box.y1));
        } else if (kind === 'revision') {
          /* 修改记录表: directly on top of the title block, same right edge */
          mat = mul(m, translate(sheet.x2 - box.x2, (titleTop.get(pi) ?? sheet.y1) - box.y1));
        } else if (kind === 'tolerance') {
          /* 允许公差表 / 形位公差表: flush with the upper-left corner of the inner border,
           * and a second table of the family directly under the first - that is the slot
           * the template reserves above the drawing. Docking it to the lower left (where
           * the 套管标签表 goes) left the upper-left corner blank, which is the corner the
           * sheet's tolerance block is read from. */
          const key = `tol:${pi}`;
          const cur = dockSlots.get(key) ?? { x: sheet.x1, y: sheet.y2 };
          mat = mul(m, translate(cur.x - box.x1, cur.y - box.y2));
          dockSlots.set(key, { x: cur.x, y: cur.y - h });
        } else if (kind === 'strip') {
          /* 图号竖条: written bottom-up in the binding margin, next to the zone strip */
          mat = mul(m, translate(sheet.x1 - 15 - box.x1, sheet.y1 + 22 - box.y1));
        } else {
          /* The importer's template gives every table a fixed slot on the sheet. The slots
           * below are measured off the CAD tool's own output for these harness drawings:
           *   允许公差      upper left, 5 mm under the RoHS/standard note strip
           *   套管标签表    lower left, 5 mm above the inner border
           *   线缆清单      upper-right corner, flush with the inner border
           *   接线表        lower-left corner of the sheet that exists to carry it
           * A second table of the same kind on the same sheet stacks away from the corner. */
          const kinds: string[] = (e.xdata || []).map((x: any) => String(x.appName || '').toUpperCase());
          const slot = kinds.includes('IS_LIST_BLOCK') ? 'list'
            : kinds.includes('TOL_TABLE') ? 'tol'
              : kinds.includes('TUBE_LABEL') ? 'tube'
                : kinds.includes('WIRE_TABLE') ? 'wire'
                  : sheetHasDrawing[pi] && w >= 120 ? 'list' : 'wire';
          if (slot === 'list') {
            const host = areas[0] || area;
            const free = Math.max(12, host.y2 - listFreeTop - 2 * TABLE_BLOCK_GAP);
            const k = Math.min(1, free / h);
            const key = 'list:0';
            const cur = dockSlots.get(key) ?? { x: host.x2, y: host.y2 };
            mat = mul(m, mul(translate(cur.x - box.x2 * k, cur.y - box.y2 * k), scale(k, k)));
            cur.x -= w * k + TABLE_BLOCK_GAP;
            if (cur.x + w * k > host.x2) { cur.x = host.x2; cur.y -= h * k + TABLE_BLOCK_GAP; }
            dockSlots.set(key, cur);
          } else {
            const host = area;
            /* 套管标签表 and 接线表 both live in the sheet's lower-left corner, and a sheet
             * that carries both (the harness drawings do) put the two tables in the same spot
             * with only a 5 mm offset between them, so the second one was drawn on top of the
             * first and both became unreadable. They share one flow cursor instead: left to
             * right with TABLE_BLOCK_GAP between them, wrapping upwards when the row is full.
             * A sheet with a single table still docks it in its own corner, unchanged. */
            /* the tolerance table keeps its own stack in the upper-left corner; only the two
             * lower-left kinds share the flow cursor */
            const dockKey = slot === 'tol' ? `${pi}:tol` : `${pi}:left`;
            let cur = dockSlots.get(dockKey);
            if (!cur) {
              cur = slot === 'tol'
                ? { x: host.x1 + TABLE_BLOCK_GAP, y: (noteBottom[pi] ?? host.y2 - 15) - TABLE_BLOCK_GAP }
                : slot === 'tube' ? { x: host.x1 + TABLE_BLOCK_GAP, y: host.y1 + TABLE_BLOCK_GAP }
                  : { x: host.x1 + TABLE_BLOCK_GAP, y: host.y1 };
              dockSlots.set(dockKey, cur);
            }
            const ax = cur.x, ay = cur.y;
            if (slot === 'tol') {
              cur.y = ay - h - TABLE_BLOCK_GAP;
            } else {
              cur.x = ax + w + TABLE_BLOCK_GAP;
              if (cur.x + w > host.x2) { cur.x = host.x1 + TABLE_BLOCK_GAP; cur.y = ay + h + TABLE_BLOCK_GAP; }
            }
            /* (ax, ay) is the table's anchor corner: left/top for the tolerance table,
             * left/bottom for the two lower-left slots. */
            mat = slot === 'tol' ? mul(m, translate(ax - box.x1, ay - box.y2))
              : mul(m, translate(ax - box.x1, ay - box.y1));
          }
        }
      }
      const stack = new Set<string>(name ? [name] : []);
      /* cell runs keep the colour the block gives them: the 线色 column of a harness table
       * names a wire colour, it is not printed in that colour */
      for (const child of body || []) walk(child, mat, 0, stack, layer, null);
    }
  };

  /* model space: the drawing area of a framed sheet is its frame rectangle less the
   * template's margins. splitByFrames pads each clip rectangle by CLIP_PAD mm
   * (frames.ts); strip the pad to recover the drawn frame outline. */
  /* Tables already expanded for model space. A layout that shows model space through a
   * viewport meets the very same ACAD_TABLE entities again; expanding them a second time
   * would draw the table twice (once where it was docked, once where the viewport shows it). */
  const dockedTableHandles = new Set<string>();
  if (pendingTables.length) {
    const modelFrames = splitByFrames(modelEntities.filter((e: any) => e.type === 'INSERT'), blocks, out);
    const frames = modelFrames
      .map((page) => page.entities.find((x) => x.clip)?.clip)
      .filter(Boolean)
      .map((c) => ({ x1: (c as any).x1 + 2, y1: (c as any).y1 + 2, x2: (c as any).x2 - 2, y2: (c as any).y2 - 2 }));
    const modelTables = pendingTables.splice(0);
    for (const t of modelTables) if (t.e?.handle != null) dockedTableHandles.add(String(t.e.handle));
    dockTables(modelTables, frames.map((f) => ({ x1: f.x1 + 25, y1: f.y1 + 5, x2: f.x2 - 5, y2: f.y2 - 5 })));
  }

  const modelOut = out;
  const pages: { name: string; entities: ConvertedEntity[] }[] = [];
  const paperBlocks = ((db.tables?.BLOCK_RECORD?.entries || []) as any[])
    .filter((b) => /^\*Paper_Space/i.test(String(b.name)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
  /* A layout whose only real content is one full-sheet viewport at 1:1 is just a wrapper
   * around model space (common in drawings converted by other tools). Expanding it would
   * draw the sheet twice, offset by the viewport centre, so such a layout is skipped and
   * model space is shown instead. */
  const echoesModel = (br: any): boolean => {
    const list = br.entities || [];
    /* only when the drawing really lives in model space and the sheet is a thin wrapper
     * around it: drawings that were drafted directly in paper space have a full-sheet
     * viewport too, and skipping those would leave the page empty */
    if (modelEntities.length < 50) return false;
    const onSheet = list.filter((e: any) => e.type !== 'VIEWPORT').length;
    if (onSheet * 2 >= modelEntities.length) return false;
    const vps = list.filter((e: any) => e.type === 'VIEWPORT' && e.status !== 0 && e.width > 0 && e.height > 0 && e.viewHeight > 0);
    if (!vps.length) return false;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const e of list) {
      if (e.type === 'VIEWPORT') continue;
      const p = e.startPoint || e.center || e.position || (e.vertices && e.vertices[0]);
      if (!p || !Number.isFinite(p.x)) continue;
      x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x);
      y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y);
    }
    if (!Number.isFinite(x1)) return false;
    const sheetW = x2 - x1, sheetH = y2 - y1;
    /* any 1:1 viewport that spans the sheet means the layout just echoes model space */
    return vps.some((vp: any) => {
      const scale = vp.height / vp.viewHeight;
      return Math.abs(scale - 1) <= 0.01
        && vp.width >= sheetW * 0.8 && vp.height >= sheetH * 0.8
        && Math.abs((vp.viewportCenter?.x || 0) - (vp.displayCenter?.x || 0)) < 1
        && Math.abs((vp.viewportCenter?.y || 0) - (vp.displayCenter?.y || 0)) < 1;
    });
  };
  let layoutPages = 0;
  for (let pi = 0; pi < paperBlocks.length; pi++) {
    const br = paperBlocks[pi];
    if (echoesModel(br)) continue;
    /* An empty layout is a leftover, not a sheet: keeping it would make the viewer page
     * through a blank sheet and the PDF export of the drawing come out empty. */
    if (!(br.entities || []).length) continue;
    layoutPages++;
    out = [];
    const tableBase = pendingTables.length;
    const local = matrixFromBlockBase(br.basePoint || { x: 0, y: 0, z: 0 });
    for (const child of br.entities || []) {
      if (child.type === 'VIEWPORT') continue;
      walk(child, local, 0, new Set<string>());
    }
    /* Every active viewport shows its own window onto model space, clipped to the
     * viewport rectangle - exactly like a CAD layout. */
    for (const vp of br.entities || []) {
      if (vp.type !== 'VIEWPORT') continue;
      if (vp.status === 0 || !(vp.width > 0) || !(vp.height > 0) || !(vp.viewHeight > 0)) continue;
      const sc = vp.height / vp.viewHeight;
      const cx = vp.viewportCenter?.x || 0;
      const cy = vp.viewportCenter?.y || 0;
      const dc = vp.displayCenter || vp.targetPoint || { x: 0, y: 0 };
      const mat: Mat = [sc, 0, 0, sc, cx - (dc.x || 0) * sc, cy - (dc.y || 0) * sc];
      clipRect = { x1: cx - vp.width / 2, y1: cy - vp.height / 2, x2: cx + vp.width / 2, y2: cy + vp.height / 2 };
      for (const child of modelEntities) walk(child, mat, 0, new Set<string>());
      clipRect = null;
    }
    /* Inserted tables met while this layout was walked: model space was expanded before
     * the layout pass, so this page's tables are docked here, against this sheet's own
     * inner border - the only anchor they have left. A table already expanded for model
     * space is skipped: the viewport walk meets those entities again. */
    const layoutTables = pendingTables.splice(tableBase)
      .filter((t) => t.e?.handle == null || !dockedTableHandles.has(String(t.e.handle)));
    if (layoutTables.length) {
      const border = detectSheetBorder(out);
      dockTables(layoutTables, border ? [border] : []);
    }
    pages.push({ name: '布局 ' + (pi + 1), entities: out });
  }
  out = modelOut;
  /* Several framed sheets drawn side by side in model space: one page per frame,
   * cropped to the frame outline. */
  const modelInserts = modelEntities.filter((e: any) => e.type === 'INSERT');
  const framePages = splitByFrames(modelInserts, blocks, modelOut);
  if (framePages.length >= 2 || (framePages.length === 1 && pages.length === 0)) {
    pages.length = 0;
    pages.push(...framePages);
  }
  const tableBlocks = extractTableBlocks(blocks);
  /* a layout can still come out empty (all of its geometry was a viewport that was
   * skipped); such a page must not hide the model behind a blank sheet */
  const usablePages = pages.filter((p) => p.entities.length > 0);

  const doc: ConvertedDoc = {
    format: 'HiCAD', version: 1, name: fileName, currentLayer: '0', layers, entities: out, pages: usablePages.length ? usablePages : undefined, tables: tableBlocks.length ? tableBlocks : undefined
  };
  return {
    doc,
    pictures: pictures.size ? pictures : undefined,
    stats: {
      source: fileName.toLowerCase().endsWith('.dxf') ? 'dxf' : 'dwg',
      sourceEntities: (db.entities as any[]).length,
      outputEntities: out.length,
      layers: layers.length,
      blocks: blocks.size,
      skipped,
      tables: tableCount,
      byType,
      ms: Date.now() - t0
    }
  };
}

export function convertDwg(bytes: Uint8Array, fileName: string, opts: ConvertOptions = {}) {
  return convertCad(bytes, fileName, 0, opts);
}

