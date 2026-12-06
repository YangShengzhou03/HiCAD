/* Picks the best available OrCAD reader: the built-in DSN geometry reader first (works on any
 * platform, no Cadence needed), and the text index as a fallback when a design uses records the
 * reader cannot decode yet. */

import type { ConvertedDoc, ConvertStats } from './dwg.js';
import { convertOrcad } from './orcad.js';
import { readOrcadDrawing } from './orcad-dsn/index.js';

export function convertOrcadBest(bytes: Uint8Array, fileName: string): {
  doc: ConvertedDoc;
  stats: ConvertStats;
  pictures?: Map<string, { data: Buffer; mime: string }>;
} {
  try {
    /* readOrcadDrawing carries the design's own symbol library into the renderer; calling
     * renderOrcadPages directly would draw the sheet without any component bodies. */
    return readOrcadDrawing(bytes, fileName);
  } catch {
    return convertOrcad(bytes, fileName);
  }
}
