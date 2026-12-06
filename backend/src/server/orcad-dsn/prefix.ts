/* The record container of an OrCAD DSN stream.
 *
 * Every structure starts with prefixes that carry its type and extent:
 *
 *   long prefix    [type u8][size u32][00000000]   9 bytes; size counts everything after it
 *   short prefix   [type u8][size i16]              3 bytes; last prefix, -1 = unknown size
 *
 * then an optional preamble FF E4 5C 39 + u32 dataLen + dataLen bytes, then the content.
 *
 * The first long prefix alone gives where a structure ends (start + 9 + size), which is all
 * the milestone-1 walker needs. The number of long prefixes only decides where the content
 * begins, and that is resolved by looking for the preamble marker. */

import { ByteStream } from './bytes.js';

export const PREAMBLE_MAGIC = [0xff, 0xe4, 0x5c, 0x39];

export interface StructureHeader {
  /** structure type id, see structures.ts */
  type: number;
  /** absolute offset of the first prefix */
  start: number;
  /** first byte after the whole structure */
  end: number;
  /** first byte of the content (after prefixes and preamble) */
  contentStart: number;
  /** number of long prefixes before the short one */
  prefixes: number;
  /** size carried by the short prefix (-1 when unknown) */
  shortSize: number;
  /** true when the preamble marker followed the prefixes (the normal case) */
  verified: boolean;
}

/** End offset of the structure that starts at `start` (its first long prefix). */
export function structureEnd(buf: Buffer, start: number): number {
  if (start + 9 > buf.length) throw new Error(`DSN: 结构头越界 @0x${start.toString(16)}`);
  return start + 9 + buf.readUInt32LE(start + 1);
}

function preambleMagicAt(buf: Buffer, offset: number): boolean {
  if (offset + PREAMBLE_MAGIC.length > buf.length) return false;
  for (let i = 0; i < PREAMBLE_MAGIC.length; i++) if (buf[offset + i] !== PREAMBLE_MAGIC[i]) return false;
  return true;
}

/** Total length of the preamble at `offset` (0 when there is none). */
export function preambleLength(buf: Buffer, offset: number): number {
  if (!preambleMagicAt(buf, offset) || offset + 8 > buf.length) return 0;
  return 8 + buf.readUInt32LE(offset + 4);
}

/**
 * Read the header of the structure at `start`: its extent from the first long prefix, and its
 * content start by trying 1..10 long prefixes until the preamble marker lines up. Structures
 * without a preamble fall back to the shortest prefix run; the extent stays reliable.
 */
export function readStructureAt(buf: Buffer, start: number): StructureHeader {
  const type = buf[start];
  const end = structureEnd(buf, start);
  if (end > buf.length) throw new Error(`DSN: 结构 @0x${start.toString(16)} 长度越界（end=0x${end.toString(16)}）`);

  for (let prefixes = 1; prefixes <= 10; prefixes++) {
    const shortAt = start + prefixes * 9;
    const afterPrefixes = shortAt + 3;
    if (afterPrefixes > end) break;
    if (buf[shortAt] !== type) continue;              /* short prefix repeats the type */
    const pre = preambleLength(buf, afterPrefixes);
    if (pre > 0 && afterPrefixes + pre <= end) {
      return {
        type, start, end,
        contentStart: afterPrefixes + pre,
        prefixes,
        shortSize: buf.readInt16LE(shortAt + 1),
        verified: true
      };
    }
  }

  return { type, start, end, contentStart: Math.min(start + 12, end), prefixes: 1, shortSize: -1, verified: false };
}

/** Move the stream past the structure at its current offset (optionally checking its type). */
export function skipStructure(stream: ByteStream, expected?: number[]): StructureHeader {
  const header = readStructureAt(stream.buffer, stream.offset);
  if (expected && !expected.includes(header.type)) {
    throw new Error(`DSN: 期望结构类型 ${expected.join('/')}，实际 ${header.type} @0x${header.start.toString(16)}`);
  }
  stream.seek(header.end);
  return header;
}

/**
 * Where the content of a record starts. Most records carry a preamble right after the prefix
 * run, which readStructureAt finds; the ones that do not (title blocks, for instance) only
 * need the little scan below, because their content begins immediately after the prefixes.
 */
export function findContentStart(buf: Buffer, start: number): number {
  const header = readStructureAt(buf, start);
  if (header.verified) return header.contentStart;
  /* scan a small window after the shortest possible prefix run for the preamble marker */
  const from = start + 12;
  const to = Math.min(start + 96, header.end);
  for (let pos = from; pos < to; pos++) {
    const pre = preambleLength(buf, pos);
    if (pre > 0 && pos + pre <= header.end) return pos + pre;
  }
  return header.contentStart;
}
