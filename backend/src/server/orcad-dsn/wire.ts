/* Wire (and bus) records of an OrCAD schematic page.
 *
 * Layout from the reference implementation (StructWire::read), verified against the sample:
 *
 *   prefixes + preamble
 *   u32 unknown, u32 id, u32 color
 *   i32 startX, i32 startY, i32 endX, i32 endY
 *   u8 unknown
 *   u16 aliasCount   + alias structures   (net name placed on this wire)
 *   u16 propCount    + symbol display property structures
 *   u32 lineWidth, u32 lineStyle
 *
 * Coordinates are in OrCAD units (1/1000 inch on the page, origin bottom-left). */

import { ByteStream } from './bytes.js';
import { findContentStart, readStructureAt } from './prefix.js';

export interface WireAlias {
  x: number;
  y: number;
  color: number;
  rotation: number;
  font: number;
  text: string;
}

export interface WireRecord {
  type: number;
  id: number;
  color: number;
  start: { x: number; y: number };
  end: { x: number; y: number };
  width: number;
  style: number;
  aliases: WireAlias[];
}

/** Read an alias record (structure 49): net name + where it sits on the wire. */
function readAlias(buf: Buffer, start: number): WireAlias {
  const content = findContentStart(buf, start);
  const stream = new ByteStream(buf, content);
  const x = stream.i32();
  const y = stream.i32();
  const color = stream.u32();
  const rotation = stream.u32();
  const font = stream.u32();
  const text = stream.stringLenZeroTerm();
  return { x, y, color, rotation, font, text };
}

/** WireScalar (20) / WireBus (21) record. */
export function readWire(buf: Buffer, start: number): WireRecord {
  const header = readStructureAt(buf, start);
  if (header.type !== 20 && header.type !== 21) throw new Error(`DSN: 结构 ${header.type} 不是导线`);
  const stream = new ByteStream(buf, findContentStart(buf, start));

  stream.u32();                                     /* unknown */
  const id = stream.u32();
  const color = stream.u32();
  const startX = stream.i32();
  const startY = stream.i32();
  const endX = stream.i32();
  const endY = stream.i32();
  stream.u8();

  const aliases: WireAlias[] = [];
  const aliasCount = stream.u16();
  for (let i = 0; i < aliasCount; i++) {
    const at = stream.offset;
    aliases.push(readAlias(buf, at));
    stream.seek(readStructureAt(buf, at).end);
  }

  const propCount = stream.u16();
  for (let i = 0; i < propCount; i++) stream.seek(readStructureAt(buf, stream.offset).end);

  const width = stream.u32();
  const style = stream.u32();

  return {
    type: header.type,
    id,
    color,
    start: { x: startX, y: startY },
    end: { x: endX, y: endY },
    width,
    style,
    aliases
  };
}
