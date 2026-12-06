/* One schematic page of an OrCAD design.
 *
 * Layout (from the reference implementation's StreamPage::read, verified against
 * DS-2J0K4 REV1.0.DSN): the stream is a single `Page` structure whose content is
 *
 *   name, pageSize               u16-length NUL-terminated strings
 *   pageSettings                 156 fixed bytes (width, height, grid ...)
 *   u16 count + TitleBlock records
 *   u16 count + T0x34 records
 *   u16 count + T0x35 records
 *   u16 count + [net name, u32 id] pairs
 *   u16 count + wire records
 *   u16 count + placed instance records
 *   u16 count + port records
 *   u16 count + global records            (each followed by 5 unknown bytes)
 *   u16 count + off-page connector records (each followed by 5 unknown bytes)
 *   u16 count + ERC object records
 *   u16 count + bus entry records
 *   u16 count + graphic instance records
 *   u16 count + records (unknown kind)
 *   u16 count + records (unknown kind)
 *
 * Milestone 1 only records where every structure lives and how big it is; the field parsers
 * for wires, parts and symbols are the next milestones and slot into this enumeration. */

import { ByteStream } from './bytes.js';
import { readStructureAt, skipStructure, type StructureHeader } from './prefix.js';
import { Structure, structureName } from './structures.js';

export interface RecordRef {
  type: number;
  name: string;
  start: number;
  end: number;
}

export interface PageSettings {
  width: number;
  height: number;
  horizontalCount: number;
  verticalCount: number;
  isMetric: boolean;
  borderDisplayed: boolean;
  titleblockDisplayed: boolean;
  /** grid reference: the four flags the page stores (13..16 in the settings, 1/0),
   * matching Capture's Design Template "Grid Ref ..." settings */
  gridRefDisplayed: boolean;
  gridRefPrinted: boolean;
  ansiGridRefs: boolean;
  /** the band the reference letters/numbers are drawn in, in page units (1/1000 inch);
   * the page settings store them as u32 at offset 44 / 48 (100 on every sheet of this design) */
  horizontalWidth: number;
  verticalWidth: number;
  /** first reference character of each axis (offset 64 = horizontal, 72 = vertical). "A" (65) on
   * this design, so the numbers start at "1" and the letters at "A" (ANSI references) */
  horizontalChar: number;
  verticalChar: number;
  /** unix seconds the page was created / last modified (the title block's Date cell prints the
   * modification day: the reference print of "03 Block Diagram" shows 2026-06-23, which is exactly
   * this stamp, while the design was modified later) */
  createDate: number;
  modifyDate: number;
}

export interface OrcadPage {
  name: string;
  pageSize: string;
  settings: PageSettings;
  header: StructureHeader;
  /** the raw page stream; record readers take offsets from this buffer */
  buffer: Buffer;
  titleBlocks: RecordRef[];
  /** title block symbol instances (structure 52), one per title block annotation */
  t34: RecordRef[];
  t35: RecordRef[];
  wires: RecordRef[];
  placedInstances: RecordRef[];
  ports: RecordRef[];
  globals: RecordRef[];
  offPageConnectors: RecordRef[];
  ercObjects: RecordRef[];
  busEntries: RecordRef[];
  graphics: RecordRef[];
  extras: RecordRef[];
  nets: { name: string; id: number }[];
  /** bytes left when every list had been read (0 = layout fully understood) */
  trailingBytes: number;
}

export const PAGE_SETTINGS_SIZE = 156;

function ref(header: StructureHeader): RecordRef {
  return { type: header.type, name: structureName(header.type), start: header.start, end: header.end };
}

/** A dashed rectangle (structure 57) or ellipse (58). The geometry sits at the *end* of the
 * record, right before a 16 byte tail: eleven i32 in the order (y1, x1), (y2, x2), (xa, ya) - the
 * two corners or axes and an anchor point - in top-down page units. Reading from the tail
 * backwards with every value validated as an off-paper-or-on-paper coordinate is what makes it
 * stick: reading before the preamble returns the dbId and its padding, and the padding of a
 * rectangle can look like a small coordinate pair (the first attempt accepted "1,0 - 721,716"
 * for an ellipse that sits on the right half of the sheet). The renderer turns a rectangle into a
 * dash pattern (Capture prints these contour boxes dot-dashed - page 7 groups the optional
 * capacitors in them) and an ellipse into its centre and radii. */
export function readGraphicRect(buf: Buffer, start: number): { x1: number; y1: number; x2: number; y2: number } | null {
  try {
    const end = readStructureAt(buf, start).end;
    /* the geometry is the last i32 triple before the closing preamble: search back over the
     * records' trailing padding (both 2 and 3 pad words occur) */
    for (let back = 32; back <= 72; back++) {
      const pos = end - back;
      if (pos < start) break;
      const y1 = buf.readInt32LE(pos), x1 = buf.readInt32LE(pos + 4);
      const y2 = buf.readInt32LE(pos + 8), x2 = buf.readInt32LE(pos + 12);
      const inside = (n: number): boolean => n >= -200 && n <= 2600;
      if (![x1, y1, x2, y2].every(inside)) continue;
      const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
      if (w < 10 || h < 10 || w > 3000 || h > 1600) continue;
      return { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) };
    }
    return null;
  } catch {
    return null;
  }
}

