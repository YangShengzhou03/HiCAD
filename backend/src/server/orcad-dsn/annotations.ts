/* Sheet annotations: graphic instances (page border, boxes, comment texts - the cover sheet
 * table too) and the title block carry their texts inline in the page stream.
 *
 * The wrapper header differs per instance kind, so the text and its origin are located by shape:
 * a u16-length string, with the six i32 of the text primitive (origin + two corners + font) in
 * front of it. A text whose origin cannot be found is skipped rather than drawn at 0,0. */

import { ByteStream, decodeText, isTextual } from './bytes.js';
import { findContentStart, readStructureAt } from './prefix.js';

export interface CommentText {
  text: string;
  x: number;
  y: number;
  /** right edge of the text's box in wire units, when the record carries the exact box */
  x2?: number;
  /** box height in wire units (1/100 inch) when the record carries the exact text box */
  h?: number;
  /** OrCAD colour index (48 = the design default, which prints black); page 4's section
   * headers are 8 (red), for example */
  color?: number;
}

export function readCommentTexts(buf: Buffer, start: number): CommentText[] {
  const end = readStructureAt(buf, start).end;
  const out: CommentText[] = [];
  /* The colour index sits a fixed distance into the record (before the text primitive's
   * box): 48 is the design default (black), 8 the red the section headers use. */
  const color = buf.length > findContentStart(buf, start) + 27 ? buf[findContentStart(buf, start) + 27] : undefined;
  /* A text primitive keeps its exact box in front of the string: six i32
   * (locX, locY, x2, y2, x1, y1), then u16 font, u16 pad, u16 length, text, NUL. The numeric
   * cells of the sheet table store a shorter run, so this layout is only trusted when it
   * validates; everything else falls back to the anchor heuristic below. */
  for (let pos = start; pos + 4 < end; pos++) {
    const len = buf.readUInt16LE(pos);
    if (len < 1 || len > 280 || pos + 2 + len > end) continue;
    const cut = pos + 2 + len;
    if (buf.length > cut && buf[cut] !== 0) continue;
    /* Multi-line notes keep a raw CR/LF pair inside the string; those two control characters are
     * part of the text (they drive the line breaks), the others still mean a false match. */
    const raw = buf.subarray(pos + 2, cut);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw.toString('latin1').replace(/\r\n/g, ''))) continue;
    const text = decodeText(raw);
    if (!isTextual(text)) continue;
    if (pos - 28 >= start) {
      const locX = buf.readInt32LE(pos - 28), locY = buf.readInt32LE(pos - 24);
      const x2 = buf.readInt32LE(pos - 20), y2 = buf.readInt32LE(pos - 16);
      const x1 = buf.readInt32LE(pos - 12), y1 = buf.readInt32LE(pos - 8);
      const plausible = (v: number): boolean => v >= -200 && v <= 3000;
      if (plausible(locX) && plausible(locY) && plausible(x1) && plausible(y1) &&
          plausible(x2) && plausible(y2) && x2 - x1 >= 4 && x2 - x1 <= 3000 &&
          y2 - y1 >= 4 && y2 - y1 <= 400) {
        out.push({ text, x: x1, y: y1, x2, h: y2 - y1, color });
        pos += 1 + len;
        continue;
      }
    }
    /* Search backwards for a run of plausible i32. Titles carry six (origin + two corners +
     * font); the sheet numbers in the cover table carry only four, and those store the row
     * position first, so a numeric text takes its origin with the two fields swapped. */
    let x = -1, y = -1;
    for (let back = 18; back <= 44; back += 2) {
      const at = pos - back;
      if (at < start) break;
      const vals: number[] = [];
      for (let k = 0; k < 4; k++) {
        const v = buf.readInt32LE(at + k * 4);
        if (v < 0 || v > 3000) break;
        vals.push(v);
      }
      if (vals.length < 4) continue;
      /* numeric cells keep the column position third and the row position fourth; the first two
       * are the text's own extent, so they must not be used as the origin */
      if (/^\d{1,3}$/.test(text)) { x = vals[2]; y = vals[3]; } else { x = vals[0]; y = vals[1]; }
      break;
    }
    if (x < 0) { pos += 2 + len; continue; }
    out.push({ text, x, y, color });
    pos += 1 + len;
  }
  return out;
}

export interface TitleField {
  label: string;
  value: string;
}

