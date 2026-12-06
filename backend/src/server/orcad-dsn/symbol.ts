/* Symbol definitions: the graphics an OrCAD library part draws, with both the shapes and the
 * pin lines. A design carries its own library in the `Cache`/`Library` streams, so a DSN opens
 * without any Cadence installation.
 *
 * Layouts are from the reference implementation (StructLibraryPart.cpp, StructSthInPages0.cpp,
 * StructSymbolPin.cpp); the record container handling lives in prefix.ts. */

import { ByteStream } from './bytes.js';
import { findContentStart, preambleLength, readStructureAt } from './prefix.js';
import { readPrimitive, type Shape } from './primitive.js';

export const STRUCTURE_LIBRARY_PART = 24;
export const STRUCTURE_STH_IN_PAGES_0 = 2;
export const STRUCTURE_SYMBOL_PIN_SCALAR = 26;
export const STRUCTURE_SYMBOL_PIN_BUS = 27;

export interface SymbolPin {
  name: string;
  /** the pin's number when the record carries one (OrCAD prints it next to the pin line) */
  number?: number;
  /** pin end that touches the symbol body */
  start: { x: number; y: number };
  /** pin end that touches the wire (the connection point) */
  hot: { x: number; y: number };
}

export interface SymbolDef {
  name: string;
  library: string;
  color: number;
  shapes: Shape[];
  /** pins with their own line geometry; drawn on top of the symbol shapes */
  pins: SymbolPin[];
  /** bounding-box centre of the whole symbol: OrCAD rotates and mirrors a placed part around
   * this point, not around its origin (verified against the pin instances of the design) */
  centre: { x: number; y: number };
  /** the symbol's own display settings (OrCAD: Property Sheet -> Part Properties); defaults
   * match the reference implementation, which assumes both are visible */
  pinNameVisible: boolean;
  pinNumberVisible: boolean;
  pinNameRotate: boolean;
}

/** Bounding-box centre over the symbol's shapes and pins. */
export /* OrCAD rotates and mirrors a placed part about the symbol's own origin. The previous code used the
 * bounding-box centre, which is the same point for a symbol drawn symmetrically about the origin - most
 * small two-pin parts - and wrong for every asymmetric one. Measured over the 554 placed parts of
 * DS-2J0K4 that have at least two pins (tools/centre-convention.mjs): rotating about the origin puts
 * 548 parts' pins exactly on their pin instances, the bounding box only 367, and the mean error drops
 * from 49.0 to 3.9 units. */
function centreOf(_shapes: Shape[], _pins: SymbolPin[]): { x: number; y: number } {
  return { x: 0, y: 0 };
}

/** The bounding-box centre of a symbol. Exported so the convention test (tools/centre-convention.mjs)
 * can compare it with the origin rule, and so a caller that wants the shape extent need not
 * recompute it. It is NOT the transform centre: see centreOf. */
export function boundingCentreOf(shapes: Shape[], pins: SymbolPin[]): { x: number; y: number } {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  const add = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    x1 = Math.min(x1, x); y1 = Math.min(y1, y);
    x2 = Math.max(x2, x); y2 = Math.max(y2, y);
  };
  for (const s of shapes) {
    if (s.kind === 'line' || s.kind === 'rect' || s.kind === 'ellipse' || s.kind === 'arc') {
      add(s.x1, s.y1); add(s.x2, s.y2);
    } else if (s.kind === 'polyline') {
      for (const q of s.pts) add(q.x, q.y);
    } else if (s.kind === 'text') {
      add(s.x, s.y);
    }
  }
  for (const p of pins) { add(p.start.x, p.start.y); add(p.hot.x, p.hot.y); }
  if (!Number.isFinite(x1) || !Number.isFinite(x2)) return { x: 0, y: 0 };
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

/**
 * Read `count` primitives starting at the stream position, never past `end`. Primitive records
 * are usually back to back, but a few carry extra bytes after the preamble, so when the next two
 * bytes are not a primitive prefix the reader looks a short way ahead and resynchronises.
 * Throws when a primitive cannot be decoded at all, which is how the scanners reject a false
 * positive structure header.
 */
