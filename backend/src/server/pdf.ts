/* Vector PDF export for converted CAD documents (DWG/DXF -> PDF). */
import PDFDocument from 'pdfkit';
import * as fontkit from 'fontkit';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { sample, bboxOf } from '../shared/core.js';
import type { Entity } from '../shared/core.js';
import type { ConvertedDoc } from './dwg.js';
import { fontFilePath } from './fonts.js';
import { strictifyPdf } from './pdf-strict.js';

const MM = 2.834645669;

/* One embeddable face out of a .ttf / .otf / .ttc file. A collection exposes several faces
 * behind one path (simsun.ttc carries SimSun and NSimSun); the first matching name wins,
 * otherwise the first face, which is the one browsers show for the same file. */
function openSingleFace(path: string): any {
  try {
    const opened = (fontkit as unknown as { openSync: (p: string) => any }).openSync(path);
    if (opened && Array.isArray(opened.fonts) && opened.fonts.length) {
      const want = basename(path).replace(/\.ttc$/i, '').toLowerCase();
      const match = opened.fonts.find((f: { postscriptName?: string; familyName?: string }) =>
        String(f.postscriptName || '').toLowerCase().includes(want)
        || String(f.familyName || '').toLowerCase().includes(want));
      return match || opened.fonts[0];
    }
    return opened;
  } catch {
    return null;
  }
}
/* A4 landscape, the paper Capture prints to. It used to be A3 (420x297 mm), which made every exported page
 * √2 larger than the print - the comparison then had to resample one side onto the other, and that resampling
 * is what made the pixel metric drift whenever anything about the frame changed. At A4 the two PDFs are
 * directly comparable and a page exports on the paper the design is actually printed on. */
const PAGE_W = 297 * MM;
const PAGE_H = 210 * MM;
/* The print fills its A4 sheet almost edge to edge: measuring the drawing box on the reference page gives
 * about 293 mm of the 297 mm width, i.e. a 2 mm margin, not the 8 mm used before. */
const MARGIN = 2 * MM;

/* The face the drawing's text was converted with: the most common .ttf/.ttc among its
 * text runs, so a PDF follows whatever the user picked in the viewer's font list. */
function pickTextFont(doc: ConvertedDoc): string | null {
  const counts = new Map<string, number>();
  const scan = (list: Array<{ type: string; fontFile?: string }> | undefined) => {
    for (const e of list || []) {
      if (e.type !== 'text' || !e.fontFile) continue;
      if (!/\.(ttf|otf|ttc)$/i.test(e.fontFile)) continue;
      counts.set(e.fontFile, (counts.get(e.fontFile) || 0) + 1);
    }
  };
  scan(doc.entities as never);
  for (const p of doc.pages || []) scan(p.entities as never);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  for (const [file] of ranked) {
    const path = fontFilePath(file);
    if (path) return path;
  }
  return null;
}

/* Paper colour of one entity. The drawing's own "white" (white line work, which is what a
 * dark CAD screen shows for black-on-paper strokes) has to become black or the sheet prints
 * blank; every other colour is kept exactly as the drawing gives it, so a red/magenta/yellow
 * cell still prints red/magenta/yellow instead of being flattened to grey. */
function paperColor(color: string | null | undefined): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || ''));
  if (!m) return '#111111';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = r * 0.299 + g * 0.587 + b * 0.114;
  const grey = Math.max(r, g, b) - Math.min(r, g, b) < 24;
  return grey && lum > 200 ? '#111111' : '#' + m[1];
}

/* The page's paper rectangle: the big filled polygon every page starts with. Its four corners span
 * the whole sheet, and the drawing's frame rule is the next entity drawn on those same corners.
 * It is screen furniture (it paints the sheet on the dark CAD canvas); the PDF page is white paper
 * already, and exporting it filled the sheet with `paperColor()`'s dark substitute for white. */
function isPaperPolygon(e: Entity): boolean {
  const pts = (e as { pts?: { x: number; y: number }[] }).pts;
  if (!pts || pts.length !== 4 || e.type !== 'polyline' || !(e as { filled?: boolean }).filled) return false;
  const xs = pts.map((q) => q.x);
  const ys = pts.map((q) => q.y);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  return w > 1000 && h > 500;
}