/* The title block's field values (company, title, revision, document number, size, department,
 * designer, date) are not stored on the page: the design keeps them as display-property values
 * next to the title block symbol definition in the Cache stream, each as a u16-length string. */
const TITLE_FIELDS = [
  { key: /CO\.,?\s*LTD/i, label: 'Company' },
  { key: /Page[_ ]Name_auto/i, label: 'Title' },
  { key: /^\d+\.\d+$/, label: 'Rev' },
  { key: /^DS-/i, label: 'Document No' },
  { key: /^[A-D]$/, label: 'Size' },
  { key: /Center/i, label: 'Department' },
  { key: /^Hardware$/i, label: 'Designer' },
  { key: /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i, label: 'Date' }
];

/** Property *names* in the design's string table are upper-case tokens ("DEPARTMENT",
 * "DOCUMENT NO.") and must not be mistaken for the values next to them. */
function isFieldName(text: string): boolean {
  return /^[A-Z][A-Z0-9 ._]{2,}$/.test(text);
}

export function readTitleBlockFields(cache: Buffer, titleSymbolName: string): TitleField[] {
  const hay = cache.toString('latin1');
  const at = hay.indexOf(titleSymbolName);
  if (at < 0) return [];
  const end = Math.min(cache.length, at + 20000);
  const values: string[] = [];
  for (let pos = at; pos + 4 < end; pos++) {
    const len = cache.readUInt16LE(pos);
    if (len < 2 || len > 220 || pos + 2 + len > end) continue;
    const cut = pos + 2 + len;
    if (cache[cut] !== 0 && cache[cut] !== 0xff) continue;
    const text = decodeText(cache.subarray(pos + 2, cut)).trim();
    /* a real field value is plain text; control characters mean the length was mis-read */
    if (!isTextual(text) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || /[\\/]/.test(text) || /\.(OLB|DSN|OBJ)$/i.test(text)) {
      continue;
    }
    if (isFieldName(text)) continue;                 /* property name, not a value */
    values.push(text);
    pos = cut - 1;
  }
  const out: TitleField[] = [];
  const used = new Set<string>();
  for (const field of TITLE_FIELDS) {
    const value = values.find((v) => field.key.test(v) && !used.has(v));
    if (!value) continue;
    used.add(value);
    out.push({ label: field.label, value });
  }
  return out;
}

/** Pixel size of a baseline/progressive JPEG, used to place the picture without stretching it. */
export function jpegSize(data: Buffer): { w: number; h: number } | null {
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) { i++; continue; }
    const marker = data[i + 1];
    i += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > data.length) break;
    const len = data.readUInt16BE(i);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 7 > data.length) break;
      return { h: data.readUInt16BE(i + 3), w: data.readUInt16BE(i + 5) };
    }
    i += len;
  }
  return null;
}

/** Pixel size of a PNG, used to place the picture at its natural size. */
export function pngSize(data: Buffer): { w: number; h: number } | null {
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47) return null;
  if (data.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { w: data.readUInt32BE(16), h: data.readUInt32BE(20) };
}

/** Pixel size of an embedded picture, whichever container it uses. */
export function imageSize(data: Buffer): { w: number; h: number } | null {
  return pngSize(data) || jpegSize(data);
}

export interface EmbeddedImage { data: Buffer; mime: string }

/** A pasted picture in the schematic (`GraphicBitMapInst`, 62). The record keeps the picture as
 * an embedded JPEG/PNG next to a small DIB preview, so the image is lifted out as-is and served
 * with its own mime type; only when neither signature is found is the DIB wrapped into a BMP. */