/** The 156 bytes of page settings; only the fields the renderer needs are decoded. */
function readPageSettings(stream: ByteStream): PageSettings {
  const start = stream.offset;
  const createDate = stream.u32();
  const modifyDate = stream.u32();
  stream.skip(16);                                  /* unknown, mostly zero */
  const width = stream.u32();
  const height = stream.u32();
  stream.u32();                                     /* pinToPin */
  stream.skip(2);
  const horizontalCount = stream.u16();
  const verticalCount = stream.u16();
  stream.skip(2);
  const horizontalWidth = stream.u32();             /* band width for the horizontal refs */
  const verticalWidth = stream.u32();               /* band width for the vertical refs */
  stream.skip(4 * 12);                              /* unknown, mostly zero */
  const horizontalChar = stream.u32();              /* first horizontal reference char (65 = "A") */
  stream.skip(4);
  stream.u32();                                     /* horizontalAscending */
  const verticalChar = stream.u32();                /* first vertical reference char */
  stream.skip(4);
  stream.u32();                                     /* verticalAscending */
  const isMetric = stream.u32() !== 0;
  const borderDisplayed = stream.u32() !== 0;
  stream.u32();                                     /* borderPrinted */
  const gridRefDisplayed = stream.u32() !== 0;
  const gridRefPrinted = stream.u32() !== 0;
  const titleblockDisplayed = stream.u32() !== 0;
  stream.u32();                                     /* titleblockPrinted */
  const ansiGridRefs = stream.u32() !== 0;
  const consumed = stream.offset - start;
  if (consumed !== PAGE_SETTINGS_SIZE) {
    throw new Error(`DSN: 页面设置应为 ${PAGE_SETTINGS_SIZE} 字节，实际 ${consumed} 字节`);
  }
  return {
    width, height, horizontalCount, verticalCount, isMetric, borderDisplayed, titleblockDisplayed,
    gridRefDisplayed, gridRefPrinted, ansiGridRefs, horizontalWidth, verticalWidth,
    horizontalChar, verticalChar, createDate, modifyDate
  };
}

/** Read `count` structures of one list, skipping their contents.
 * Only the extent of a record matters for milestone 1, and that always comes from its first
 * long prefix; a record without a preamble between prefixes and content is normal here.
 * The record type is not asserted: OrCAD mixes instance kinds in one list (a placed instance
 * list also carries drawn instances), and a desync is caught by the page trailing check. */
function readRecordList(stream: ByteStream, label: string, trailer = 0): RecordRef[] {
  const count = stream.u16();
  const out: RecordRef[] = [];
  for (let i = 0; i < count; i++) {
    let header;
    try {
      header = skipStructure(stream);
    } catch (err) {
      throw new Error(`DSN: ${label} 第 ${i + 1}/${count} 条解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
    out.push(ref(header));
    if (trailer) stream.skip(trailer);
  }
  return out;
}

export function readPageStream(buf: Buffer): OrcadPage {
  const stream = new ByteStream(buf);
  const header = readStructureAt(buf, 0);
  if (header.type !== Structure.Page) throw new Error(`DSN: 页流应以 Page 开头，实际 ${structureName(header.type)}`);
  if (!header.verified) throw new Error('DSN: Page 结构缺少前导码');
  stream.seek(header.contentStart);

  const name = stream.stringLenZeroTerm();
  const pageSize = stream.stringLenZeroTerm();
  const settings = readPageSettings(stream);

  const titleBlocks = readRecordList(stream, 'TitleBlock');
  const t34 = readRecordList(stream, 'T0x34');
  const t35 = readRecordList(stream, 'T0x35');

  const netCount = stream.u16();
  const nets: { name: string; id: number }[] = [];
  for (let i = 0; i < netCount; i++) nets.push({ name: stream.stringLenZeroTerm(), id: stream.u32() });

  const wires = readRecordList(stream, 'Wire');
  const placedInstances = readRecordList(stream, 'PlacedInstance');
  const ports = readRecordList(stream, 'Port');
  const globals = readRecordList(stream, 'Global', 5);
  const offPageConnectors = readRecordList(stream, 'OffPageConnector', 5);
  const ercObjects = readRecordList(stream, 'ERCObject');
  const busEntries = readRecordList(stream, 'BusEntry');
  const graphics = readRecordList(stream, 'Graphic');
  const extra10 = readRecordList(stream, '未知列表 1');
  const extra11 = readRecordList(stream, '未知列表 2');

  return {
    name,
    pageSize,
    settings,
    header,
    buffer: buf,
    titleBlocks,
    t34,
    t35,
    wires,
    placedInstances,
    ports,
    globals,
    offPageConnectors,
    ercObjects,
    busEntries,
    graphics,
    extras: [...extra10, ...extra11],
    nets,
    trailingBytes: header.end - stream.offset
  };
}