export async function convertDocToPdf(doc: ConvertedDoc, pictures?: Map<string, { data: Buffer }>): Promise<Buffer> {
  const pages = doc.pages && doc.pages.length
    ? doc.pages.map((p) => ({ name: p.name, entities: p.entities as Entity[] }))
    : [{ name: '模型', entities: doc.entities as Entity[] }];
  const pdf = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: doc.name || 'HiCAD', Creator: 'HiCAD' } });
  const chunks: Buffer[] = [];
  pdf.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    pdf.on('end', () => resolve());
    pdf.on('error', reject);
  });
  /* Embed the face the drawing was converted with; fall back to the usual CJK faces when
   * it is not installed, and to nothing when no outline font is available at all.
   * The names are resolved through fontFilePath(), which searches the project's own
   * `fonts/` folder as well as the Windows font directory - a server install has no
   * C:\Windows\Fonts, and without this every run whose text needs an outline face would be
   * dropped from the PDF. */
  const BUNDLED = ['simfang.ttf', 'simhei.ttf', 'simsunb.ttf', 'SourceHanSansSC-Regular.otf', 'NotoSansCJKsc-Regular.otf'];
  const candidates = [
    pickTextFont(doc),
    ...BUNDLED.map((f) => fontFilePath(f)),
    'C:\\Windows\\Fonts\\simfang.ttf',
    'C:\\Windows\\Fonts\\simhei.ttf',
    'C:\\Windows\\Fonts\\simsunb.ttf',
    'C:\\Windows\\Fonts\\msyh.ttc',
    /* Linux CJK faces (Debian/Ubuntu package names) */
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc'
  ].filter((p): p is string => !!p && existsSync(p));
  let fontPath: string | null = null;
  for (const candidate of candidates) {
    /* PDFKit embeds a face by subsetting it, and a TrueType *collection* (.ttc) is a
     * container that exposes no createSubset - registering one by path succeeds and then the
     * first text run throws "this.font.createSubset is not a function", mid-conversion. A
     * collection can still be used: fontkit hands out its faces one by one, and PDFKit
     * accepts such a font object. */
    const single = openSingleFace(candidate);
    if (!single) continue;
    try {
      pdf.registerFont('cjk', single);
      /* verify the face can actually be embedded before committing to it */
      pdf.font('cjk');
      const face = (pdf as unknown as { _font?: { font?: { createSubset?: unknown } } })._font;
      if (typeof face?.font?.createSubset !== 'function') continue;
      fontPath = candidate;
      break;
    } catch { /* try the next one */ }
  }

  /* One embedded face per face the drawing names, so a run styled in 宋体 is not silently
   * printed in the fallback 仿宋: that substitution is visible as a changed drawing, and it
   * also changes every string's width. `faceFor` registers lazily and falls back to the
   * document face. */
  const faceKeys = new Map<string, string>();
  let faceSeq = 0;
  const faceFor = (file: string | undefined): string => {
    const name = String(file || '');
    if (!name) return 'cjk';
    const known = faceKeys.get(name);
    if (known) return known;
    const path = fontFilePath(name);
    const single = path ? openSingleFace(path) : null;
    if (!single) { faceKeys.set(name, 'cjk'); return 'cjk'; }
    try {
      const key = `face${++faceSeq}`;
      pdf.registerFont(key, single);
      pdf.font(key);
      const face = (pdf as unknown as { _font?: { font?: { createSubset?: unknown } } })._font;
      if (typeof face?.font?.createSubset !== 'function') throw new Error('not subsettable');
      faceKeys.set(name, key);
      return key;
    } catch {
      faceKeys.set(name, 'cjk');
      return 'cjk';
    }
  };

  /* Bold runs: the same lazy registration as `faceFor`, but for the family's bold face. When no bold
   * face is installed the run is filled and then stroked with a hairline, which is what every PDF
   * tool does when the family has no bold member - it reads bold at print size without inventing
   * glyphs. */
  const boldKeys = new Map<string, string | null>();
  const BOLD_CANDIDATES = ['simhei.ttf', 'SourceHanSansSC-Bold.otf', 'NotoSansCJKsc-Bold.otf'];
  const LATIN_BOLD = ['timesbd.ttf', 'arialbd.ttf', 'segoeuib.ttf'];
  const boldFaceFor = (file: string | undefined): string | null => {
    const name = String(file || '');
    if (boldKeys.has(name)) return boldKeys.get(name) ?? null;
    const candidates = [...BOLD_CANDIDATES, ...LATIN_BOLD].map((f) => fontFilePath(f)).filter((x): x is string => !!x && existsSync(x));
    for (const candidate of candidates) {
      const single = openSingleFace(candidate);
      if (!single) continue;
      try {
        const key = `bold${++faceSeq}`;
        pdf.registerFont(key, single);
        pdf.font(key);
        const face = (pdf as unknown as { _font?: { font?: { createSubset?: unknown } } })._font;
        if (typeof face?.font?.createSubset !== 'function') continue;
        boldKeys.set(name, key);
        return key;
      } catch { /* try the next candidate */ }
    }
    boldKeys.set(name, null);
    return null;
  };

  for (const page of pages) {
    /* The first entity of every page is the *paper*: a filled four-corner polygon that paints the
     * sheet white so the CAD screen shows a page instead of the dark canvas. It is screen furniture,
     * not drawing, and `paperColor()` turns a near-white ink into a dark one (runs such as #ffffff
     * become #111111 so black-on-paper strokes stay visible), so exporting it as-is filled the whole
     * sheet with near-black and a blue note on it disappeared. The PDF page is white paper already,
     * so the paper polygon is skipped - the drawing starts at the frame rule, which carries the
     * same four corners as a hairline. */
    const ink = page.entities.filter((e) => !isPaperPolygon(e));
    /* Fit to the sheet when the page has one: the paper polygon is the drawing's fixed extent, so the
     * export scale stops depending on which runs happen to reach farthest. Fitting the ink box instead
     * made a title-block change rescale every page (see the v12 comparison). */
    const sheet = page.entities.find((e) => isPaperPolygon(e));
    const bbox = (sheet ? bboxOf([sheet]) : null) ?? bboxOf(ink);
    if (!bbox) continue;
    pdf.addPage({ size: [PAGE_W, PAGE_H], margin: 0 });
    const w = Math.max(1e-6, bbox.x2 - bbox.x1);
    const h = Math.max(1e-6, bbox.y2 - bbox.y1);
    const scale = Math.min((PAGE_W - 2 * MARGIN) / w, (PAGE_H - 2 * MARGIN) / h);
    const ox = (PAGE_W - w * scale) / 2 - bbox.x1 * scale;
    const oy = (PAGE_H - h * scale) / 2 + bbox.y2 * scale;
    const tx = (p: { x: number; y: number }) => ({ x: p.x * scale + ox, y: oy - p.y * scale });
    pdf.save();
    /* Creo View prints the part itself heavier than the dimension work, and the exported PDF
     * has to read the same way as the screen: geometric ink (black/blue outlines) gets a
     * 1.5x pen, dimension/centre/hatch ink stays hairline. The viewer follows the same rule
     * (app.ts penWidth), so screen and PDF stay in step. */
    const PEN = 0.45;
    const penOf = (color: string, e: { type?: string; hatch?: boolean }): number => {
      if (e.type === 'text' || e.hatch) return PEN;
      const ink = String(color).toLowerCase();
      if (ink === '#00ffff' || ink === '#00ff00' || ink === '#00ff80' || ink === '#ff00ff' || ink === '#ff0000') return PEN;
      return ink === '#000000' || ink === '#0000ff' ? PEN * 1.5 : PEN;
    };
    for (const e of page.entities) {
      /* the paper polygon is the page, not ink (see the loop's header) */
      if (isPaperPolygon(e)) continue;
      /* The sheet's dot grid (layer 网格, 51448 tiny crosses on an 18-sheet design) is screen
       * furniture like the paper: Capture's own print has a clean white page, so exporting it
       * turned every page into a dotted background that no Capture print shows. The viewer keeps
       * it (it is what a CAD screen looks like), the print does not. */
      if (e.layer === '网格') continue;
      const color = paperColor((e as { paperColor?: string }).paperColor ?? e.color);
      pdf.strokeColor(color);
      pdf.fillColor(color);
      pdf.lineWidth(penOf(color, e as { type?: string; hatch?: boolean }));
      const clip = (e as any).clip as { x1: number; y1: number; x2: number; y2: number } | undefined;
      let clipped = false;
      if (clip) {
        const c1 = tx({ x: clip.x1, y: clip.y1 }), c2 = tx({ x: clip.x2, y: clip.y1 });
        const c3 = tx({ x: clip.x2, y: clip.y2 }), c4 = tx({ x: clip.x1, y: clip.y2 });
        pdf.save();
        pdf.moveTo(c1.x, c1.y); pdf.lineTo(c2.x, c2.y); pdf.lineTo(c3.x, c3.y); pdf.lineTo(c4.x, c4.y); pdf.closePath();
        pdf.clip();
        clipped = true;
      }
      if (e.type === 'text') {
        const p = tx(e.p);
        /* A multi-line note (OrCAD comment text with CR/LF and a box) is laid out as a grid:
         * `pitch` is one character cell's width and `lineHeight` the distance between rows. The
         * viewer draws it that way (drawTextGrid in app.ts) and the host export used to drop it
         * entirely - a 说明 box came out as an empty frame - because the run carries no `strokes`
         * and the single-run font path cannot wrap it. Same contract here: every character sits in
         * its own cell, left-flush unless the run says otherwise. */
        const grid = e as { pitch?: number; lineHeight?: number; align?: { h: number; v: number } };
        if (grid.pitch && grid.pitch > 0.2 && grid.lineHeight && grid.lineHeight > 0.2) {
          pdf.save();
          const faceKey = faceFor((e as { fontFile?: string }).fontFile);
          /* the em the converter chose for this run (cap-height sizing); the 0.86 fallback is the old
   * approximation for runs that carry no em (stroke-glyph ones) */
  const size = Math.max(1, e.em ?? e.h * 0.86) * scale;
          pdf.font(faceKey).fontSize(size).fillColor(color);
          const alignH = grid.align && (grid.align.h === 0 || grid.align.h === 2) ? grid.align.h : 1;
          const shift = alignH === 0 ? 0 : alignH === 2 ? 1 : 0.5;
          String(e.text ?? '').split(/\r?\n/).forEach((line, row) => {
            Array.from(line).forEach((ch, col) => {
              if (!ch.trim()) return;
              const x = (e.p.x + (col + shift) * grid.pitch!) * scale;
              const y = (e.p.y - row * grid.lineHeight! - size * 0.86) * scale;
              pdf.text(ch, x, y, { lineBreak: false, baseline: 'alphabetic' });
            });
          });
          pdf.restore();
          if (clipped) pdf.restore();
          continue;
        }
        if (e.strokes && e.strokes.length) {
          const rot = e.rot || 0;
          const cos = Math.cos(rot), sin = Math.sin(rot);
          const at = (q: { x: number; y: number }) => tx({ x: e.p.x + q.x * cos - q.y * sin, y: e.p.y + q.x * sin + q.y * cos });
          for (const s of e.strokes) {
            if (!s.length) continue;
            const a = at(s[0]);
            pdf.moveTo(a.x, a.y);
            for (let i = 1; i < s.length; i++) { const q = at(s[i]); pdf.lineTo(q.x, q.y); }
            pdf.stroke();
          }
        } else if (fontPath && String(e.text ?? '').length) {
          pdf.save();
          /* the face this run asks for, registered on first use */
          const faceKey = faceFor((e as { fontFile?: string }).fontFile);
          const fit = (e as { fit?: { x0: number; y0: number; x1: number; y1: number } }).fit;
          if (fit) {
            /* Same contract as the viewer: land the substitute glyphs on the box the
             * original stroke font reserved, so the PDF keeps the drawing's layout. */
            pdf.font(faceKey).fontSize(100);
            const w100 = Math.max(0.01, pdf.widthOfString(e.text));
            const lh100 = Math.max(0.01, pdf.currentLineHeight(true));
            const fw = (fit.x1 - fit.x0) * scale;
            const fh = (fit.y1 - fit.y0) * scale;
            const size = Math.max(1, fh * 100 / lh100);
            const sx = fw / (w100 * size / 100);
            pdf.translate(p.x + fit.x0 * scale, p.y + fit.y0 * scale);
            pdf.scale(sx, 1);
            pdf.font(faceKey).fontSize(size).fillColor(color);
            /* 'top' anchors the line box, whose cap top sits ~0.12 em lower; nudge so
             * the cap height lands on the top of the reserved box like the viewer does. */
            pdf.text(e.text, 0, size * 0.12, { lineBreak: false, baseline: 'top' });
          } else {
            const align = (e as { align?: { h: number; v: number } }).align;
            const em = (e as { em?: number }).em;
            const xScale = (e as { xScale?: number }).xScale || 1;
            pdf.translate(p.x, p.y);
            if (e.rot) pdf.rotate(-e.rot * 180 / Math.PI);
            /* Same size contract as the viewer: a run that carries `em` is sized by the em
             * the drawing means for it (AutoCAD sizes a TrueType text by its font size),
             * and everything else falls back to the text height. The old 0.92 factor only
             * matched some faces and left styled runs at the wrong width. */
            const size = Math.max(1.2, (em ? em : e.h * 0.92) * scale);
            const wantBold = !!(e as { bold?: boolean }).bold;
            const boldKey = wantBold ? boldFaceFor((e as { fontFile?: string }).fontFile) : null;
            pdf.font(boldKey || faceKey).fontSize(size).fillColor(color);
            if (wantBold && !boldKey) {
              /* no bold face installed: stroke the same outline to thicken it */
              pdf.lineWidth(Math.max(0.2, size * 0.03)).strokeColor(color);
            }
            /* Same justification contract as the viewer, using the real string width, and
             * the same width factor - a run drawn at 0.75 width in the viewer has to be
             * drawn at 0.75 width here too, or it overruns its cell in the PDF. */
            let ox = 0;
            let oy = 0;
            let stretch = xScale;
            /* the width the drawing reserves for this run: the viewer compresses onto it, so
             * the PDF has to as well, or the printed table loses the alignment the screen has */
            const maxW = (e as { maxW?: number }).maxW;
            if (maxW && maxW > 0.01) {
              const maxPt = maxW * scale;
              const wRun = pdf.widthOfString(e.text) * stretch;
              if (maxPt > 0.30 && wRun > maxPt * 1.02) stretch *= maxPt / wRun;
            }
            const w = pdf.widthOfString(e.text) * stretch;
            if (align) {
              if (align.h === 1) ox = -w / 2;
              else if (align.h === 2) ox = -w;
              /* AutoCAD aligns middle/top against the text extents, and a TrueType digit
               * only reaches ~0.7 of the nominal size - so centre that cap box rather than
               * half the nominal height, which used to sit balloon numbers low in the
               * circle. (Same contract as the viewer's measureText centring.) */
              const cap = size * 0.7;
              if (align.v === 2) oy = cap * 0.5;
              else if (align.v === 3) oy = cap;
            }
            if (stretch !== 1) pdf.scale(stretch, 1);
            pdf.text(e.text, ox / stretch, oy, { lineBreak: false, baseline: 'alphabetic', stroke: wantBold && !boldKey });
          }
          pdf.restore();
        }
        if (clipped) pdf.restore();
        continue;
      }
      if (e.type === 'circle') {
        const c = tx(e.c);
        pdf.circle(c.x, c.y, Math.max(0.05, e.r * scale)).stroke();
        if (clipped) pdf.restore();
        continue;
      }
      /* a picture lifted out of an embedded OLE object: draw it in its frame */
      const oleUrl = (e as { ole?: string }).ole;
      if (oleUrl && pictures) {
        const pic = pictures.get(oleUrl);
        const pts = (e as { pts?: { x: number; y: number }[] }).pts;
        if (pic && pts && pts.length >= 4) {
          let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
          for (const p of pts) { x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y); }
          const a = tx({ x: x1, y: y2 });
          const w = (x2 - x1) * scale;
          const h = (y2 - y1) * scale;
          if (w > 1 && h > 1) {
            try {
              pdf.image(pic.data, a.x, a.y, { fit: [w, h], align: 'center', valign: 'center' });
              if (clipped) pdf.restore();
              continue;
            } catch { /* fall back to the outline below */ }
          }
        }
      }
      for (const seg of sample(e)) {
        if (!seg.pts.length) continue;
        const a = tx(seg.pts[0]);
        pdf.moveTo(a.x, a.y);
        for (let i = 1; i < seg.pts.length; i++) { const q = tx(seg.pts[i]); pdf.lineTo(q.x, q.y); }
        if (seg.closed) pdf.closePath();
        if ((e as any).filled) pdf.fill();
        else pdf.stroke();
      }
      if (clipped) pdf.restore();
    }
    pdf.restore();
  }
  if (!pdf.page) pdf.addPage({ size: [PAGE_W, PAGE_H], margin: 0 });
  pdf.end();
  await done;
  /* fontkit's subset has an unsorted table directory; strict parsers reject that */
  return strictifyPdf(Buffer.concat(chunks));
}