export function extractBitmap(buf: Buffer, start: number): EmbeddedImage | null {
  const end = readStructureAt(buf, start).end;
  const hay = buf.subarray(start, end);

  /* JPEG: SOI .. EOI */
  for (let i = 0; i + 4 < hay.length; i++) {
    if (hay[i] !== 0xff || hay[i + 1] !== 0xd8 || hay[i + 2] !== 0xff) continue;
    let stop = -1;
    for (let j = hay.length - 2; j > i; j--) {
      if (hay[j] === 0xff && hay[j + 1] === 0xd9) { stop = j + 2; break; }
    }
    if (stop > i + 1024) return { data: Buffer.from(hay.subarray(i, stop)), mime: 'image/jpeg' };
  }
  /* PNG: signature .. IEND */
  for (let i = 0; i + 8 < hay.length; i++) {
    if (hay.readUInt32BE(i) !== 0x89504e47) continue;
    const iend = hay.indexOf(Buffer.from('IEND', 'latin1'), i);
    if (iend > i) return { data: Buffer.from(hay.subarray(i, iend + 8)), mime: 'image/png' };
  }

  /* DIB preview: wrap in a BITMAPFILEHEADER so it becomes a BMP */
  let best: { offset: number; total: number; dibSize: number } | null = null;
  for (let i = 0; i + 40 < hay.length; i++) {
    if (hay.readUInt32LE(i) !== 40) continue;
    const width = hay.readInt32LE(i + 4);
    const height = hay.readInt32LE(i + 8);
    const planes = hay.readUInt16LE(i + 12);
    const bits = hay.readUInt16LE(i + 14);
    const compression = hay.readUInt32LE(i + 16);
    const sizeImage = hay.readUInt32LE(i + 20);
    if (planes !== 1 || compression !== 0 || bits > 32 || width <= 0 || height === 0) continue;
    if (width > 20000 || Math.abs(height) > 20000) continue;
    const palette = bits <= 8 ? (1 << bits) * 4 : 0;
    const dibSize = 40 + palette;
    const rowSize = Math.floor((width * bits + 31) / 32) * 4;
    const dataSize = sizeImage > 0 ? sizeImage : rowSize * Math.abs(height);
    const total = dibSize + dataSize;
    if (i + total > hay.length || total < 40 + 8) continue;
    if (!best || total > best.total) best = { offset: i, total, dibSize };
  }
  if (!best) return null;
  const dib = hay.subarray(best.offset, best.offset + best.total);
  const out = Buffer.alloc(14 + best.total);
  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(14 + best.total, 2);            /* file size */
  out.writeUInt32LE(14 + best.dibSize, 10);         /* offset to pixel data */
  dib.copy(out, 14);
  return { data: out, mime: 'image/bmp' };
}

export interface TitleBlockBox {
  x1: number; y1: number; x2: number; y2: number;
}

/** Display rectangle of a pasted picture (`GraphicBitMapInst`, 62), in the page's wire units
 * (1/100 inch), top-down, before the renderer flips y. The record keeps the four corners
 * (x1, y1, x2, y2) followed, sixteen bytes later, by the source pixel width/height; that trailing
 * pair is what locates the rectangle, since the record's preamble varies with the image container.
 *
 * Page 3's picture is pasted at its natural size, which made the rectangle look equal to the
 * pixel size and led to accepting only such records; page 4's five pictures are scaled (each by a
 * different, not even uniform, factor), so the equality check rejects them and the sheet was
 * re-flowed instead of placing the pictures where OrCAD has them. Verified against OrCAD's own
 * rendering of page 4: every one of the five rectangles below lands on its picture (bitmap 1 at
 * 580,100 371x264, bitmap 4 at 30,50 451x396, ...). */
export function readBitmapRect(buf: Buffer, start: number, size?: { w: number; h: number } | null): TitleBlockBox | null {
  try {
    const end = readStructureAt(buf, start).end;
    const limit = Math.min(end - 32, start + 240);
    for (let at = start; at <= limit; at++) {
      const x1 = buf.readInt32LE(at), y1 = buf.readInt32LE(at + 4);
      const x2 = buf.readInt32LE(at + 8), y2 = buf.readInt32LE(at + 12);
      if (x1 < 0 || y1 < 0 || x2 <= x1 || y2 <= y1) continue;
      if (x2 > 4000 || y2 > 4000) continue;
      if (size && size.w > 0 && size.h > 0) {
        if (buf.readInt32LE(at + 24) !== size.w || buf.readInt32LE(at + 28) !== size.h) continue;
      }
      return { x1, y1, x2, y2 };
    }
    return null;
  } catch {
    return null;
  }
}

/** A line or box drawn on the sheet (cover-sheet table borders, notes frames). The record keeps
 * the geometry as three i16 pairs after a dbId: the two ends (or the two corners of a box) and a
 * third anchor point. Coordinates are top-down in either case - the renderer flips them. */
export interface GraphicShape {
  kind: 'line' | 'box';
  x1: number; y1: number;
  x2: number; y2: number;
  /** 2 = drawn with OrCAD's heavy pen (page 4's section dividers), 1/0 = hairline */
  weight: number;
}

