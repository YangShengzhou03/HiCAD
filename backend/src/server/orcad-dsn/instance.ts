/* Placed parts and their pin instances on a schematic page.
 *
 * `PlacedInstance` (13) layout: 8 skip, symbol name, u32 dbId, 8 skip, i16 locX, i16 locY,
 * then [colour][rotation 0..3][0x0d][flags], u16 propCount + props, 1 skip, reference string,
 * 14 skip, u16 pinCount + T0x10 pin instances, source package string, 2 skip.
 *
 * Only what the renderer needs is decoded, and every field is validated before it is returned:
 * several records in the same list use a slightly different header, so a mis-read must never
 * become a bogus symbol name or an instance far outside the sheet. */

import { ByteStream, decodeText, isTextual } from './bytes.js';
import { findContentStart, readStructureAt } from './prefix.js';

export interface PartInstance {
  /** symbol/package name referenced by this instance */
  name: string;
  reference: string;
  x: number;
  y: number;
  sourcePackage: string;
  /** 0..3 = 0/90/180/270 degrees, counted clockwise around the symbol centre */
  rotation: number;
  /** mirrored symbol (reflected through the vertical axis of its centre before rotation) */
  mirror: boolean;
  /** the raw transform byte as stored. Some records carry 4..7 here (a second layout variant
   * whose bit meaning differs: bit 0 angle, bit 1 mirror); the renderer resolves those against
   * the pin instances before drawing, so keep the raw value. */
  transformByte: number;
}

/** T0x10 pin instance: the pin number and the absolute page position of its connection point. */
export interface PinInstance {
  number: number;
  x: number;
  y: number;
}

const MAX_COORD = 3000;
const STRUCTURE_PIN_INSTANCE = 16;

export function readPartInstance(buf: Buffer, start: number): PartInstance {
  const contentStart = findContentStart(buf, start);
  const attempt = (skipExtra: number): PartInstance => {
    const stream = new ByteStream(buf, contentStart);
    stream.skip(skipExtra);
    stream.skip(8);
    const name = stream.stringLenZeroTerm();
    if (!/^[\x20-\x7e]{2,64}(\.Normal)?$/.test(name)) throw new Error('实例名无效');
    stream.u32();
    stream.skip(8);
    const x = stream.i16();
    const y = stream.i16();
    if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) throw new Error('实例坐标越界');
    /* [colour(48=Default)][transform][0x0d][flags]; bit 2 of the flags byte mirrors.
     * The transform byte is 0..3 on most records, but a second layout variant stores 4..7 where
     * bit 0 is the 90-degree step and bit 1 the mirror (established against the pin instances:
     * byte 4 -> 0 deg, 5 -> 90 deg, 7 -> 90 deg + mirror on distinguishable symbols). */
    stream.u8();
    const transformByte = stream.u8();
    if (transformByte > 7) throw new Error('实例旋转值异常');
    const rotation = transformByte < 4 ? transformByte : (transformByte & 1);
    stream.u8();
    const flagByte = stream.u8();
    const mirror = transformByte < 4 ? (flagByte & 0x04) !== 0 : (transformByte & 0x02) !== 0;
    const propCount = stream.u16();
    if (propCount > 200) throw new Error('属性数异常');
    for (let i = 0; i < propCount; i++) stream.seek(readStructureAt(buf, stream.offset).end);
    stream.skip(1);
    const reference = stream.stringLenZeroTerm();
    stream.skip(14);
    const pinCount = stream.u16();
    if (pinCount > 500) throw new Error('引脚数异常');
    for (let i = 0; i < pinCount; i++) stream.seek(readStructureAt(buf, stream.offset).end);
    const sourcePackage = stream.stringLenZeroTerm();
    return { name, reference, x, y, sourcePackage, rotation, mirror, transformByte };
  };

  /* Three observed sub-layouts: name right away, name after one extra u32 pair, name after two
   * (records that start with a length/offset header). The first variant that validates wins. */
  let lastError: unknown = null;
  for (const skipExtra of [0, 8, 16]) {
    try {
      return attempt(skipExtra);
    } catch (err) {
      lastError = err;
    }
  }
  /* Last resort: the header differs, but the tail after the symbol name is the same everywhere.
   * Find the length-prefixed "...Normal" name inside the record and parse the fields after it. */
  const located = findNameInRecord(buf, contentStart, start);
  if (located) return located;
  throw lastError instanceof Error ? lastError : new Error('实例记录无法解析');
}

