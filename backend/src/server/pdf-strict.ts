/* PDF strictness pass.
 *
 * PDFKit embeds the glyph subset produced by fontkit, and fontkit writes the OpenType table
 * directory in its own fixed order (head, hhea, loca, maxp, cvt, prep, glyf, hmtx, fpgm).
 * The OpenType spec requires that directory to be sorted by tag, and strict font engines
 * (the ones native PDF parsers load fonts with) reject the file otherwise. The order is a
 * pure permutation of 16-byte records, so the glyph data is untouched: reorder the records,
 * repair head.checkSumAdjustment and re-emit the document with a fresh cross-reference
 * table. Everything else (content streams, page tree) is copied byte for byte. */

import { deflateSync, inflateSync } from 'node:zlib';

interface PdfObject { num: number; start: number; end: number }

const isFontProgram = (b: Buffer): boolean =>
  b.length > 200 && (['true', 'OTTO'].includes(b.subarray(0, 4).toString('latin1'))
    || (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0));

/** End offset (exclusive) of the object that starts at `at`, stream length respected:
 *  an `endobj` inside compressed data must not cut the object short. */
function objectEnd(text: string, at: number): number {
  const streamAt = text.indexOf('stream', at);
  const endobjAt = text.indexOf('endobj', at);
  if (streamAt < 0 || (endobjAt >= 0 && streamAt > endobjAt)) return endobjAt < 0 ? -1 : endobjAt + 6;
  const length = Number(/\/Length\s+(\d+)/.exec(text.slice(at, streamAt))?.[1] ?? NaN);
  if (!Number.isFinite(length)) return endobjAt < 0 ? -1 : endobjAt + 6;
  let dataAt = streamAt + 6;
  if (text[dataAt] === '\r') dataAt++;
  if (text[dataAt] === '\n') dataAt++;
  const after = text.indexOf('endobj', dataAt + length);
  return after < 0 ? -1 : after + 6;
}

function tableChecksum(buf: Buffer, offset: number, length: number): number {
  let sum = 0;
  for (let i = 0; i < length; i += 4) {
    let word = 0;
    for (let k = 0; k < 4; k++) word = (word << 8) | (i + k < length ? buf[offset + i + k] : 0);
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum;
}

interface TableRecord { tag: string; checksum: number; offset: number; length: number }

/** Put an sfnt's table directory into ascending tag order; null when it already is. */
function sortTableDirectory(font: Buffer): Buffer | null {
  const count = font.readUInt16BE(4);
  const records: TableRecord[] = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    records.push({
      tag: font.subarray(at, at + 4).toString('latin1'),
      checksum: font.readUInt32BE(at + 4),
      offset: font.readUInt32BE(at + 8),
      length: font.readUInt32BE(at + 12)
    });
  }
  const sorted = [...records].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const out = Buffer.from(font);
  const head = sorted.find((r) => r.tag === 'head' && r.length >= 12 && r.offset + 12 <= out.length);
  /* fontkit writes every table checksum as 0 and leaves the head adjustment stale: the spec
   * wants the real sums, and head's own checksum is defined with the adjustment cleared */
  if (head) out.writeUInt32BE(0, head.offset + 8);
  const checksums = sorted.map((r) => tableChecksum(out, r.offset, r.length));
  sorted.forEach((r, i) => {
    const at = 12 + i * 16;
    out.write(r.tag, at, 4, 'latin1');
    out.writeUInt32BE(checksums[i], at + 4);
    out.writeUInt32BE(r.offset, at + 8);
    out.writeUInt32BE(r.length, at + 12);
  });
  if (head) out.writeUInt32BE((0xb1b0afba - tableChecksum(out, 0, out.length)) >>> 0, head.offset + 8);
  /* nothing to re-encode when the program already was strict */
  return out.equals(font) ? null : out;
}

/** Rewrite one object; only an embedded font program is changed. */
function fixObject(raw: Buffer, text: string): Buffer {
  const streamAt = text.indexOf('stream');
  if (streamAt < 0) return raw;
  const dict = text.slice(0, streamAt);
  const length = Number(/\/Length\s+(\d+)/.exec(dict)?.[1] ?? NaN);
  if (!Number.isFinite(length) || !/\/Filter\s*\/FlateDecode/.test(dict)) return raw;
  let dataAt = streamAt + 6;
  if (text[dataAt] === '\r') dataAt++;
  if (text[dataAt] === '\n') dataAt++;
  let program: Buffer;
  try { program = inflateSync(raw.subarray(dataAt, dataAt + length)); } catch { return raw; }
  if (!isFontProgram(program)) return raw;
  const fixed = sortTableDirectory(program);
  if (!fixed) return raw;
  const body = deflateSync(fixed);
  const newDict = dict.replace(/\/Length\s+\d+/, `/Length ${body.length}`);
  return Buffer.concat([
    Buffer.from(newDict, 'latin1'), Buffer.from('stream\n', 'latin1'), body,
    Buffer.from('\nendstream\nendobj', 'latin1')
  ]);
}

/** Re-emit a PDFKit document with a strict font program and a matching xref table. */
export function strictifyPdf(input: Buffer): Buffer {
  const text = input.toString('latin1');
  const objects: PdfObject[] = [];
  const objectRe = /(\d+)\s+(\d+)\s+obj\b/g;
  let scannedTo = 0;
  let m: RegExpExecArray | null;
  while ((m = objectRe.exec(text))) {
    if (m.index < scannedTo) continue;
    const end = objectEnd(text, m.index);
    if (end < 0) break;
    objects.push({ num: Number(m[1]), start: m.index, end });
    scannedTo = end;
    objectRe.lastIndex = end;
  }
  if (!objects.length) return input;

  const trailerAt = text.lastIndexOf('trailer');
  const startxrefAt = text.lastIndexOf('startxref');
  if (trailerAt < 0 || startxrefAt < trailerAt) return input;
  const trailer = text.slice(trailerAt + 'trailer'.length, startxrefAt).trim();

  const pieces: Buffer[] = [];
  const offsets = new Map<number, number>();
  const head = input.subarray(0, objects[0].start);
  pieces.push(head);
  let length = head.length;
  let changed = false;
  for (const o of objects) {
    const raw = input.subarray(o.start, o.end);
    const object = fixObject(raw, text.slice(o.start, o.end));
    if (object !== raw) changed = true;
    offsets.set(o.num, length);
    pieces.push(object);
    length += object.length;
  }
  if (!changed) return input;

  const size = Math.max(...objects.map((o) => o.num)) + 1;
  const xref: string[] = ['xref', `0 ${size}`, '0000000000 65535 f '];
  for (let n = 1; n < size; n++) {
    const offset = offsets.get(n);
    xref.push(offset === undefined ? '0000000000 65535 f ' : `${String(offset).padStart(10, '0')} 00000 n `);
  }
  xref.push('trailer', trailer, 'startxref', String(length), '%%EOF', '');
  pieces.push(Buffer.from(xref.join('\n'), 'latin1'));
  return Buffer.concat(pieces);
}