export function readShapes(buf: Buffer, stream: ByteStream, count: number, end: number): Shape[] {
  const shapes: Shape[] = [];
  let skipped = 0;
  for (let i = 0; i < count; i++) {
    let read = readPrimitive(buf, stream.offset);
    if (!read || !read.shape) {
      /* Recover by scanning forward for the next primitive that does decode. A whole symbol must
       * not be thrown away because one of its primitives is unsupported (that is how every diode
       * and transistor body went missing): the rest of the outline is still worth drawing. */
      let resumed: typeof read = null;
      for (let probe = stream.offset + 1; probe < Math.min(stream.offset + 400, end - 1); probe++) {
        const again = readPrimitive(buf, probe);
        if (again && again.shape) { resumed = again; break; }
      }
      if (!resumed) {
        skipped = count - i;
        break;
      }
      skipped++;
      read = resumed;
    }
    if (!read || !read.shape || read.next <= stream.offset || read.next > end) {
      skipped = count - i;
      break;
    }
    shapes.push(read.shape);
    stream.seek(read.next);
  }
  if (skipped) {
    /* a symbol whose primitives could not be located at all is reported as missing; one with a
     * few unsupported primitives keeps the shapes that were decoded */
    if (!shapes.length) throw new Error(`第 1/${count} 个基元无法解析`);
  }
  return shapes;
}

/** Pins follow the primitives: a u16 count, then SymbolPinScalar(26)/SymbolPinBus(27) records
 * holding the pin name and its start/hot connection points. A few symbols keep a little padding
 * between the two blocks, so the block start is located by shape rather than by offset. */
export function readPins(buf: Buffer, from: number, end: number): { pins: SymbolPin[]; end: number } {
  for (let probe = from; probe < Math.min(from + 64, end - 2); probe++) {
    const count = buf.readUInt16LE(probe);
    if (count < 1 || count > 400) continue;
    try {
      let at = probe + 2;
      const pins: SymbolPin[] = [];
      for (let i = 0; i < count; i++) {
        const header = readStructureAt(buf, at);
        if (header.type !== STRUCTURE_SYMBOL_PIN_SCALAR && header.type !== STRUCTURE_SYMBOL_PIN_BUS) {
          throw new Error('不是引脚');
        }
        const ps = new ByteStream(buf, findContentStart(buf, at));
        const name = ps.stringLenZeroTerm();
        const start = { x: ps.i32(), y: ps.i32() };
        const hot = { x: ps.i32(), y: ps.i32() };
        /* The number sits behind the geometry as a short string ("21") - or before the name in
         * some library versions - so the record's own bytes are searched for a decimal run, and
         * the pin keeps it only when it is a plain 1-3 digit number. A symbol pin without one
         * still matches its instance by hot point. */
        const number = readPinNumber(buf, findContentStart(buf, at), header.end, name);
        pins.push({ name, number, start, hot });
        at = header.end;
      }
      return { pins, end: at };
    } catch { /* try the next offset */ }
  }
  return { pins: [], end: from };
}

/** The pin number stored with a symbol pin, if the record carries one: a u16-length run of
 *  digits inside the pin record. The geometry (four i32) always precedes the strings, so the
 *  search is limited to the record's own bytes. */
function readPinNumber(buf: Buffer, content: number, end: number, name: string): number | undefined {
  for (let pos = content; pos + 4 < end; pos++) {
    const len = buf.readUInt16LE(pos);
    if (len < 1 || len > 3) continue;
    if (pos + 2 + len >= end) continue;
    const raw = buf.subarray(pos + 2, pos + 2 + len).toString('latin1');
    if (!/^\d{1,3}$/.test(raw)) continue;
    if (buf[pos + 2 + len] !== 0) continue;
    const value = Number(raw);
    /* pin 0 does not exist in a schematic, and the text must not be the name itself */
    if (value >= 1 && value <= 999 && name !== raw) return value;
  }
  return undefined;
}

/**
 * The pin names/numbers visible flags live in the symbol's `GeneralProperties`, which follows the
 * symbol display properties and is introduced by a preamble:
 *
 *   u16 displayPropCount, displayProp structures, preamble, 4 strings, u8 flags, u8 zero
 *
 * Bit 0 of the flags is "pin name visible", bit 1 "pin name rotated", bit 2 is "pin number
 * hidden" (inverted), exactly as the reference implementation reads them.
 */
