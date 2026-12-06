/* Font resolution: TTF family mapping + SHX vector strokes (server side).
 *
 * SHX glyphs are rendered as strokes ourselves instead of trusting the parser's
 * own layout scaling, because SHX big fonts (gbcbig/hztxt/...) declare their cell
 * metrics inconsistently: e.g. gbcbig.shx encodes glyphs ~1.4x taller than its
 * declared cell. We measure each font once (ink height / advance of sample CJK
 * glyphs, cap height of sample Latin glyphs) and then scale per font so that
 *
 *   - a CJK character is exactly `textHeight` tall (ink) and advances `textHeight`
 *   - a Latin capital letter is exactly `textHeight` tall (ink)
 *
 * which is what AutoCAD means by "文字高度" and what makes mixed 工程字 text line
 * up inside title-block rows.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import iconv from 'iconv-lite';
import * as fontkit from 'fontkit';
import { ROOT } from './paths.js';

const SHX_ENTRY = join(ROOT, 'node_modules', '@mlightcad', 'shx-parser', 'dist', 'index.es.js');
const shxModule: any = await import(pathToFileURL(SHX_ENTRY).href).catch(() => null);
const ShxFont = shxModule?.ShxFont;

/* Font search path. Industry sites usually have a CAD package installed whose Fonts
 * folder holds the exact SHX files the drawings reference (txt.shx, simplex.shx,
 * romans.shx, gbenor.shx + gbcbig.shx, gdt.shx, ...). Reading them gives stroke-exact
 * glyphs and, just as important, the true advances the drawings were laid out with.
 * HICAD_FONTS (semicolon separated) takes precedence, then the known installs. */
const FONT_DIRS = (process.env.HICAD_FONTS || '')
  .split(process.platform === 'win32' ? ';' : ':')
  .map((s) => s.trim())
  .filter(Boolean)
  .concat([
    join(ROOT, 'fonts'),
    /* Windows CAD installs (ignored when absent, which is the normal case on Linux) */
    'E:\\AIDemo\\CADSee\\fonts',
    'D:\\Program Files\\GstarCAD\\Fonts',
    'D:\\Gstarsoft\\浩辰CAD机械2020\\Fonts',
    'C:\\Program Files\\Gstarsoft\\GstarCAD2020\\Fonts',
    'C:\\Program Files\\Autodesk\\AutoCAD 2020\\Fonts',
    'C:\\Program Files\\Autodesk\\AutoCAD 2021\\Fonts',
    'C:\\Program Files\\Autodesk\\AutoCAD 2022\\Fonts',
    'C:\\Program Files\\Autodesk\\AutoCAD 2023\\Fonts',
    'C:\\Program Files\\Autodesk\\AutoCAD 2024\\Fonts',
    /* Linux: the SHX files can be dropped next to the app or installed system-wide */
    '/usr/share/fonts',
    '/usr/share/fonts/truetype',
    '/usr/local/share/fonts',
    join(ROOT, 'fonts', 'shx')
  ]);

interface LoadedFont { name: string; font: any }
const fontCache = new Map<string, LoadedFont | null>();
const shapeCache = new Map<string, any>();
let dirIndex: Map<string, string> | null = null;

function indexFonts(): Map<string, string> {
  if (dirIndex) return dirIndex;
  dirIndex = new Map();
  for (const dir of FONT_DIRS) {
    if (!existsSync(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        const key = name.toLowerCase();
        if (!dirIndex.has(key)) dirIndex.set(key, join(dir, name));
      }
    } catch { /* ignore */ }
  }
  return dirIndex;
}

