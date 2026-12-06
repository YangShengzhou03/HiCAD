/* Where things live on disk.
 *
 * The compiled files run from `<root>/dist/server/`, so the project root is two levels up
 * from the module URL. Every server module asks this one place instead of repeating the
 * `new URL('..')` arithmetic (which silently pointed at `dist/` when the output moved). */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root (holds package.json, public/, dist/, fonts/). */
export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** LibreDWG WebAssembly bundle shipped in node_modules. */
export const WASM_DIR = resolve(ROOT, 'node_modules/@mlightcad/libredwg-web/wasm');