export function readPinDisplaySettings(buf: Buffer, from: number, end: number):
  { pinNameVisible: boolean; pinNumberVisible: boolean; pinNameRotate: boolean } | null {
  if (from + 2 > end) return null;
  const displayCount = buf.readUInt16LE(from);
  if (displayCount > 200) return null;
  let at = from + 2;
  try {
    for (let i = 0; i < displayCount; i++) {
      const header = readStructureAt(buf, at);
      if (header.end <= at || header.end > end) return null;
      at = header.end;
    }
  } catch { return null; }
  for (let probe = at; probe < Math.min(at + 24, end); probe++) {
    const preamble = preambleLength(buf, probe);
    if (preamble <= 0 || probe + preamble >= end) continue;
    try {
      const ps = new ByteStream(buf, probe + preamble);
      ps.stringLenZeroTerm();                      /* implementation path */
      ps.stringLenZeroTerm();                      /* implementation */
      ps.stringLenZeroTerm();                      /* reference prefix */
      ps.stringLenZeroTerm();                      /* part value */
      const flags = ps.u8();
      if ((flags & 0xc0) !== 0) continue;
      const pinBits = flags & 0x07;
      return {
        pinNameVisible: (pinBits & 0x01) !== 0,
        pinNameRotate: (pinBits & 0x02) !== 0,
        pinNumberVisible: (pinBits & 0x04) === 0
      };
    } catch { /* try the next preamble candidate */ }
  }
  return null;
}

/** `LibraryPart` (24): name, source library, 4 unused bytes, primitive count, primitives, pins. */
export function readLibraryPart(buf: Buffer, start: number): (SymbolDef & { end: number }) | null {
  const header = readStructureAt(buf, start);
  if (header.type !== STRUCTURE_LIBRARY_PART) return null;
  const stream = new ByteStream(buf, findContentStart(buf, start));
  const name = stream.stringLenZeroTerm();
  if (!name || !/^[\x20-\x7e]{1,64}$/.test(name)) return null;
  /* Records that carry the record preamble are the normal case. A few symbol definitions in the
   * Cache are written without it; those are only trusted when the name is unmistakably a symbol
   * name, which keeps random 0x18 bytes in the stream from turning into symbols. */
  /* Unverified records are the normal case for the label symbols (VCC_BAR, GND, OFFPAGELEFT-L, PORT*-R ...):
   * they carry no preamble, so `verified` is false, and their names have no `.Normal` suffix - the guard used
   * to drop every one of them, which is why the 493 labels had no geometry to draw. A name that looks like a
   * label symbol and a record that yields at least one shape is accepted instead. */
  const looksLikeLabel = /^[A-Z][A-Z0-9_\- ]{1,39}$/.test(name);
  if (!header.verified && !/\.Normal$/i.test(name) && !looksLikeLabel) return null;
  const library = stream.stringLenZeroTerm();
  stream.skip(4);
  const count = stream.u16();
  if (count > 5000) return null;
  const shapes = readShapes(buf, stream, count, header.end);
  if (!shapes.length) return null;
  const pinBlock = readPins(buf, stream.offset, header.end);
  const settings = readPinDisplaySettings(buf, pinBlock.end, header.end);
  return {
    name, library, color: 48, shapes, pins: pinBlock.pins,
    centre: centreOf(shapes, pinBlock.pins),
    pinNameVisible: settings ? settings.pinNameVisible : true,
    pinNumberVisible: settings ? settings.pinNumberVisible : true,
    pinNameRotate: settings ? settings.pinNameRotate : false,
    end: header.end
  };
}

/** `SthInPages0` (2): name, source library, colour, primitive count, primitives. */
export function readSthInPages0(buf: Buffer, start: number): (SymbolDef & { end: number }) | null {
  const header = readStructureAt(buf, start);
  if (header.type !== STRUCTURE_STH_IN_PAGES_0 || !header.verified) return null;
  const stream = new ByteStream(buf, findContentStart(buf, start));
  const name = stream.stringLenZeroTerm();
  if (!name || !/^[\x20-\x7e]+$/.test(name)) return null;
  const library = stream.stringLenZeroTerm();
  const color = stream.u32();
  const count = stream.u16();
  if (count > 5000) return null;
  const shapes = readShapes(buf, stream, count, header.end);
  if (!shapes.length) return null;
  return {
    name, library, color, shapes, pins: [], centre: centreOf(shapes, []),
    pinNameVisible: true, pinNumberVisible: true, pinNameRotate: false,
    end: header.end
  };
}
