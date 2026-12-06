/* Library scanner: finds every symbol definition in one Cache/Library stream.
 *
 * Both record kinds are looked for in a single pass - the design stores most parts as
 * `LibraryPart` (24) and occasionally as `SthInPages0` (2) - which keeps a whole-design open at
 * tens of milliseconds instead of scanning the stream once per kind. */

import { readLibraryPart, readSthInPages0, type SymbolDef } from './symbol.js';
import { readStructureAt } from './prefix.js';

export function scanLibrary(buf: Buffer): SymbolDef[] {
  const found: SymbolDef[] = [];
  const seen = new Set<string>();
  for (let pos = 0; pos + 24 < buf.length; pos++) {
    const type = buf[pos];
    if (type !== 24 && type !== 2) continue;
    let symbol: SymbolDef & { end: number } | null = null;
    try {
      symbol = type === 24 ? readLibraryPart(buf, pos) : readSthInPages0(buf, pos);
    } catch { /* a candidate that fails to decode is not a symbol */ }
    if (!symbol) continue;
    if (!seen.has(symbol.name)) {
      seen.add(symbol.name);
      found.push({
        name: symbol.name, library: symbol.library, color: symbol.color,
        shapes: symbol.shapes, pins: symbol.pins, centre: symbol.centre,
        pinNameVisible: symbol.pinNameVisible,
        pinNumberVisible: symbol.pinNumberVisible,
        pinNameRotate: symbol.pinNameRotate
      });
    }
    /* Skipping the whole record is only safe when its header was verified: a heuristic match
     * inside an unrelated structure reports a size that would swallow the records after it. */
    if (readStructureAt(buf, pos).verified) pos = symbol.end - 1;
  }
  return found;
}