/** Locate a `u16 len + "xxx.Normal" + NUL` inside one record and decode the tail after it. */
function findNameInRecord(buf: Buffer, contentStart: number, recordStart: number): PartInstance | null {
  const end = readStructureAt(buf, recordStart).end;
  for (let pos = contentStart; pos + 4 < end; pos++) {
    const len = buf.readUInt16LE(pos);
    if (len < 6 || len > 64 || pos + 2 + len >= end) continue;
    const text = decodeText(buf.subarray(pos + 2, pos + 2 + len));
    if (!isTextual(text) || !/\.Normal$/i.test(text)) continue;
    if (buf[pos + 2 + len] !== 0) continue;
    /* the length prefix of these records sometimes starts a few bytes before the name, so the
     * decoded run carries control bytes in front of it. The fields after the NUL are unaffected,
     * so keep the printable run that ends in ".Normal" instead of dropping the record - otherwise
     * the part loses its symbol and is drawn as nothing. */
    const suffix = text.toLowerCase().lastIndexOf('.normal');
    let from = suffix >= 0 ? suffix : text.length;
    while (from > 0 && /[\x20-\x7e]/.test(text[from - 1])) from--;
    const cleanName = text.slice(from, suffix >= 0 ? suffix + 7 : text.length);
    /* a name that still does not look like one keeps the raw run: the tail below is what decides
     * whether this candidate is the real one */
    const name = /^[\x20-\x7e]{2,48}\.Normal$/i.test(cleanName) ? cleanName : text;
    try {
      const stream = new ByteStream(buf, pos + 2 + len + 1);
      stream.u32();                                 /* dbId */
      stream.skip(8);
      const x = stream.i16();
      const y = stream.i16();
      if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) continue;
      stream.u8();
      const transformByte = stream.u8();
      if (transformByte > 7) continue;
      const rotation = transformByte < 4 ? transformByte : (transformByte & 1);
      stream.u8();
      const flagByte = stream.u8();
      const mirror = transformByte < 4 ? (flagByte & 0x04) !== 0 : (transformByte & 0x02) !== 0;
      const propCount = stream.u16();
      if (propCount > 200) continue;
      for (let i = 0; i < propCount; i++) stream.seek(readStructureAt(buf, stream.offset).end);
      stream.skip(1);
      const reference = stream.stringLenZeroTerm();
      return { name, reference, x, y, sourcePackage: '', rotation, mirror, transformByte };
    } catch {
      continue;
    }
  }
  return null;
}

/** Pin instances of a placed part (T0x10, structure 16): pin number + absolute connection point.
 * The list lives inside the placed-instance record, so records are located by structure type. */
export function readPinInstances(buf: Buffer, start: number): PinInstance[] {
  const end = readStructureAt(buf, start).end;
  const out: PinInstance[] = [];
  for (let pos = start + 9; pos + 20 < end; pos++) {
    if (buf[pos] !== STRUCTURE_PIN_INSTANCE) continue;
    try {
      const header = readStructureAt(buf, pos);
      if (header.type !== STRUCTURE_PIN_INSTANCE) continue;
      const stream = new ByteStream(buf, findContentStart(buf, pos));
      const number = stream.u16();
      const x = stream.i16();
      const y = stream.i16();
      if (number > 0 && Math.abs(x) <= MAX_COORD && Math.abs(y) <= MAX_COORD) out.push({ number, x, y });
      pos = header.end - 1;
    } catch { /* not a pin instance */ }
  }
  return out;
}
