/* DXF -> HiCAD model, reusing the same database mapping as DWG. */
import { DxfParser } from '@mlightcad/dxf-json';
import { mapDatabase } from './dwg.js';
import type { ConvertedDoc, ConvertStats } from './dwg.js';

function decodeDxf(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch {
    return utf8;
  }
}

export function convertDxf(bytes: Uint8Array, fileName: string): { doc: ConvertedDoc; stats: ConvertStats } {
  const startedAt = Date.now();
  const parser = new DxfParser();
  const db = parser.parseSync(decodeDxf(bytes));
  return mapDatabase(db, fileName, { unknownEntityCount: 0 }, startedAt);
}