function loadFont(fileName: string): LoadedFont | null {
  if (!ShxFont) return null;
  const key = fileName.toLowerCase();
  if (fontCache.has(key)) return fontCache.get(key) || null;
  /* Drawing style tables often store "txt" for txt.shx. */
  const path = indexFonts().get(key) || (key.includes('.') ? undefined : indexFonts().get(`${key}.shx`));
  if (!path) { fontCache.set(key, null); return null; }
  try {
    const buf = readFileSync(path);
    const font = new (ShxFont as any)(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const loaded = { name: fileName, font };
    fontCache.set(key, loaded);
    return loaded;
  } catch {
    fontCache.set(key, null);
    return null;
  }
}

/* A drawing usually references Autodesk's own stroke fonts (txt.shx, simplex.shx,
 * romans.shx, ...) that are not installed here. Their glyphs cannot be drawn, but
 * their *metrics* decide the space a run occupies, so a substitute with comparable
 * widths lets a TTF substitution land in the same box as the original. */
const METRIC_STANDINS: Record<string, string[]> = {
  'txt.shx': ['gbenor.shx', 'tssdeng.shx'],
  'simplex.shx': ['gbenor.shx', 'tssdeng.shx'],
  'romans.shx': ['gbenor.shx', 'tssdeng.shx'],
  'romand.shx': ['gbenor.shx', 'tssdeng.shx'],
  'isocp.shx': ['gbenor.shx', 'tssdeng.shx'],
  'isocpeur.shx': ['gbenor.shx', 'tssdeng.shx'],
  'gbenor.shx': ['tssdeng.shx'],
  'gbcbig.shx': ['hztxt.shx'],
  'hzdx.shx': ['hztxt.shx', 'gbcbig.shx'],
  'hztxt.shx': ['gbcbig.shx']
};

/** An installed font whose character widths approximate `fileName`, or null. */
export function metricStandIn(fileName: string): string | null {
  const key = String(fileName || '').toLowerCase();
  if (!key || /\.(ttf|otf|ttc)$/i.test(key)) return null;
  if (indexFonts().has(key)) return fileName;
  const withExt = key.includes('.') ? key : `${key}.shx`;
  const candidates = METRIC_STANDINS[withExt] || ['gbenor.shx', 'tssdeng.shx', 'gbcbig.shx'];
  for (const cand of candidates) if (indexFonts().has(cand)) return cand;
  return null;
}

/* ---------------- outline (TTF/OTF/TTC) metrics ----------------
 * "How wide does the face the drawing names set this string?" The viewer substitutes a face when
 * the original is missing, and a substitute that is 20 % wider runs out of its table cell and over
 * the rule. Measuring the drawing's own face here lets the viewer compress the substitute onto the
 * width the sheet was laid out for (see maxW in the text entity). */
interface OutlineFace { unitsPerEm: number; layout: (text: string) => { advanceWidth: number } | null }
const outlineCache = new Map<string, OutlineFace | null>();

function openOutline(fileName: string): OutlineFace | null {
  const key = String(fileName || '').toLowerCase();
  if (!key) return null;
  if (outlineCache.has(key)) return outlineCache.get(key) || null;
  const path = fontFilePath(fileName);
  if (!path) { outlineCache.set(key, null); return null; }
  try {
    /* fontkit is loaded lazily: a drawing made of SHX text must not pay for it */
    const fk = fontsModule();
    if (!fk) { outlineCache.set(key, null); return null; }
    const opened = fk.openSync(path);
    const font = opened && Array.isArray(opened.fonts) && opened.fonts.length ? opened.fonts[0] : opened;
    if (!font || typeof font.layout !== 'function') { outlineCache.set(key, null); return null; }
    const face: OutlineFace = { unitsPerEm: Number(font.unitsPerEm) || 1000, layout: (text) => font.layout(text) };
    outlineCache.set(key, face);
    return face;
  } catch {
    outlineCache.set(key, null);
    return null;
  }
}
let fontsLib: { openSync: (p: string) => any } | null = fontkit as unknown as { openSync: (p: string) => any };
function fontsModule(): { openSync: (p: string) => any } | null { return fontsLib; }

/** Width of `text` set in `fileName` at `height` (drawing units), or null when the face is not
 *  installed. The advance the face reports is in ems; the height the sheet asks for is the text
 *  height, which is the em for a TrueType style in AutoCAD. */
export function outlineTextWidth(text: string, fileName: string, height: number): number | null {
  if (!text || !(height > 0)) return null;
  if (!/\.(ttf|otf|ttc)$/i.test(String(fileName || ''))) return null;
  const face = openOutline(fileName);
  if (!face) return null;
  try {
    const layout = face.layout(text);
    if (!layout || !Number.isFinite(layout.advanceWidth)) return null;
    const em = layout.advanceWidth / face.unitsPerEm;
    if (!(em > 0)) return null;
    return em * height;
  } catch {
    return null;
  }
}

/* ---------- font catalogue (the list behind the viewer's dropdown) ---------- */
/* HiCAD's own drafting faces first: these are the SHX stroke fonts a Chinese mechanical
 * drawing is written in - 工程字 (gbenor + gbcbig) at 3 mm is the common case - and they
 * are drawn by HiCAD itself, so they match the sheet exactly. Outline fonts follow, for
 * when a filled face is wanted. Only entries whose files are installed are offered. */
export interface FontChoice { file: string; label: string; kind: 'shx' | 'ttf'; big?: string }

const SHX_CATALOGUE: Array<{ file: string; big: string; label: string }> = [
  { file: 'gbenor.shx', big: 'gbcbig.shx', label: '工程字' },
  { file: 'gbeitc.shx', big: 'gbcbig.shx', label: '工程字（斜体）' },
  { file: 'txt.shx', big: 'gbcbig.shx', label: '单线体' },
  { file: 'simplex.shx', big: 'gbcbig.shx', label: '单线体（细）' },
  { file: 'hztxt.shx', big: '', label: '中文字体 HZTXT' },
  { file: 'hzfs.shx', big: 'gbcbig.shx', label: '中文仿宋 HZFS' },
  { file: 'hzdx.shx', big: 'gbcbig.shx', label: '中文等线 HZDX' },
  { file: 'gbcbig.shx', big: '', label: '大字体 GBCBIG' },
  { file: 'gdt.shx', big: '', label: '形位公差符号' }
];

const TTF_CANDIDATES: Array<[string, string]> = [
  ['simfang.ttf', '仿宋'],
  ['simsunb.ttf', '新宋体'],
  ['simsun.ttc', '宋体'],
  ['simhei.ttf', '黑体'],
  ['simkai.ttf', '楷体'],
  ['stfangso.ttf', '华文仿宋'],
  ['stsong.ttf', '华文宋体'],
  ['stkaiti.ttf', '华文楷体'],
  ['stxihei.ttf', '华文细黑'],
  ['msyh.ttc', '微软雅黑'],
  ['msyhbd.ttc', '微软雅黑 Bold'],
  ['Deng.ttf', '等线'],
  ['arial.ttf', 'Arial']
];

/* Outline faces: the project's own `fonts/` folder first (that is what a server install
 * carries, since it has no C:\Windows), then HICAD_FONTS, then the desktop locations. */
const TTF_DIRS = [
  join(ROOT, 'fonts'),
  ...(process.env.HICAD_FONTS || '').split(process.platform === 'win32' ? ';' : ':').map((s) => s.trim()).filter(Boolean),
  /* Windows system fonts (absent on Linux, where existsSync simply skips them) */
  'C:\\Windows\\Fonts',
  'E:\\AIDemo\\CADSee\\fonts',
  'D:\\Gstarsoft\\浩辰CAD机械2020\\Fonts',
  /* Linux system fonts: Chinese faces usually live in the Noto/WenQuanYi packages */
  '/usr/share/fonts',
  '/usr/share/fonts/truetype',
  '/usr/share/fonts/opentype',
  '/usr/local/share/fonts'
];

/** Big font that goes with an SHX main font (工程字 = gbenor + gbcbig, ...). */
export function shxBigFont(main: string): string {
  const key = String(main || '').toLowerCase();
  const hit = SHX_CATALOGUE.find((e) => e.file === key || e.file === `${key}.shx`);
  if (hit) return hit.big;
  /* a big font itself needs no second file */
  if (/^(gbcbig|hztxt|hzdx|hzfs)/.test(key)) return '';
  return indexFonts().has('gbcbig.shx') ? 'gbcbig.shx' : '';
}

/** Stroke fonts HiCAD can draw, limited to the ones installed on this machine. */
export function listStrokeFonts(): FontChoice[] {
  const out: FontChoice[] = [];
  for (const entry of SHX_CATALOGUE) {
    if (!indexFonts().has(entry.file)) continue;
    out.push({ file: entry.file, label: entry.label, kind: 'shx', big: entry.big });
  }
  /* any other SHX the user dropped into HiCAD's own font folder */
  for (const [key, path] of indexFonts()) {
    if (!key.endsWith('.shx')) continue;
    if (out.some((f) => f.file === key)) continue;
    if (!path.toLowerCase().startsWith(join(ROOT, 'fonts').toLowerCase())) continue;
    out.push({ file: key, label: key.replace(/\.shx$/i, ''), kind: 'shx', big: shxBigFont(key) });
  }
  return out;
}

/** Outline fonts available for the "全部文字使用该字体" choice. */
export function listFontChoices(): FontChoice[] {
  const out: FontChoice[] = [];
  const seen = new Set<string>();
  for (const [file, label] of TTF_CANDIDATES) {
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    if (!TTF_DIRS.some((dir) => existsSync(join(dir, file)))) continue;
    seen.add(key);
    out.push({ file, label, kind: 'ttf' });
  }
  return out;
}

/** Resolve a client-supplied font name to a catalogue entry (null when unknown).
 * Legacy scheme names stay accepted so older bookmarks keep working. */
export function resolveFontChoice(name: string): string | null {
  const key = String(name || '').trim().toLowerCase();
  if (!key || key === 'auto' || key === '原字体') return 'auto';
  if (key === 'creo' || key === 'creoview' || key === 'creo字体' || key === 'creoview 字体') return 'creo';
  if (key === 'fangsong') return 'simfang.ttf';
  if (key === 'simsun') return 'simsunb.ttf';
  if (listStrokeFonts().some((f) => f.file === key || f.label.toLowerCase() === key)) {
    return key.includes('.') ? key : `${key}.shx`;
  }
  const hit = listFontChoices().find((f) => f.file.toLowerCase() === key || f.label.toLowerCase() === key);
  return hit ? hit.file : null;
}

/** Absolute path of an installed outline font, or null. */
export function fontFilePath(fileName: string): string | null {
  const base = String(fileName || '').replace(/^.*[\\/]/, '');
  if (!/^[A-Za-z0-9_.\-]+\.(ttf|otf|ttc)$/i.test(base)) return null;
  for (const dir of TTF_DIRS) {
    const candidate = join(dir, base);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/* Autodesk's classic single-stroke Latin faces (txt / simplex / romans / isocp) are
 * narrow: a date like 20261021 at height 3 measures 9.85 mm in the CAD. The copies
 * shipped with 浩辰CAD are much wider variants - the same string comes out 14.9 mm and
 * a 12-character 图号 42.4 mm, which runs over the neighbouring title-block cells (the
 * CAD draws it 30 mm). The engineering face gbenor matches the AutoCAD measurements, so
 * use it for those names instead of a wide look-alike. */
const NARROW_LATIN: Record<string, string> = {
  'txt.shx': 'gbenor.shx',
  'txt_1.shx': 'gbenor.shx',
  'txt_2.shx': 'gbenor.shx',
  'simplex.shx': 'gbenor.shx',
  'romans.shx': 'gbenor.shx',
  'romand.shx': 'gbenor.shx',
  'monotxt.shx': 'gbenor.shx',
  'isocp.shx': 'gbenor.shx',
  'isocpeur.shx': 'gbenor.shx',
  'italic.shx': 'gbenor.shx'
};

/** The file to actually draw `fileName` with, honouring the narrow-Autodesk metric. */
function drawFontFor(fileName: string): string {
  const key = String(fileName || '').toLowerCase();
  const withExt = key.includes('.') ? key : `${key}.shx`;
  const narrow = NARROW_LATIN[withExt];
  if (narrow && indexFonts().has(narrow)) return narrow;
  return fileName;
}

/* ---------- TTF family fallback ---------- */
export function ttfFamily(fileName: string): string {
  const f = String(fileName || '').toLowerCase();
  if (f.includes('gdt')) return '"GDT","SimSun","宋体"';
  if (f.includes('simsun')) return '"SimSun","宋体"';
  if (f.includes('simhei')) return '"SimHei","黑体"';
  if (f.includes('simkai') || f.includes('kaiti')) return '"KaiTi","楷体"';
  if (f.includes('stfangso')) return '"STFangsong","华文仿宋","FangSong","仿宋"';
  if (f.includes('stsong')) return '"STSong","华文宋体","SimSun","宋体"';
  if (f.includes('stkaiti')) return '"STKaiti","华文楷体","KaiTi","楷体"';
  if (f.includes('stxihei')) return '"STXihei","华文细黑","SimHei","黑体"';
  if (f.includes('msyh')) return '"Microsoft YaHei","微软雅黑","SimHei","黑体"';
  if (f.includes('deng')) return '"DengXian","等线","SimHei","黑体"';
  if (f.includes('arial')) return '"Arial","Helvetica",sans-serif';
  /* Chinese engineering drawings use 仿宋 for notes and title blocks; an SHX
   * stroke font (txt/gbenor/simplex/romans/hzdx/...) must not fall back to the
   * browser default serif or to 宋体. */
  return '"FangSong","仿宋","SimSun","宋体",sans-serif';
}

/* ---------- GBK lookup ---------- */

function gbkCode(ch: string): number | null {
  let buf: Buffer;
  try { buf = iconv.encode(ch, 'gbk'); } catch { return null; }
  if (buf.length === 2) return (buf[0] << 8) | buf[1];
  return null;
}

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;

function glyphFor(main: LoadedFont | null, big: LoadedFont | null, ch: string): { font: any; code: number; loaded: any } | null {
  const cp = ch.codePointAt(0) || 0;
  if (cp < 128) {
    /* Single-byte characters always come from the main font: a big font's ASCII (hzfs,
     * hztxt are hollow faces) is never what AutoCAD uses there, and borrowing it makes
     * part numbers look like double-line outlines. Missing main font -> no strokes, and
     * the caller substitutes a TTF face. */
    if (main?.font.hasChar(cp)) return { font: main.font, code: cp, loaded: main };
    return null;
  }
  const code = gbkCode(ch);
  /* Symbols (°, ±, ×, Ø ...) and accented letters belong to the Latin font, exactly as in
   * AutoCAD: a big font draws them in a full CJK cell, so taking them from there makes a
   * ± as tall as a Han glyph and pushes it above the line (%%P in a tolerance table). Only
   * real ideographs are looked up in the big font first. */
  if (!CJK_RE.test(ch)) {
    if (main?.font.hasChar(cp)) return { font: main.font, code: cp, loaded: main };
    if (main && code !== null && main.font.hasChar(code)) return { font: main.font, code, loaded: main };
    if (big && code !== null && big.font.hasChar(code)) return { font: big.font, code, loaded: big };
    if (big?.font.hasChar(cp)) return { font: big.font, code: cp, loaded: big };
    return null;
  }
  if (big && code !== null && big.font.hasChar(code)) return { font: big.font, code, loaded: big };
  if (main && code !== null && main.font.hasChar(code)) return { font: main.font, code, loaded: main };
  if (main?.font.hasChar(cp)) return { font: main.font, code: cp, loaded: main };
  if (big?.font.hasChar(cp)) return { font: big.font, code: cp, loaded: big };
  return null;
}

/* ---------- per-font calibration ---------- */

interface FontCalib {
  /* ink height of a capital letter, in the font's native glyph units */
  cap: number;
  /* ink height of a typical Han glyph, native glyph units */
  cjkInk: number;
  /* advance of a typical Han glyph, native glyph units */
  cjkAdv: number;
  /* AutoCAD's cap line for this font: the text height is measured against it, so a font
   * that draws its capitals lower than its declared cap line (工程字 gbenor draws them
   * 36 units tall inside a 48 unit cap line) has to be scaled by this and not by the ink
   * we measure. A CAD reference of 多份图纸 shows 工程字 digits at 0.71 of the text
   * height; scaling by the measured ink renders them at 0.94 - a third too large, which
   * pushes every table cell's text out of place. */
  unit: number;
}

const calibCache = new Map<any, FontCalib>();
const CJK_PROBES = '版权图号比例备注技术说明中线表';
const LATIN_PROBES = 'ABEHKM58';

function rawGlyph(font: any, code: number, refSize: number): { polys: { x: number; y: number }[][]; adv: number; inkH: number; inkW: number } | null {
  let shape: any;
  try {
    /* getLayoutCharShape exposes the resolved pen advance (lastPoint.x) and keeps
     * the glyph at native size when refSize equals the font's declared cell. */
    shape = font.getLayoutCharShape ? font.getLayoutCharShape(code, refSize) : null;
    if (!shape) shape = font.getCharShape(code, refSize);
  } catch { return null; }
  if (!shape || !shape.polylines || !shape.polylines.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const poly of shape.polylines) for (const p of poly) {
    if (p.x < x1) x1 = p.x;
    if (p.x > x2) x2 = p.x;
    if (p.y < y1) y1 = p.y;
    if (p.y > y2) y2 = p.y;
  }
  if (!Number.isFinite(x1)) return null;
  const adv = Number(shape.lastPoint?.x);
  return { polys: shape.polylines, adv: Number.isFinite(adv) && adv > 0.01 ? adv : Math.max(1, x2 - x1), inkH: y2 - y1, inkW: x2 - x1 };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const a = values.slice().sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

function calibrate(font: any): FontCalib {
  const hit = calibCache.get(font);
  if (hit) return hit;
  const refSize = Number(font.fontData?.content?.height) || 100;
  const caps: number[] = [];
  for (const ch of LATIN_PROBES) {
    const g = rawGlyph(font, ch.codePointAt(0) || 0, refSize);
    if (g && g.inkH > 0.5) caps.push(g.inkH);
  }
  const inks: number[] = [];
  const advs: number[] = [];
  for (const ch of CJK_PROBES) {
    const code = gbkCode(ch);
    if (code === null || !font.hasChar(code)) continue;
    const g = rawGlyph(font, code, refSize);
    if (!g || g.inkH <= 0.5) continue;
    inks.push(g.inkH);
    advs.push(g.adv);
  }
  const fallback = refSize;
  const declaredUp = Number(font.fontData?.content?.baseUp) || 0;
  const cap = median(caps) || fallback;
  const calib: FontCalib = {
    cap,
    cjkInk: median(inks) || cap,
    cjkAdv: median(advs) || median(inks) || fallback,
    unit: declaredUp > 1 ? declaredUp : cap
  };
  calibCache.set(font, calib);
  return calib;
}

/* Target ink height for a Han glyph relative to the requested text height. A CAD
 * reference of 多份图纸.dwg draws 汉字 at 3.16 mm for a 3.60 mm text height (0.88), so
 * match that: the big fonts' own cells are not what AutoCAD measures against. */
const CJK_INK = 0.90;

export interface StrokePolyline { x: number; y: number }

export function shxTextStrokes(text: string, height: number, fontFile: string, bigFile: string, widthFactor = 1): StrokePolyline[][] | null {
  const main = loadFont(drawFontFor(fontFile));
  const big = bigFile ? loadFont(bigFile) : null;
  if (!main && !big) return null;
  const wf = Number.isFinite(widthFactor) && widthFactor > 0 ? widthFactor : 1;
  let pen = 0;
  const out: StrokePolyline[][] = [];

  for (const ch of text) {
    if (ch === ' ' || ch === '\t') { pen += height * 0.5 * wf; continue; }
    const hit = glyphFor(main, big, ch);
    if (!hit) { pen += height * 0.6 * wf; continue; }
    const refSize = Number(hit.font.fontData?.content?.height) || 100;
    const key = `${hit.loaded.name}:${hit.code}`;
    let glyph = shapeCache.get(key);
    if (glyph === undefined) {
      glyph = rawGlyph(hit.font, hit.code, refSize) || null;
      shapeCache.set(key, glyph);
    }
    if (!glyph) { pen += height * 0.6 * wf; continue; }
    const isCjk = CJK_RE.test(ch);
    const calib = calibrate(hit.font);
    /* One uniform scale per glyph: the advance follows the font's own design instead of
     * being forced to one text height. Forcing it stretched the glyphs horizontally
     * whenever a font's advance is narrower than its ink (the title-block labels came
     * out ~20% wide, so "20261021" ran into the neighbouring cell). */
    const u = isCjk
      ? (height * CJK_INK) / Math.max(0.2, calib.cjkInk)
      : height / Math.max(0.2, calib.unit);
    const sx = u * wf;
    const sy = u;
    for (const poly of glyph.polys) {
      if (!poly.length) continue;
      out.push(poly.map((p: any) => ({ x: p.x * sx + pen, y: p.y * sy })));
    }
    pen += glyph.adv * sx;
  }
  return out.length ? out : null;
}