const STRUCTURE_GRAPHIC_BOX = 55;
const STRUCTURE_GRAPHIC_LINE = 56;

export function readGraphicShape(buf: Buffer, start: number): GraphicShape | null {
  try {
    const header = readStructureAt(buf, start);
    /* only real line/box instances carry this geometry; a text instance would decode to noise */
    if (header.type !== STRUCTURE_GRAPHIC_BOX && header.type !== STRUCTURE_GRAPHIC_LINE) return null;
    const content = findContentStart(buf, start);
    const stream = new ByteStream(buf, content);
    stream.skip(11);
    stream.u32();                                   /* dbId */
    /* the record stores y before x: (y1, x1, y2, x2), then a third anchor point */
    const y1 = stream.i16();
    const x1 = stream.i16();
    const y2 = stream.i16();
    const x2 = stream.i16();
    stream.i16();
    stream.i16();
    /* the section dividers of the diagram sheets run from slightly outside the frame to the
     * paper edge (page 4: x=490 from y=-10 to 940), so the bounds allow a small overhang */
    for (const v of [x1, y1, x2, y2]) if (v < -100 || v > 4000) return null;
    /* OrCAD keeps the pen of a graphic line in a u16 at content+114: 2 is the heavy pen the
     * sheet's section dividers are drawn with, 1 the hairline (verified against Capture's own
     * rendering of page 4, where exactly those two lines are heavy). */
    const weight = content + 116 <= header.end ? buf.readUInt16LE(content + 114) : 1;
    return { kind: header.type === STRUCTURE_GRAPHIC_BOX ? 'box' : 'line', x1, y1, x2, y2, weight };
  } catch {
    return null;
  }
}

/** Frame of the title block: `TitleBlock` (65) is a graphic instance, so its content starts with
 * 8 unused bytes, the symbol name and a dbId, followed by six i16 coordinates.
 *
 * The fields are `locY, locX, h, w, x1, y1`, and the two pairs mean different things:
 *   `x1, y1`  the block's position in sheet units, stored rather than computed;
 *   `w, h`    its size (370 x 101 everywhere in DS-2J0K4 and 390 x 92 in DESIGN.DSN);
 *   `locY, locX` are zero in every record of this design.
 * So the block's frame is (x1, y1)-(x1+w, y1+h): a 15200x9700 sheet with the block at 1130,850
 * ends at 1500,951, which is exactly where the sheet frame's lower-right corner sits.
 *
 * The earlier version measured the block as a fixed 370x101 at 1130,850 and only accepted that, so
 * the three non-A4 sheets of DS-2J0K4 (22000x12000 at 1810,1080; 20200x15200 at 1628,1391;
 * 15200x11000 at 1130,980) were rejected and fell back to a default box - the 18-sheet design lost
 * its title block on exactly those pages. The plausibility test is now relative to the sheet the
 * record belongs to (it must sit inside it, and in its lower-right half), not to one paper size. */
export function readTitleBlockBox(buf: Buffer, start: number, sheet: { width: number; height: number }): TitleBlockBox | null {
  try {
    const stream = new ByteStream(buf, findContentStart(buf, start));
    stream.skip(8);
    stream.stringLenZeroTerm();
    stream.u32();
    stream.i16();                                   /* locY: zero in this design */
    stream.i16();                                   /* locX: zero in this design */
    const h = stream.i16();
    const w = stream.i16();
    const x1 = stream.i16();
    const y1 = stream.i16();
    /* Both units are 1/100 inch here: the page's width/height are stored in 1/1000 inch, so the
     * sheet is width/10 by height/10 in the same units the block's corners use. (The first version of
     * this check compared 1/100-inch corners against 1/1000-inch sheet sizes and rejected every
     * block, all 18 pages.) */
    const sw = sheet.width / 10;
    const sh = sheet.height / 10;
    if (!(w >= 100 && w <= 2000 && h >= 40 && h <= 600)) return null;
    if (!(x1 >= 0 && y1 >= 0 && x1 + w <= sw + 1 && y1 + h <= sh + 1)) return null;
    /* anchored to the lower-right: the block has to reach past the middle of the sheet */
    if (x1 + w < sw * 0.5 || y1 + h < sh * 0.5) return null;
    return { x1, y1, x2: x1 + w, y2: y1 + h };
  } catch {
    return null;
  }
}

