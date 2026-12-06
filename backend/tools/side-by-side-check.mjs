/* Compare two renderings of the same drawing side by side in one screenshot: line weight,
 * ink level and fringe - the numbers behind "the right one looks sharper".
 *
 *   node tools/side-by-side-check.mjs <screenshot.png> [splitX]
 *
 * The screenshot holds two windows of the same sheet (left = ours, right = the reference). For
 * each half this reports, over the drawing area only:
 *   penWidth   median width, in screenshot px, of the bright runs a scanline crosses (a line)
 *   ink        mean brightness of the bright pixels (how solid the ink is)
 *   fringe     share of ink energy on partially covered pixels (lower = crisper)
 */
import { readFileSync } from 'node:fs';
import { decodePng } from '../dist/server/markup.js';

const args = process.argv.slice(2);
const file = args[0];
if (!file) { console.error('usage: node tools/side-by-side-check.mjs <shot.png> [splitX|single] [x0,y0,x1,y1]'); process.exit(1); }
const img = decodePng(readFileSync(file));
/* one picture (an A/B variant): measure the whole drawing area, or the region given */
const single = args[1] === 'single' || args[1] === undefined;
const split = single ? img.width : Number(args[1] || Math.floor(img.width / 2));
const region = args[2] ? args[2].split(',').map(Number) : null;
console.log(`image ${img.width}x${img.height}, ${single ? 'single' : `split at ${split}`}`);

const lum = (x, y) => {
  const o = (y * img.width + x) * 4;
  return 0.2126 * img.data[o] + 0.7152 * img.data[o + 1] + 0.0722 * img.data[o + 2];
};

/* A drawing area for each half: skip the toolbars (the left pane's own header is ~40 px) and the
 * frame margins. The numbers below are ratios, so an approximate crop is enough. */
function analyse(x0, x1, y0, y1, name) {
  const runs = [];      /* width of each bright run a scanline crosses */
  let inkSum = 0, inkN = 0, fringe = 0, bright = 0, dark = 0;
  const step = 2;
  for (let y = y0; y < y1; y += step) {
    let run = 0;
    for (let x = x0; x < x1; x++) {
      const l = lum(x, y);
      const isInk = l > 60;
      if (isInk) {
        run++;
        bright++;
        inkSum += l;
        inkN++;
        /* partially covered if it is clearly brighter than the paper but not near-full ink */
        if (l < 200) fringe++;
      } else {
        dark++;
        if (run > 0) { runs.push(run); run = 0; }
      }
    }
    if (run > 0) runs.push(run);
  }
  /* thin lines dominate the histogram; ignore runs wider than 8 px (text blobs, hatches) */
  const lines = runs.filter((w) => w >= 1 && w <= 8).sort((a, b) => a - b);
  const median = lines.length ? lines[Math.floor(lines.length / 2)] : 0;
  const mean = lines.length ? lines.reduce((a, b) => a + b, 0) / lines.length : 0;
  const ink = inkN ? inkSum / inkN : 0;
  console.log(`${name}: runs ${lines.length}, pen median ${median} px, mean ${mean.toFixed(2)} px, ` +
    `ink ${ink.toFixed(0)}, fringe ${(fringe / Math.max(1, bright) * 100).toFixed(1)}%`);
  return { median, mean: +mean.toFixed(2), ink: +ink.toFixed(0), fringe: +(fringe / Math.max(1, bright) * 100).toFixed(1) };
}

if (single) {
  const [x0, y0, x1, y1] = region || [0, 0, img.width, img.height];
  analyse(x0, x1, y0, y1, 'picture       ');
} else {
  const left = analyse(0, split - 4, 90, img.height - 20, 'left (ours)   ');
  const right = analyse(split + 4, img.width, 60, img.height - 20, 'right (ref)   ');
  console.log(JSON.stringify({ left, right }));
  console.log(`pen ratio ref/ours: ${(right.median / Math.max(1, left.median)).toFixed(2)}`);
}