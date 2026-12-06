/* Graphic primitives stored inside a symbol (SthInPages0) or a graphic instance.
 *
 * A primitive has no structure prefixes; the record is
 *
 *   [type u8][type u8][byteLength u32][00000000][fields ...][preamble]
 *
 * and the preamble (FF E4 5C 39 + u32 length) sits at the END, unlike a structure's preamble,
 * which comes before the content. byteLength counts from the length field itself up to the
 * preamble, so the record ends at (length field offset + byteLength).
 *
 * Field layouts are taken from the reference implementation (Werni2A/OpenOrCadParser,
 * src/Primitives/*.cpp). Every primitive has four zero bytes between the length and its fields:
 *
 *   Line      32B: i32 x1 y1 x2 y2, u32 style, u32 width              (24B without style/width)
 *   Rect      24/32/40B: i32 x1 y1 x2 y2 [, style, width[, fill, hatch]]
 *   Ellipse   24/32/40B: same as Rect
 *   Arc       40/48B: i32 x1 y1 x2 y2, i32 startX startY endX endY [, style, width]
 *   Polyline  10+4n / 18+4n B: [style, width,] u16 count, count x (u16 y, u16 x)
 *   Polygon   10+4n / 18+4n / 26+4n B: like Polyline [, fill, hatch]
 *   Text      31+len B stored: i32 locX locY x2 y2 x1 y1, u16 font, u16 pad, u16 len, text, NUL
 *
 * Coordinates are relative to the symbol origin, in 1/100 inch units, the same as wires. */

import { preambleLength } from './prefix.js';

export const PRIM = {
  Rect: 40, Line: 41, Arc: 42, Ellipse: 43, Polygon: 44, Polyline: 45,
  CommentText: 46, Bitmap: 47, SymbolVector: 48, Bezier: 87
} as const;

export type Shape =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'rect'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'ellipse'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'arc'; x1: number; y1: number; x2: number; y2: number; sx: number; sy: number; ex: number; ey: number }
  | { kind: 'polyline'; pts: { x: number; y: number }[]; closed: boolean }
  | { kind: 'text'; x: number; y: number; x1: number; y1: number; x2: number; y2: number; text: string };

/** Read the point list of a Polyline/Polygon: the version decides whether style/width and
 * fill/hatch sit in front of the u16 point count, so the layout is identified by checking the
 * length that each candidate implies. */
function readPointList(
  buf: Buffer, from: number, end: number, extraLengths: number[]
): { pts: { x: number; y: number }[]; closed: boolean } | null {
  const fields = end - from;
  for (const extra of extraLengths) {
    const countAt = from + extra;
    if (countAt + 2 > end) continue;
    const count = buf.readUInt16LE(countAt);
    if (count < 2 || count > 4096) continue;
    if (extra + 2 + 4 * count !== fields) continue;
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < count; i++) {
      /* Point::read in the reference reads y first, then x */
      const y = buf.readUInt16LE(countAt + 2 + i * 4);
      const x = buf.readUInt16LE(countAt + 4 + i * 4);
      pts.push({ x, y });
    }
    return { pts, closed: false };
  }
  return null;
}

/** Read one primitive at `offset`; returns the shape and where the next primitive begins. */
export function readPrimitive(buf: Buffer, offset: number): { shape: Shape | null; next: number } | null {
  if (offset + 10 > buf.length) return null;
  const type = buf[offset];
  if (buf[offset + 1] !== type) return null;
  const lengthAt = offset + 2;
  const length = buf.readUInt32LE(lengthAt);
  if (length < 8 || length > 1 << 20) return null;

  /* the length field of a text record excludes the length itself and the four zero bytes */
  const isText = type === PRIM.CommentText;
  const end = lengthAt + length + (isText ? 8 : 0);
  if (end > buf.length) return null;

  /* fields start after the length and the four zero bytes every primitive carries */
  const from = lengthAt + 8;
  if (from > end) return null;
  const i32 = (at: number): number => (at + 4 <= end ? buf.readInt32LE(at) : 0);
  let shape: Shape | null = null;

  try {
    switch (type) {
      case PRIM.Line: {
        if (end - from < 16) return null;
        shape = { kind: 'line', x1: i32(from), y1: i32(from + 4), x2: i32(from + 8), y2: i32(from + 12) };
        break;
      }
      case PRIM.Rect: {
        if (end - from < 16) return null;
        shape = { kind: 'rect', x1: i32(from), y1: i32(from + 4), x2: i32(from + 8), y2: i32(from + 12) };
        break;
      }
      case PRIM.Ellipse: {
        if (end - from < 16) return null;
        shape = { kind: 'ellipse', x1: i32(from), y1: i32(from + 4), x2: i32(from + 8), y2: i32(from + 12) };
        break;
      }
      case PRIM.Arc: {
        if (end - from < 32) return null;
        shape = {
          kind: 'arc',
          x1: i32(from), y1: i32(from + 4), x2: i32(from + 8), y2: i32(from + 12),
          sx: i32(from + 16), sy: i32(from + 20), ex: i32(from + 24), ey: i32(from + 28)
        };
        break;
      }
      case PRIM.Polyline: {
        /* version B puts style+width before the count, version A does not */
        const list = readPointList(buf, from, end, [8, 0]);
        if (!list) return null;
        shape = { kind: 'polyline', pts: list.pts, closed: false };
        break;
      }
      case PRIM.Polygon: {
        /* style+width, then optionally fill+hatch, then the count */
        const list = readPointList(buf, from, end, [16, 8, 0]);
        if (!list) return null;
        while (list.pts.length > 3 && list.pts[0].x === list.pts[1].x && list.pts[0].y === list.pts[1].y) list.pts.shift();
        shape = { kind: 'polyline', pts: list.pts, closed: true };
        break;
      }
      case PRIM.CommentText: {
        if (end - from < 30) return null;
        const x = i32(from), y = i32(from + 4);
        const x2 = i32(from + 8), y2 = i32(from + 12);
        const x1 = i32(from + 16), y1 = i32(from + 20);
        /* u16 font, u16 pad, u16 textLength, text, NUL */
        const textLen = buf.readUInt16LE(from + 28);
        if (textLen > 1024 || from + 30 + textLen > end) return null;
        const text = buf.subarray(from + 30, from + 30 + textLen).toString('latin1');
        shape = { kind: 'text', x, y, x1, y1, x2, y2, text };
        break;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }

  /* the preamble of a primitive follows its fields and precedes the next primitive. It is NOT always
   * part of the primitive's own length: in a `LibraryPart` (24) it is, in a `SthInPages0` (2) the
   * length covers the fields only and the preamble sits after them (verified by walking every shape
   * of a (2) symbol: the first shape's preamble was being swallowed as the next shape's type byte). */
  const preamble = preambleLength(buf, end);
  const next = end + (preamble > 0 ? preamble : 0);
  if (next <= offset) return null;
  return { shape, next };
}
