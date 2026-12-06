/* Built-in OrCAD Capture design (.DSN) reader — no Cadence installation required.
 *
 * Layout of the reader:
 *   bytes.ts        little-endian primitives, code-page-aware string decoding
 *   prefix.ts       record container: prefix run, extent, preamble
 *   structures.ts   structure id -> name table
 *   page.ts         page stream: settings and the record lists they hold
 *   wire.ts         wires and the net names attached to them
 *   primitive.ts    graphic primitives of a symbol
 *   symbol.ts       symbol definitions (LibraryPart / SthInPages0, pins)
 *   library.ts      one-pass scan of the Cache/Library streams
 *   instance.ts     placed parts and their pin instances
 *   annotations.ts  sheet texts and the title block frame
 *   render.ts       records -> HiCAD drawing entities
 *
 * The reader works on plain buffers and never touches the filesystem, so it runs on any
 * platform Node supports. */

import { readCompoundFile } from '../ole.js';
import { readPageStream, type OrcadPage } from './page.js';
import { renderOrcadPages } from './render.js';
import { scanLibrary } from './library.js';
import { readTitleBlockFields, type TitleField } from './annotations.js';
import type { SymbolDef } from './symbol.js';
import type { ConvertedDoc, ConvertStats } from '../dwg.js';

export { readPageStream } from './page.js';
export { renderOrcadPages } from './render.js';
export type { OrcadPage, PageSettings, RecordRef } from './page.js';
export { structureName, STRUCTURE_NAMES } from './structures.js';
export { scanLibrary } from './library.js';
export type { SymbolDef, SymbolPin } from './symbol.js';
export type { PartInstance, PinInstance } from './instance.js';

export interface PageStreamError {
  stream: string;
  message: string;
}

export interface OrcadDesign {
  views: string[];
  pages: OrcadPage[];
  /** symbol graphics by symbol name, taken from the design's own Cache/Library streams */
  symbols: Map<string, SymbolDef>;
  /** title block field values (company, title, revision, ...) from the Cache stream */
  titleFields: TitleField[];
  errors: PageStreamError[];
}

const PAGE_PATH = /^Views\\([^\\]+)\\Pages\\([^\\]+)$/;

/** Every page stream of the design, ordered by view then page name. */
export function readOrcadPages(bytes: Uint8Array): OrcadDesign {
  const cf = readCompoundFile(Buffer.from(bytes));
  const pages: OrcadPage[] = [];
  const errors: PageStreamError[] = [];
  const views: string[] = [];
  const symbols = new Map<string, SymbolDef>();
  let titleFields: TitleField[] = [];

  for (const [path, data] of cf.streams) {
    if (/^(Cache|Library)$/.test(path)) {
      /* the design carries its own symbol library, which is what makes it self contained */
      try {
        for (const symbol of scanLibrary(data)) {
          if (!symbols.has(symbol.name)) symbols.set(symbol.name, symbol);
        }
      } catch { /* a broken cache must not hide the pages */ }
      if (!titleFields.length || titleFields.length < 3) {
        /* the title block symbol name is the anchor the field values are stored under; the
         * values live in the library's string table (Library stream) on some designs and next
         * to the symbol definition (Cache) on others, so both are read */
        try {
          const m = /(TitleBlock[-_][A-Za-z0-9_.-]{1,48})/.exec(data.toString('latin1'));
          if (m) {
            const found = readTitleBlockFields(data, m[1]);
            const seen = new Set(titleFields.map((f) => f.label));
            for (const f of found) if (!seen.has(f.label)) titleFields.push(f);
          }
        } catch { /* fields are optional */ }
      }
    }
    const m = PAGE_PATH.exec(path);
    if (!m) continue;
    if (!views.includes(m[1])) views.push(m[1]);
    try {
      pages.push(readPageStream(data));
    } catch (err) {
      errors.push({ stream: path, message: err instanceof Error ? err.message : String(err) });
    }
  }

  pages.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return { views, pages, symbols, titleFields, errors };
}

/** Draw the design as HiCAD pages (frame, wires, net names, components, pins, title block). */
export function readOrcadDrawing(bytes: Uint8Array, name: string): {
  doc: ConvertedDoc;
  stats: ConvertStats;
  pictures?: Map<string, { data: Buffer; mime: string }>;
} {
  const design = readOrcadPages(bytes);
  if (!design.pages.length) throw new Error('DSN: 没有可绘制的页');
  return renderOrcadPages(design.pages, name, design.symbols, design.titleFields);
}
