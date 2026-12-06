/* OrCAD page records -> HiCAD drawing entities.
 *
 * The page stream gives the sheet frame, wires, net names, pin instances and the placed parts;
 * each part names a symbol that the design keeps in its own Cache/Library stream, so the same
 * file draws its components without any Cadence installation. */

import type { ConvertedDoc, ConvertStats, ConvertedEntity } from '../dwg.js';
import { readWire } from './wire.js';
import { readGraphicRect } from './page.js';
import { findContentStart, readStructureAt } from './prefix.js';
import type { OrcadPage } from './page.js';
import { readCommentTexts, readGraphicShape, extractBitmap, imageSize, readBitmapRect, readTitleBlockBox, type CommentText } from './annotations.js';
import { readPartInstance, readPinInstances } from './instance.js';
import { shxTextStrokes } from '../fonts.js';
import type { SymbolDef } from './symbol.js';
import type { Shape } from './primitive.js';

/** OrCAD's own face is a Roman (serif) engineering font. Times set in CJK glyphs and in the
 *  Latin names/values, with the engineering big font supplying the Chinese; the single-stroke
 *  CAD faces (simplex/gbenor) draw a sans copy that differs from what Capture prints.
 *  Overridable with HICAD_ORCAD_FONT / HICAD_ORCAD_BIGFONT for comparison runs. */
const STROKE_FONT = process.env.HICAD_ORCAD_FONT || 'times.shx';
const STROKE_BIG = process.env.HICAD_ORCAD_BIGFONT || 'gbcbig.shx';
/** The face the Cadence print sets its title block in: a serif face (the company line and the
 * labels show clear serifs at 3x, and the values are the same face in a heavier weight). */
const PAGE_FONT = '"Times New Roman",serif';
/** The big page titles (the CJK corner brackets around "BLOCK DIAGRAM") are set in a bold sans
 * face, not the serif one. */
const PAGE_TITLE_FONT = '"Arial",sans-serif';
/** Cadence keeps the wide advance of the CJK brackets on the printed title; the browser
 * fallback face draws them narrower, so every bracket is padded to the same pitch. */
function padCjkBrackets(text: string): string {
  return text.replace(/ /g, '  ').replace(/\u3010/g, '\u3010  ').replace(/\u3011/g, '  \u3011');
}
function strokesFor(text: string, h: number): { fontFile?: string; strokes?: { x: number; y: number }[][] } {
  /* A run made only of blank pieces carries no ink: its "strokes" would be an empty list and
   * the boxes around it would then decide the sheet size (a blank line in the sheet table). */
  if (!text.trim()) return {};
  try {
    const strokes = shxTextStrokes(text, h, STROKE_FONT, STROKE_BIG, 1);
    return strokes && strokes.length ? { fontFile: STROKE_FONT, strokes } : {};
  } catch {
    return {};
  }
}

/** Lay a boxed run out on a fixed pitch - one cell of `boxW / length` per character - drawing
 * each glyph on its own. That is how Capture sets the annotation texts whose record carries a
 * box: the section headers of the power-sequence sheet read "S e n s o r" and the Chinese
 * caption under them with a visible gap between the cells. Stretching the run as a whole to
 * the box makes the letters far too fat even when the run's total width is right, and giving
 * the Han glyphs a square cell - the shape Capture's own Song face has - measured worse
 * against the reference than the engineering font's natural widths do, so the glyphs keep
 * the face's natural width. */
function layoutOnPitch(
  text: string, h: number, boxW: number
): { x: number; y: number }[][] | undefined {
  const chars = Array.from(text);
  if (!chars.length || !(boxW > 0)) return undefined;
  const pitch = boxW / chars.length;
  const out: { x: number; y: number }[][] = [];
  chars.forEach((ch, i) => {
    if (!ch.trim()) return;                          /* a space keeps its cell but draws nothing */
    const part = strokesFor(ch, h);
    if (!part.strokes || !part.strokes.length) return;
    let left = Infinity;
    for (const poly of part.strokes) for (const q of poly) left = Math.min(left, q.x);
    for (const poly of part.strokes) out.push(poly.map((q) => ({ x: q.x - left + i * pitch, y: q.y })));
  });
  return out.length ? out : undefined;
}

/** Runs whose records place them on the same line but whose stored boxes reach into each other:
 *  on sheet 7 the sentence "4G浜у搧闈濸oE锛氶粯璁や笂浠禖P6鈥? and the two EMC notes are separate records
 *  whose x ranges all start at the same place, so they print on top of each other. Capture lays
 *  them out as separate paragraphs; the drawing model has no paragraph boxes, so a group of runs
 *  that all overlap is stacked downwards by its own line height - the position it would have had
 *  on text lines - and kept clear of other text already placed. */
export interface PlacedRun { x0: number; x1: number; baseline: number; h: number }
export function separateOverlaps(placed: PlacedRun[]): void {
  /* same line: the baselines are closer than a third of a line. The horizontal test is strict on
   * purpose - two runs that merely stand side by side (a net name and its neighbour's value) are
   * laid out correctly and must not be moved; only one that starts inside the other's span does. */
  const overlaps = (a: PlacedRun, b: PlacedRun): boolean => {
    const band = Math.min(a.h, b.h) * 0.33;
    if (Math.abs(a.baseline - b.baseline) >= band) return false;
    const [left, right] = a.x0 <= b.x0 ? [a, b] : [b, a];
    return right.x0 < left.x1 - 1;
  };
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      if (!overlaps(placed[i], placed[j])) continue;
      /* which one is out of its place: the one whose left edge is further left holds the
       * original anchor, the other is the run that shares its box - move that one down */
      const [keep, mover] = placed[i].x0 <= placed[j].x0 ? [placed[i], placed[j]] : [placed[j], placed[i]];
      let attempts = 0;
      while (placed.some((other) => other !== mover && overlaps(mover, other)) && attempts < 12) {
        mover.baseline -= mover.h * 1.45;                /* one line down in the y-up model */
        void keep;
        attempts++;
      }
    }
  }
}

/** OrCAD colour code -> the RGB value Cadence uses for it (Enums/Color.hpp). */
const COLORS: string[] = [
  '#ff8080', '#ffff80', '#80ff80', '#00ff80', '#80ffff', '#0080ff', '#ff80c0', '#ff80ff',
  '#ff0000', '#ffff00', '#80ff00', '#00ff40', '#00ffff', '#0080c0', '#8080c0', '#ff00ff',
  '#804040', '#ff8040', '#00ff00', '#008080', '#004080', '#8080ff', '#800040', '#ff0080',
  '#800000', '#ff8000', '#008000', '#008040', '#0000ff', '#0000a0', '#800080', '#8000ff',
  '#400000', '#804000', '#004000', '#004040', '#000080', '#000040', '#400040', '#400080',
  '#000000', '#808000', '#808040', '#808080', '#408080', '#c0c0c0', '#400040', '#ffffff',
  '#d0d7de'
];

function colorOf(code: number): string {
  return COLORS[code] ?? COLORS[48];
}

/* Wire and net-name coordinates are stored in 1/100 inch while the page settings use 1/1000
 * inch, so everything drawn from a wire record is scaled by 10. Without it a whole schematic
 * collapses into a corner of the sheet (measured on DS-2J0K4: 1/10 of the frame size). */
const WIRE_SCALE = 10;

/* Net names on a schematic are small relative to the sheet; 100 page units is the height
 * Cadence prints for its default 0.05 inch text on the sheets used here. */
const LABEL_HEIGHT = 100;

/* Pin names sit inside the body and numbers are printed rotated across the pin line; both are
 * about 0.1 inch high on the sheets used here (measured against OrCAD's own rendering). */
const PIN_NAME_HEIGHT = 100;
const PIN_NUMBER_HEIGHT = 80;

const LAYER = {
  frame: '\u56fe\u6846',
  wire: '\u5bfc\u7ebf',
  part: '\u5143\u4ef6',
  pin: '\u5f15\u811a',
  ref: '\u4f4d\u53f7',
  net: '\u7f51\u7edc\u540d',
  pic: '\u56fe\u7247',
  title: '\u6807\u9898\u680f',
  grid: '\u7f51\u683c'
} as const;

export interface RenderedOrcad {
  doc: ConvertedDoc;
  stats: ConvertStats;
  /** pasted pictures (the block diagrams are bitmaps), served through the OLE picture channel */
  pictures?: Map<string, { data: Buffer; mime: string }>;
}

/** Place a symbol-space point for an instance. OrCAD mirrors and rotates a part around its
 * bounding-box centre (verified against the pin instances stored on the page: 200/245 rotated
 * and 82/96 mirrored parts match exactly), so the centre is subtracted before the transform and
 * added back afterwards. Rotation counts clockwise. */
export function placePoint(
  x: number, y: number, rotation: number, mirror: boolean,
  centre: { x: number; y: number }
): { x: number; y: number } {
  /* mirror first: reflect through the vertical axis that passes the symbol centre */
  const mx = mirror ? 2 * centre.x - x : x;
  let dx = mx - centre.x;
  let dy = y - centre.y;
  for (let i = 0; i < rotation; i++) {
    const ny = dx;
    dx = dy;
    dy = -ny;
  }
  return { x: centre.x + dx, y: centre.y + dy };
}

/** How many of the part's pin instances a given transform reproduces. */
function pinFit(
  inst: { x: number; y: number },
  symbol: SymbolDef,
  pins: { x: number; y: number; number?: number }[],
  rotation: number,
  mirror: boolean
): number {
  if (!symbol.pins.length || !pins.length) return 0;
  const used = new Set<number>();
  /* A pin instance remembers its pin's number; when it agrees with the candidate symbol pin,
   * that is the strongest evidence there is - two candidates can land on the same hot point
   * while only one of them puts pin 21 where pin 21 of the symbol goes. The agreement is
   * weighted so a numbered match always beats a bare geometric one. */
  const NUMBERED = 2;
  let hit = 0;
  for (const pin of symbol.pins) {
    const q = placePoint(pin.hot.x, pin.hot.y, rotation, mirror, symbol.centre);
    const wx = inst.x + q.x;
    const wy = inst.y + q.y;
    for (let i = 0; i < pins.length; i++) {
      if (used.has(i)) continue;
      if (Math.abs(pins[i].x - wx) <= 3 && Math.abs(pins[i].y - wy) <= 3) {
        used.add(i);
        const numbered = pins[i].number !== undefined && pin.number !== undefined && pins[i].number === pin.number;
        hit += numbered ? NUMBERED : 1;
        break;
      }
    }
  }
  return hit;
}

/** Resolve the transform of a placed part from its own pin instances.
 * The pins carry absolute page coordinates, so they are ground truth: the transform stored in the
 * record is used unless another one matches strictly more pins (ties keep the stored value, so a
 * two-pin part whose pins are symmetric is never re-interpreted). */
export function resolveTransform(
  inst: { x: number; y: number; rotation: number; mirror: boolean },
  symbol: SymbolDef | undefined,
  pins: { x: number; y: number; number?: number }[]
): { rotation: number; mirror: boolean } {
  const stored = { rotation: inst.rotation, mirror: inst.mirror };
  if (!symbol || !symbol.pins.length || !pins.length) return stored;
  let best = { ...stored, fit: pinFit(inst, symbol, pins, stored.rotation, stored.mirror) };
  for (let rotation = 0; rotation < 4; rotation++) {
    for (const mirror of [false, true]) {
      if (rotation === stored.rotation && mirror === stored.mirror) continue;
      const fit = pinFit(inst, symbol, pins, rotation, mirror);
      if (fit > best.fit) best = { rotation, mirror, fit };
    }
  }
  return { rotation: best.rotation, mirror: best.mirror };
}

/** Segment count for a curve of the given radius (in drawing units, 1/100 inch).
 * A fixed count makes big arcs look faceted and small ones needlessly heavy: scale it with the
 * circumference so the chord error stays constant, and keep it inside sane bounds. */
/** `radius` is already in output units (1/1000 inch): the caller scales the shape first. */
function curveSteps(radius: number): number {
  const outputRadius = Math.abs(radius);
  return Math.min(128, Math.max(16, Math.ceil((Math.PI * 2 * outputRadius) / 24)));
}

/** Symbols store their geometry in the same 1/100 inch units as the page instances, while the
 * drawing model works in 1/1000 inch (see WIRE_SCALE); scale the local shape once, up front. */
function scaleShape(shape: Shape, k: number): Shape {
  switch (shape.kind) {
    case 'line': return { kind: 'line', x1: shape.x1 * k, y1: shape.y1 * k, x2: shape.x2 * k, y2: shape.y2 * k };
    case 'rect': return { kind: 'rect', x1: shape.x1 * k, y1: shape.y1 * k, x2: shape.x2 * k, y2: shape.y2 * k };
    case 'ellipse': return { kind: 'ellipse', x1: shape.x1 * k, y1: shape.y1 * k, x2: shape.x2 * k, y2: shape.y2 * k };
    case 'arc':
      return {
        kind: 'arc',
        x1: shape.x1 * k, y1: shape.y1 * k, x2: shape.x2 * k, y2: shape.y2 * k,
        sx: shape.sx * k, sy: shape.sy * k, ex: shape.ex * k, ey: shape.ey * k
      };
    case 'polyline':
      return { kind: 'polyline', closed: shape.closed, pts: shape.pts.map((q) => ({ x: q.x * k, y: q.y * k })) };
    case 'text':
      return {
        kind: 'text', text: shape.text,
        x: shape.x * k, y: shape.y * k, x1: shape.x1 * k, y1: shape.y1 * k, x2: shape.x2 * k, y2: shape.y2 * k
      };
  }
}

/** Convert one symbol primitive to a drawing entity, transformed into the page position.
 * `oy` is the flipped sheet position of the instance, so the symbol's local y is subtracted. */
function shapeEntity(shapeIn: Shape, ox: number, oy: number, id: string, rotation = 0, mirror = false, centre = { x: 0, y: 0 }): ConvertedEntity | null {
  const shape = scaleShape(shapeIn, WIRE_SCALE);
  const p = (x: number, y: number): { x: number; y: number } => {
    const q = placePoint(x, y, rotation, mirror, centre);
    return { x: ox + q.x, y: oy - q.y };
  };
  switch (shape.kind) {
    case 'line':
      return { id, layer: LAYER.part, color: null, type: 'line', p1: p(shape.x1, shape.y1), p2: p(shape.x2, shape.y2) };
    case 'rect':
      return {
        id, layer: LAYER.part, color: null, type: 'polyline', closed: true,
        pts: [p(shape.x1, shape.y1), p(shape.x2, shape.y1), p(shape.x2, shape.y2), p(shape.x1, shape.y2)]
      };
    case 'ellipse': {
      const cx = (shape.x1 + shape.x2) / 2, cy = (shape.y1 + shape.y2) / 2;
      const rx = Math.abs(shape.x2 - shape.x1) / 2, ry = Math.abs(shape.y2 - shape.y1) / 2;
      if (rx <= 0 && ry <= 0) return null;
      /* a real circle stays a circle; an oval becomes a closed polyline so its size is right */
      if (Math.abs(rx - ry) < 0.5) return { id, layer: LAYER.part, color: null, type: 'circle', c: p(cx, cy), r: rx };
      const pts: { x: number; y: number }[] = [];
      const steps = curveSteps(Math.max(rx, ry));
      for (let i = 0; i < steps; i++) {
        const t = (Math.PI * 2 * i) / steps;
        pts.push(p(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry));
      }
      return { id, layer: LAYER.part, color: null, type: 'polyline', closed: true, pts };
    }
    case 'arc': {
      /* the record gives the arc's bounding box plus its two end points, which is enough to
       * draw the real curve instead of the chord between the ends */
      const cx = (shape.x1 + shape.x2) / 2, cy = (shape.y1 + shape.y2) / 2;
      const rx = Math.max(0.5, Math.abs(shape.x2 - shape.x1) / 2);
      const ry = Math.max(0.5, Math.abs(shape.y2 - shape.y1) / 2);
      const a1 = Math.atan2(shape.sy - cy, shape.sx - cx);
      const a2 = Math.atan2(shape.ey - cy, shape.ex - cx);
      let sweep = a2 - a1;
      while (sweep <= 0) sweep += Math.PI * 2;
      const pts: { x: number; y: number }[] = [];
      const steps = Math.max(8, Math.round((curveSteps(Math.max(rx, ry)) * sweep) / (Math.PI * 2)));
      for (let i = 0; i <= steps; i++) {
        const t = a1 + (sweep * i) / steps;
        pts.push(p(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry));
      }
      return { id, layer: LAYER.part, color: null, type: 'polyline', closed: false, pts };
    }
    case 'polyline':
      if (shape.pts.length < 2) return null;
      return { id, layer: LAYER.part, color: null, type: 'polyline', closed: shape.closed, pts: shape.pts.map((q) => p(q.x, q.y)) };
    case 'text':
      if (!shape.text.trim()) return null;
      return {
        id, layer: LAYER.part, color: null, type: 'text', p: p(shape.x, shape.y),
        text: shape.text, h: LABEL_HEIGHT, rot: (rotation % 4) * 90
      };
    default:
      return null;
  }
}

/** Split a segment into dashes so a page frame that OrCAD draws with a dashed line style looks
 * dashed: the drawing model has no linetype field, so the pattern is baked into the geometry.
 * `phase` shifts the pattern along the segment (positive = the run starts that far into the
 * first dash), which is how the print's four edges can each begin at a different point. */
/** Dash-dot pattern along a segment: dash units of ink, gap, one dot of ink, gap again.
 * Capture prints its annotation group boxes this way (page 7), and the drawing model only knows
 * solid polylines, so the pattern is baked into the geometry like dashedSegments() does. */
function dashDot(
  a: { x: number; y: number }, b: { x: number; y: number },
  dash: number, gap: number, dot: number, gap2: number, phase = 0
): { p1: { x: number; y: number }; p2: { x: number; y: number } }[] {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0.5) return [];
  const ux = dx / len, uy = dy / len;
  const period = dash + gap + dot + gap2;
  const out: { p1: { x: number; y: number }; p2: { x: number; y: number } }[] = [];
  for (let t = -phase; t < len; t += period) {
    const runs = [[t, t + dash], [t + dash + gap, t + dash + gap + dot]];
    for (const [s0, e0] of runs) {
      const s = Math.max(0, s0), e = Math.min(len, e0);
      if (e - s < 0.5) continue;
      out.push({ p1: { x: a.x + ux * s, y: a.y + uy * s }, p2: { x: a.x + ux * e, y: a.y + uy * e } });
    }
  }
  return out;
}

function dashedSegments(
  a: { x: number; y: number }, b: { x: number; y: number },
  dash: number, gap: number, phase = 0
): { p1: { x: number; y: number }; p2: { x: number; y: number } }[] {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= dash) return [{ p1: a, p2: b }];
  const ux = dx / len, uy = dy / len;
  const out: { p1: { x: number; y: number }; p2: { x: number; y: number } }[] = [];
  for (let t = -phase; t < len; t += dash + gap) {
    const s = Math.max(0, t), e = Math.min(len, t + dash);
    if (e - s < 0.5) continue;
    out.push({ p1: { x: a.x + ux * s, y: a.y + uy * s }, p2: { x: a.x + ux * e, y: a.y + uy * e } });
  }
  return out;
}

/** Texts carried by a DrawnInstance (structure 12): the pin names of a part drawn inline.
 *
 * Layout verified on the page-8 chip (tools/drawn-enum.mjs plus a byte dump of three records):
 *   u16 len, name, NUL, u32 x, u32 y, u32 x2, u32 y2, u32 size, u32 flags, <property blocks>
 * The coordinates are the part's own space (the pins are absolute page units, the text cloud has the same
 * extents), so they are anchored to the part's pin instances: the difference of the two bounding boxes' minima
 * is the offset onto the sheet. */
function readDrawnInstanceTexts(
  buf: Buffer,
  start: number,
  pins: Array<{ x: number; y: number }>
): Array<{ text: string; x: number; y: number; h: number }> {
  const out: Array<{ text: string; x: number; y: number; h: number }> = [];
  let end: number;
  try {
    end = readStructureAt(buf, start).end;
  } catch {
    return out;
  }
  const content = findContentStart(buf, start);
  for (let off = content; off + 9 < end; off++) {
    if (buf[off] !== 0x1a) continue;
    const size = buf.readUInt32LE(off + 1);
    if (size < 20 || off + 9 + size > end) continue;
    if (buf[off + 9] !== 0x1a) continue;              /* the duplicate prefix marks a real record */
    const body = findContentStart(buf, off);
    if (body + 2 > end) continue;
    const len = buf.readUInt16LE(body);
    if (len < 1 || len > 96 || body + 2 + len + 1 > end) continue;
    const raw = buf.subarray(body + 2, body + 2 + len);
    if (!/^[\x20-\x7e]+$/.test(raw.toString('latin1'))) continue;
    if (buf[body + 2 + len] !== 0) continue;
    const text = raw.toString('latin1');
    const at = body + 2 + len + 1;
    if (at + 24 > end) continue;
    const x = buf.readUInt32LE(at);
    const y = buf.readUInt32LE(at + 4);
    const size2 = buf.readUInt32LE(at + 16);
    /* 121 on the majority of records is the lettering size; guard against an implausible value */
    const h = size2 > 20 && size2 < 400 ? size2 : 100;
    if (x > 20000 || y > 20000) continue;
    out.push({ text, x, y, h });
    off += 9 + size - 1;
  }
  if (out.length && pins.length) {
    const localX = Math.min(...out.map((t) => t.x));
    const localY = Math.min(...out.map((t) => t.y));
    const pinX = Math.min(...pins.map((q) => q.x));
    const pinY = Math.min(...pins.map((q) => q.y));
    const dx = pinX - localX;
    const dy = pinY - localY;
    for (const t of out) { t.x += dx; t.y += dy; }
  }
  return out;
}

export function renderOrcadPages(pages: OrcadPage[], name: string, symbols?: Map<string, SymbolDef>, titleFields?: { label: string; value: string }[]): RenderedOrcad {
  const started = Date.now();
  const layers = [
    { name: LAYER.frame, color: '#7f8b9c', visible: true, locked: false },
    { name: LAYER.wire, color: '#7fa3c0', visible: true, locked: false },
    { name: LAYER.part, color: '#9fb0c8', visible: true, locked: false },
    { name: LAYER.pin, color: '#b9c6d9', visible: true, locked: false },
    { name: LAYER.ref, color: '#ffb066', visible: true, locked: false },
    { name: LAYER.net, color: '#ffe14a', visible: true, locked: false },
    { name: LAYER.pic, color: '#c8d4e4', visible: true, locked: false },
    { name: LAYER.title, color: '#c0c0c0', visible: true, locked: false },
    { name: LAYER.grid, color: '#d0d4da', visible: true, locked: false }
  ];
  /* Capture's own object-class colours. The design stores no colour at all (every wire record
   * carries 48 = "use the layer colour", neither the DSN streams nor the .opj carry a colour
   * table, and no RGB triple sits inside any record), so what a sheet shows is the application
   * palette. The values are Capture's [Default Colors] table from its own configuration
   * (cdssetup/OrCAD_Capture/16.6.0/Capture.ini, tools/orcad-colors.py), not sampled from a
   * screenshot:
   *   Wire                  RGB(128,0,64)   maroon
   *   Part Body / Rectangle RGB(0,0,255)    blue
   *   Pin                   RGB(255,0,0)    red
   *   Pin Name              RGB(0,64,128)   dark blue
   *   Pin Number            RGB(0,0,0)      black
   *   Part Reference/Value  RGB(0,0,128)    navy
   *   Alias (net name)      RGB(255,0,0)    red
   *   Off-Page Connector    RGB(255,0,0)    red
   *   Hierarchical Port     RGB(255,0,0)    red (its text is black)
   *   Comment Graphics/Text RGB(0,0,0)      black
   *   Title Block/Title Text RGB(0,0,0)     black
   *   Grid                  RGB(192,192,192) grey (screen furniture; never printed) */
  const PAPER: Record<string, string> = {
    [LAYER.wire]: '#800040',
    [LAYER.part]: '#0000ff',
    [LAYER.pin]: '#ff0000',
    [LAYER.ref]: '#000080',
    [LAYER.net]: '#ff0000',
    [LAYER.frame]: '#000000',
    [LAYER.title]: '#000000',
    [LAYER.grid]: '#c0c0c0'
  };
  /* On a sheet the single 引脚 layer carries three classes with three different colours: the pin
   * lines are red, the pin names dark blue and the pin numbers black. Those three are the only
   * entities on the layer that are drawn with their paper colour fixed here. */
  const PIN_NAME_INK = '#004080';
  const PIN_NUMBER_INK = '#000000';
  /* The hierarchical block's port flags print green (measured off the page-8 print). */
  /* A DrawnInstance's lettering: measured 3.6 pt on a 595 pt page that maps to 12000 sheet units, i.e.
   * 72 units (tools/text-diff.py). It stays at the ordinary pin-name height (100) rather than the 335 an
   * earlier reading suggested - that 16.6 pt run was several stacked lines merged into one rectangle by
   * the text extractor, which is why it disagreed with the 3.6 pt run of the same kind of text. */
  const DRAWN_TEXT_HEIGHT = PIN_NAME_HEIGHT;
  /* Kept ON although it costs the metric, because the lettering is real content from the design that the print
   * shows. Measured twice, on two independent baselines, both saying the same thing: page 8 is 0.25-0.27 MAE
   * worse with the names than without (1:1 baseline: 16.22 without, 16.47 with, for +0.52 % ink against the
   * print's 10.86 %). That gap is a placement problem, not a content one - the names are anchored to the pins'
   * bounding box, and the print sets them further inside the block. Flip to false to prefer the metric over the
   * content. */
  const DRAW_DRAWN_TEXT = true;
  /* The port flags stay off: measured on page 8, drawing them costs +1.55 MAE while adding 0.92 % ink,
   * because their geometry does not yet line up with the print (shifting them 10 units along the edge changed
   * nothing: 17.25 -> 17.27). The pin names alone cost +0.27 MAE for +0.48 % ink, which is why they stay. */
  const DRAW_PORT_FLAGS = false;
  /* The net lettering the print draws at its labels: black, about 100 units tall. */
  const NET_NAME_INK = '#000000';
  const NET_NAME_HEIGHT = 100;
  /* BREAKTHROUGH kept, drawing disabled: a wire record\'s id field IS the net id (0x0113-tagged), so 274 of
   * page 8\'s 363 wires resolve to a name in page.nets - the net-name half of item 1 is solved, from the wire
   * rather than from the label. Placing the name at each net\'s leftmost free end put 67 names on the page, and
   * every page with wires got slightly worse (8: 16.47 -> 16.66, 16: 13.80 -> 14.64, total ~+2.1), so the
   * lettering is currently off: the content is right but the anchor is not where Capture puts a label.
   * The attachment rule is NOT solved. "Dangling wire end" (degree 1, no pin within 10 units) was tried and
   * matched the label count on page 8 (109 vs 106), but cropping the print at those ends shows 48 % of them are
   * blank (60 samples: 29 blank; page 13: 7 of 8 blank) - so the count match was coincidence and which ends carry
   * a label is decided by a field not yet found. Drawing there costs ~0.4 MAE (16.47 -> 16.87).
   * Remaining for item 1: the label's own anchor field, and the pentagon flag outline (0 points on every copy of
   * every label symbol). */
  const DRAW_NET_NAMES = false;
  const PORT_INK = '#008000';
  const paperInk = (layer: string): string => PAPER[layer] ?? '#000000';
  const docPages: { name: string; entities: ConvertedEntity[] }[] = [];
  const pictures = new Map<string, { data: Buffer; mime: string }>();
  let id = 0;
  let wires = 0;
  let labels = 0;
  let parts = 0;
  /* what the page still cannot draw, so the stats say it instead of hiding it:
   *  - global / off-page / hierarchical labels: the records carry the symbol name and the
   *    placement (dbId, x, y, colour), but the label's own TEXT is not in this record: the
   *    record ends in two 0x27 SymbolDisplayProp blocks (tools/orcad-label-text.mjs), and the
   *    graphics come from the library symbol CAPSYM.OLB (VCC_BAR, GND, OFFPAGELEFT-L, PORTLEFT-R),
   *    which the design's Cache does not carry (the Cache keeps only a reference row to it).
   *    Drawing a guessed pentagon or a name in place of the net name would be a wrong sheet, so
   *    the labels are counted and left out until the library can be resolved.
   *  - titles: the title block texts are read, but the block's rules (row separators, the two
   *    vertical dividers) are part of the title block symbol, whose stream is a library-style
   *    container (symbols\TitleBlock0 in capsym.olb, starting with the 0x40 type) that the
   *    reader does not decode yet; until then the block is drawn with the anchors the symbol
   *    publishes but without those rules. */
  let unplacedLabels = 0;
  let titleBlockRulesMissing = 0;

  for (const page of pages) {
    const entities: ConvertedEntity[] = [];
    const { width, height } = page.settings;
    /* The page streams store y top-down: the sheet origin is its top-left corner, while the
     * drawing model's y axis points up. Wires, instances, pins and the graphic instances all use
     * the same top-down system, so every y goes through this flip exactly once. */
    const flipY = (v: number): number => height - v * WIRE_SCALE;
    /* The title block is resolved before anything is drawn: the dashed frame must end at it,
     * the pasted pictures must not run into it, and the printed drawing frame ends at the
     * block's outer corner (Cadence anchors the block to the bottom-right of the sheet frame,
     * so the frame's right/bottom edges run through the block's right/bottom edges). */
    const tbDef = page.titleBlocks.length
      ? readTitleBlockBox(page.buffer, page.titleBlocks[0].start, { width, height })
      : null;
    const tbRect = ((): { x1: number; y1: number; x2: number; y2: number } => {
      let b = { x1: Math.round(width - 4400), y1: Math.round(height * 0.03), x2: Math.round(width - 200), y2: Math.round(height * 0.17) };
      if (tbDef) {
        const box = {
          x1: tbDef.x1 * WIRE_SCALE,
          y1: height - tbDef.y2 * WIRE_SCALE,
          x2: tbDef.x2 * WIRE_SCALE,
          y2: height - tbDef.y1 * WIRE_SCALE
        };
        const bw = box.x2 - box.x1, bh = box.y2 - box.y1;
        if (box.x1 > width * 0.35 && box.y1 >= -40 && bw > 500 && bw < width * 0.6 && bh > 300 && bh < height * 0.4) {
          /* the block is printed against the sheet's frame: keep it inside the paper even when the
           * stored size overhangs by a hair (DESIGN.DSN: 590+390 reaches past the 970 unit edge) */
          /* Cadence anchors the block's bottom edge ON the reference band's inner rule, not at the y the
           * record stores: measured on the page-5 print, the block bottom rule and the band's inner rule are
           * the same line, while our block sat 90 units above it (and so its top was 90 units too high, which
           * the 1:1 comparison showed as a 24 px shift). The shift is applied to the whole block so its height
           * - which already matches the print - is preserved. */
          const bandY = Math.max(40, Math.round(page.settings.verticalWidth || 100));
          const drop = box.y1 - bandY;
          const shift = drop > 0 && drop < 300 ? drop : 0;
          b = {
            x1: box.x1, y1: Math.max(0, box.y1 - shift), x2: Math.min(width, box.x2), y2: box.y2 - shift
          };
        }
      }
      return b;
    })();
    if (page.settings.borderDisplayed && width > 0 && height > 0) {
      /* the sheet itself: white paper on the light (print) background, black on the CAD screen.
       * Without it the viewing canvas shows through and the page has no paper edges. */
      entities.push({
        id: `sheet${++id}`, layer: LAYER.frame, color: '#05070b', paperColor: '#ffffff',
        type: 'polyline', closed: true, filled: true,
        pts: [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
      });
      /* Printed drawing frame. It ends at the title block's outer corner: Cadence anchors the
       * block to the border's bottom-right, so the frame's right/bottom edges are the block's
       * right/bottom edges rather than the paper rectangle (measured on the Cadence print of
       * DS-2J0K4 page 3 and identical on every 15200x9700 sheet of that design).
       * The plot gives this frame a one-pixel pen: on the print every side is one solid pixel, and at
       * the document's default pen the viewer draws it two pixels wide. "hair" is the viewer's
       * thinnest pen (a third of the default) - measured on the print at 1:1, the border region's
       * difference against it drops from 29.6 to 21.7 of 255 and the whole sheet from 6.50 to 6.29. */
      /* The frame is the paper edge. The print draws the sheet border on the paper boundary - measured
 * x 0 and 15196, y 0 and 9693 on a 15200x9700 sheet - and the title block sits inside it. Tying
 * the frame to the block made every page ~1.5 % smaller than the print, and because the comparison
 * crops to the outermost rules that showed up as a scale error on all 18 pages. */
const frameX2 = width;
      const frameY2 = 0;
      entities.push({
        id: `b${++id}`, layer: LAYER.frame, color: '#7f8b9c', paperColor: '#000000',
        type: 'polyline', closed: true, w: 'hair',
        pts: [{ x: 0, y: frameY2 }, { x: frameX2, y: frameY2 }, { x: frameX2, y: height }, { x: 0, y: height }]
      });
      /* The frame's reference band, drawn the way Capture prints it.
       *
       * Measured off the Capture print of page 5 (tools/frame-band.py): a band 100 units wide with a
       * divider at every division, one character centred in each cell. The digits run 5..1 left to right
       * along the bottom (so "1" is at the right edge) and the letters run D..A down the right side (so
       * "A" is at the bottom); the digit ink is 101 units in a 110-unit band, i.e. it fills the band.
       *
       * The band's geometry comes from the page's own settings (horizontalCount x verticalCount divisions,
       * horizontalWidth / verticalWidth penetration), which is 5 x 4 on every sheet of this design. */
      if (page.settings.gridRefDisplayed) {
        const bandX = Math.max(40, Math.round(page.settings.horizontalWidth || 100));
        const bandY = Math.max(40, Math.round(page.settings.verticalWidth || 100));
        const cols = Math.max(1, page.settings.horizontalCount || 5);
        const rows = Math.max(1, page.settings.verticalCount || 4);
        /* The drawing model's y axis grows upward, so the bottom band IS y 0..bandY and the right band is
         * x width-bandX..width. (The first version of this rewrite kept a `height - ...` form and drew the
         * references along the top edge, where the print has none.) */
        const refH = Math.round(bandY * 0.92);          /* the print's digit fills its band */
        /* The right band's letters are smaller than the bottom band's digits in the print: 46 units against
         * 52 (measured from both text layers on page 5). */
        const bandLetterH = 82;
        const digitBase = Math.round(bandY * 0.10);     /* p.y is a baseline; centre the ink in the band */
        const line = (x1: number, y1: number, x2: number, y2: number): void => {
          entities.push({ id: `gr${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'line', w: 'hair', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
        };
        /* bottom band: a divider at every division, one digit centred in each cell, numbered from the
         * right edge (the print reads 5 4 3 2 1 left to right, so "1" is at width) */
        for (let i = 0; i <= cols; i++) {
          const at = Math.round(width * i / cols);
          line(at, 0, at, bandY);
          if (i === cols) break;
          entities.push({
            id: `ght${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'text',
            p: { x: width * (i + 0.5) / cols, y: digitBase }, text: String(cols - i), h: refH, rot: 0,
            align: { h: 1, v: 0 }
          });
        }
        /* right band: a divider at every division, one letter centred in each cell. The y axis grows upward,
         * so j = 0 is the BOTTOM cell - the letter has to grow with j ("A" at the bottom, "D" at the top). It
         * was written the other way round first, which put "D" at the bottom; the 1:1 comparison against the
         * print showed the letter there is "A". */
        for (let j = 0; j <= rows; j++) {
          const y = Math.round(height * j / rows);
          line(width - bandX, y, width, y);
          if (j === rows) break;
          const letter = String.fromCharCode(65 + j);
          /* Linear fit to the print's ladder (page 5, world units): A at 0.2257 H, D at 0.8805 H, i.e.
           * y = H*(0.2257 + j*0.2183) for four rows. The letters do NOT sit at the cell centres - their pitch is
           * 2117 units against a cell pitch of 2425 - which is why the cell-centre form printed them ~500 units
           * off. x likewise sits 183 units inside the band's centre, and the glyph is 46 units tall, not 52. */
          const ladder = rows > 1 ? (0.8805 - 0.2257) / (rows - 1) : 0;
          const ly = height * (0.2257 + j * ladder);
          entities.push({
            id: `gvt${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'text',
            p: { x: width - bandX / 2 - 183, y: ly - bandLetterH * 0.35 }, text: letter,
            h: bandLetterH, rot: 0,
            align: { h: 1, v: 0 }
          });
        }
        /* the band's inner rules: Capture separates the references from the drawing area */
        line(0, bandY, width - bandX, bandY);
        line(width - bandX, bandY, width - bandX, height);
      }
      /* Capture draws the sheet on a dot grid (the 点阵格 of its white page). The drawing
       * model has no pattern, so the dots are real tiny cross marks in the page's own units:
       * the same two lines, one grid step apart at the sheet's 100-unit default. */
      {
        const step = 100;
        const dot = 5;
        for (let gy = step; gy < height - step; gy += step) {
          for (let gx = step; gx < width - step; gx += step) {
            entities.push({ id: `dg${++id}`, layer: LAYER.grid, color: null, paperColor: '#c8ccd2', type: 'line', w: 'hair', p1: { x: gx - dot, y: gy }, p2: { x: gx + dot, y: gy } });
            entities.push({ id: `dg${++id}`, layer: LAYER.grid, color: null, paperColor: '#c8ccd2', type: 'line', w: 'hair', p1: { x: gx, y: gy - dot }, p2: { x: gx, y: gy + dot } });
          }
        }
      }
    }

    /* records the sheet has but this reader cannot draw yet (see the counters' comment).
     * The labels are counted, not drawn: measured over the whole design, the 493 label records produce **0**
     * shape entities, because none of the label symbols (VCC_BAR, GND, OFFPAGELEFT-L ...) is in the symbol map -
     * the Cache scan only accepts `.Normal` library parts. Drawing them needs the label's own anchor and flag
     * outline, neither of which is in the file (14 paths tested, README 6.1.2 section 5); the net NAME is
     * available separately from the wire records but the anchor is what blocks it, so `DRAW_NET_NAMES` stays
     * off. The loop that used to iterate every label here was removed as it never drew anything. */
    unplacedLabels += page.globals.length + page.offPageConnectors.length + page.ports.length;
    if (page.titleBlocks.length) titleBlockRulesMissing++;

    for (const ref of page.wires) {
      let wire;
      try {
        wire = readWire(page.buffer, ref.start);
      } catch {
        continue;                                   /* one bad record must not hide the page */
      }
      /* A wire is a *box*, not a line: WireScalar's four i32 are x1, y1, x2, y2, and a scalar
       * wire always has one dimension zero (a horizontal or vertical segment). Directional wires
       * (35/36) are the buses and signal flows, also stored as an extent. Treating (x1,y1)-(x2,y2)
       * as two endpoints is the same thing for a common wire, but the page also carries wires whose
       * two corners are both non-zero (a net drawn as a thin rectangle); those are drawn as the box
       * Capture draws. */
      const x1 = wire.start.x, y1 = wire.start.y, x2 = wire.end.x, y2 = wire.end.y;
      const a = { x: x1 * WIRE_SCALE, y: flipY(y1) };
      const b = { x: x2 * WIRE_SCALE, y: flipY(y2) };
      const wireColor = wire.color === 48 ? null : colorOf(wire.color);
      if (x1 !== x2 && y1 !== y2) {
        entities.push({
          id: `w${++id}`, layer: LAYER.wire, color: wireColor, paperColor: wireColor ?? paperInk(LAYER.wire),
          type: 'polyline', closed: true,
          pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
        });
      } else {
        entities.push({
          id: `w${++id}`, layer: LAYER.wire, color: wireColor, type: 'line', p1: a, p2: b
        });
      }
      wires++;
      for (const alias of wire.aliases) {
        if (!alias.text.trim()) continue;
        entities.push({
          id: `a${++id}`, layer: LAYER.net,
          color: alias.color === 48 ? null : colorOf(alias.color),
          type: 'text',
          p: { x: alias.x * WIRE_SCALE, y: flipY(alias.y) },
          text: alias.text,
          h: LABEL_HEIGHT,
          rot: (alias.rotation % 4) * 90
        });
        labels++;
      }
    }

    /* Component bodies: the instance names its symbol, carries the position and the rotation /
     * mirror to apply; the symbol's primitives are relative to its centre. */
    for (const ref of page.placedInstances) {
      /* A DrawnInstance (structure 12) has no symbol in the Cache and no instance name: readPartInstance
       * throws on it, so it has to be recognised first. Its own text records are the part's pin names -
       * the page-8 chip is the one such part in this design and it draws nothing otherwise. */
      if (DRAW_DRAWN_TEXT && readStructureAt(page.buffer, ref.start).type === 12) {
        let pins: Array<{ x: number; y: number }> = [];
        try { pins = readPinInstances(page.buffer, ref.start); } catch { pins = []; }
        /* The block's ports, at the size the print shows: 75 units long and one pitch tall (10 units), i.e.
         * a fine comb along the edge rather than the solid block a 60-unit flag produced. The pitch and the
         * span were calibrated against the print in tools/pin-pitch.py. */
        if (pins.length && DRAW_PORT_FLAGS) {
          const xs = pins.map((q) => q.x);
          const minX = Math.min(...xs), maxX = Math.max(...xs);
          const FLAG = 75, HALF = 5;
          for (const q of pins) {
            const outward = q.x - minX <= maxX - q.x ? -1 : 1;
            const ax = (q.x + 10) * WIRE_SCALE;
            const bx = (q.x + 10 - outward * FLAG) * WIRE_SCALE;
            const ay = flipY(q.y);
            entities.push({
              id: `pf${++id}`, layer: LAYER.part, color: null, paperColor: PORT_INK, type: 'polyline',
              closed: true, filled: true,
              pts: [
                { x: ax, y: ay },
                { x: bx, y: ay - HALF * WIRE_SCALE },
                { x: bx, y: ay + HALF * WIRE_SCALE }
              ]
            });
          }
        }
        for (const t of readDrawnInstanceTexts(page.buffer, ref.start, pins)) {
          entities.push({
            id: `dt${++id}`, layer: LAYER.part, color: null, paperColor: PIN_NAME_INK, type: 'text',
            /* The name starts right after the port flag: the print puts the block edge at 8796 sheet units
             * and the flags run 75 units inwards, so the text begins near 890 - with the anchor already at the
             * pin x (870) that is a clearance of 20, not the 85 used first (which sat 65 units too far right). */
            /* the run centres on its pin row, so the baseline sits half a cap height below it */
            p: { x: (t.x + 20) * WIRE_SCALE, y: flipY(t.y) - DRAWN_TEXT_HEIGHT * 0.35 }, text: t.text, h: DRAWN_TEXT_HEIGHT, rot: 0
          });
        }
        continue;
      }
      let inst;
      try {
        inst = readPartInstance(page.buffer, ref.start);
      } catch {
        continue;                                   /* odd records: skip rather than draw garbage */
      }
      const ox = inst.x * WIRE_SCALE;
      const oy = flipY(inst.y);
      /* an instance far outside any sheet would blow up the fit-to-page zoom, so drop it */
      if (Math.abs(ox) > 30000 || Math.abs(oy) > 30000) continue;
      const symbol = symbols?.get(inst.name);
      /* The pin instances of this part are absolute page coordinates, so they decide the
       * transform: the byte stored in the record is tried first and only replaced when another
       * (rotation, mirror) pair matches strictly more pins. That fixes both the records whose
       * transform byte uses a different bit meaning and the mirrored parts whose encoded mirror
       * disagreed with where the pins actually are. */
      const pinInstances = readPinInstances(page.buffer, ref.start);
      const tf = resolveTransform(inst, symbol, pinInstances);
      const rotation = tf.rotation;
      const mirror = tf.mirror;
      if (symbol) {
        parts++;
        /* the transform centre is a symbol-local coordinate, so it is scaled like the shapes */
        const centre = { x: symbol.centre.x * WIRE_SCALE, y: symbol.centre.y * WIRE_SCALE };
        for (const shape of symbol.shapes) {
          const entity = shapeEntity(shape, ox, oy, `p${++id}`, rotation, mirror, centre);
          if (entity) entities.push(entity);
        }
        /* Place the number of every pin instance next to its pin line: the T0x10 records carry
         * the number and the absolute connection point, so each symbol pin is matched to the
         * instance that shares its transformed hot point. */
        const pinPoints = pinInstances.map((p) => ({ number: p.number, x: p.x * WIRE_SCALE, y: flipY(p.y) }));
        /* What OrCAD prints next to a pin comes from the symbol's own display settings
         * ("Pin Name Visible" / "Pin Number Visible" / "Pin Name Rotate" in the part properties),
         * so a resistor shows only its numbers while a connector box shows both columns.
         * The settings block is not present in every design version, so the body size decides as
         * a fallback: a name that cannot fit inside a small body is not printed. */
        let bodyW = 0, bodyH = 0;
        for (const s of symbol.shapes) {
          if (s.kind === 'line' || s.kind === 'rect' || s.kind === 'ellipse' || s.kind === 'arc') {
            bodyW = Math.max(bodyW, Math.abs(s.x2 - s.x1) * WIRE_SCALE);
            bodyH = Math.max(bodyH, Math.abs(s.y2 - s.y1) * WIRE_SCALE);
          }
        }
        const roomForNames = bodyW >= 400 || bodyH >= 400;
        const showPinNames = symbol.pinNameVisible && roomForNames;
        const showPinNumbers = symbol.pinNumberVisible;
        /* pin lines, names and numbers: each pin is a line from the body edge to its connection
         * point, the name sits inside the body, the number across the outside half of the line */
        for (const pin of symbol.pins) {
          const a = placePoint(pin.start.x * WIRE_SCALE, pin.start.y * WIRE_SCALE, rotation, mirror, centre);
          const b = placePoint(pin.hot.x * WIRE_SCALE, pin.hot.y * WIRE_SCALE, rotation, mirror, centre);
          const pa = { x: ox + a.x, y: oy - a.y };
          const pb = { x: ox + b.x, y: oy - b.y };
          entities.push({ id: `n${++id}`, layer: LAYER.part, color: null, type: 'line', p1: pa, p2: pb });
          const dx = pb.x - pa.x, dy = pb.y - pa.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len, uy = dy / len;          /* outward, body -> connection point */
          if (showPinNames && pin.name.trim() && !/^\d+$/.test(pin.name.trim())) {
            const nameH = PIN_NAME_HEIGHT;
            const width = pin.name.length * nameH * 0.62;
            const inset = 60;
            let nx: number, ny: number;
            if (!symbol.pinNameRotate && Math.abs(ux) >= Math.abs(uy)) {
              /* horizontal pin: the name runs inwards from the body edge */
              nx = ux < 0 ? pa.x + inset : pa.x - inset - width;
              ny = pa.y - nameH * 0.35;
            } else if (!symbol.pinNameRotate) {
              nx = pa.x + 40;
              ny = uy < 0 ? pa.y + inset : pa.y - inset - nameH;
            } else {
              /* "Pin Name Rotate": the name is printed along the pin instead of across it */
              nx = pa.x - nameH * 0.35;
              ny = uy < 0 ? pa.y + inset : pa.y - inset - width;
            }
            entities.push({
              id: `t${++id}`, layer: LAYER.pin, color: null, paperColor: PIN_NAME_INK, type: 'text',
              p: { x: nx, y: ny }, text: pin.name, h: nameH, rot: symbol.pinNameRotate ? 90 : 0
            });
          }
          /* the pin number is printed rotated across the pin line */
          let best: { number: number; x: number; y: number } | null = null;
          let bestD = Infinity;
          for (const q of pinPoints) {
            const d = Math.abs(q.x - pb.x) + Math.abs(q.y - pb.y);
            if (d < bestD) { bestD = d; best = q; }
          }
          if (showPinNumbers && best && bestD < 60) {
            entities.push({
              id: `pn${++id}`, layer: LAYER.pin, color: null, paperColor: PIN_NUMBER_INK, type: 'text',
              p: { x: (pa.x + pb.x) / 2 - 30, y: (pa.y + pb.y) / 2 - 15 },
              text: String(best.number), h: PIN_NUMBER_HEIGHT, rot: 90
            });
          }
        }
      }
      if (inst.reference.trim()) {
        entities.push({
          id: `r${++id}`, layer: LAYER.ref, color: null, type: 'text',
          p: { x: ox + 30, y: oy - 30 }, text: inst.reference, h: LABEL_HEIGHT, rot: 0
        });
      }
    }

    /* Graphic instances: the table borders (lines/boxes) and the comment texts. Both store
     * their coordinates top-down, so they are flipped into the sheet's y-up space. The lines
     * also describe the table grid, which lets each text be centred inside its own cell the way
     * Cadence prints it instead of being drawn at its raw left/top corner. */
    const pageH = height / WIRE_SCALE;
    const pageW = width / WIRE_SCALE;
    const inSheet = (x: number, y: number): boolean =>
      x >= -50 && x <= pageW + 50 && y >= -50 && y <= pageH + 50;
    const colXs: number[] = [];
    const rowYs: number[] = [];
    let tableBox: { x1: number; y1: number; x2: number; y2: number } | null = null;
    /* A note carries the offset of the graphic instance it was read from: the instance itself is
     * not placed on the sheet by this reader, so a text that belongs to one starts at the
     * instance's anchor plus its own box origin. */
    const rawTexts: Array<CommentText & { dy?: number }> = [];
    const bitmaps: number[] = page.graphics.filter((r) => r.type === 62).map((r) => r.start);
    const fy = (v: number): number => (pageH - v) * WIRE_SCALE;
    /* tbRect is expressed in output units (1/1000 inch, like the page settings); everything
     * else on the page - wires, instances, graphics - is in 1/100 inch, so convert once here.
     * (The box itself is resolved before the sheet is drawn: the printed frame ends at it.) */
    const tbWire = {
      x1: tbRect.x1 / WIRE_SCALE, y1: tbRect.y1 / WIRE_SCALE,
      x2: tbRect.x2 / WIRE_SCALE, y2: tbRect.y2 / WIRE_SCALE
    };
    for (const ref of page.graphics) {
      const shape = readGraphicShape(page.buffer, ref.start);
      if (shape) {
        const x1 = shape.x1 * WIRE_SCALE, x2 = shape.x2 * WIRE_SCALE;
        const y1 = fy(shape.y1), y2 = fy(shape.y2);
        /* a heavy-pen line prints about 5 px wide at Capture's 84% zoom, while the hairline is
         * one pixel; the viewer's pen is 1.6 px, so the heavy pen needs a multiplier of ~3 */
        const pen = shape.weight === 2 ? 3 : undefined;
        if (shape.kind === 'box') {
          /* a page that also carries a pasted picture is a diagram sheet: its frame is printed
           * dashed in OrCAD, and the drawing model has no linetype, so it is drawn as dashes */
          const dashed = bitmaps.length > 0;
          if (dashed) {
            /* Measured on the Cadence print: a 0.215" dash with a 0.072" gap on all four edges of
             * the dashed drawing field. OrCAD does not restart the pattern at a corner - each edge
             * begins somewhere inside it - so every edge carries the phase the print shows, in
             * output units (0.084 px per unit): with these four values the first dash of the top,
             * right, bottom and left edge comes out 12, 17, 10 and 7 px long, exactly as printed. */
            const PHASE = [71, 12, 12, 155];
            const corners = [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }, { x: x1, y: y1 }];
            for (let i = 0; i < 4; i++) {
              for (const seg of dashedSegments(corners[i], corners[i + 1], 215, 72, PHASE[i])) {
                entities.push({ id: `gd${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'line', p1: seg.p1, p2: seg.p2 });
              }
            }
            tableBox = { x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 };
          } else {
            tableBox = { x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 };
            /* A small box on a schematic sheet is an annotation group box - page 7 groups the
             * optional capacitors in two of them - and Capture prints those as a black dash-dot
             * outline (measured on the reference: 1 px dashes ~11 units long with a dot between,
             * i.e. 120/40/12/40 page units), not as a solid rectangle. The sheet's own frame and
             * the cover/revision tables are big boxes and keep their solid pen. */
            const spanX = Math.abs(shape.x2 - shape.x1), spanY = Math.abs(shape.y2 - shape.y1);
            const small = spanX * WIRE_SCALE < width * 0.4 && spanY * WIRE_SCALE < height * 0.4;
            if (small && !bitmaps.length) {
              const corners = [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }, { x: x1, y: y1 }];
              for (let i = 0; i < 4; i++) {
                const edge = corners[i + 1].x - corners[i].x || corners[i + 1].y - corners[i].y;
                for (const seg of dashDot(corners[i], corners[i + 1], 120, 40, 12, 40, 71)) {
                  void edge;
                  entities.push({ id: `gdd${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'line', p1: seg.p1, p2: seg.p2 });
                }
              }
              continue;
            }
            entities.push({
              id: `gb${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'polyline', closed: true, w: pen,
              pts: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
            });
          }
        } else {
          if (shape.y1 === shape.y2) rowYs.push(shape.y1); else if (shape.x1 === shape.x2) colXs.push(shape.x1);
          /* A heavy rule that runs past the paper edge is drawn only as far as the paper: sheet 4 of
           * the reference design carries a 120-unit heavy border that ends 100 units below the sheet,
           * and printed as square line caps it would hang under the frame - Capture clips it, so we
           * clip the printed segment and keep the whole record for the table's own row/column maths. */
          const within = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
          const cx1 = within(x1, 0, width), cx2 = within(x2, 0, width);
          const cy1 = within(y1, 0, height), cy2 = within(y2, 0, height);
          if (Math.abs(cx2 - cx1) + Math.abs(cy2 - cy1) < 0.5) continue;   /* wholly off the paper */
          entities.push({ id: `gl${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'line', w: pen, p1: { x: cx1, y: cy1 }, p2: { x: cx2, y: cy2 } });
        }
      } else if ((ref.type === 56 || ref.type === 57 || ref.type === 58) && !shape) {
        /* lines 56 / dashed contour boxes 57 / ellipses 58: all three keep their extent as a
         * (x1, y1, x2, y2) rectangle in top-down page units, which is what the reader returns
         * when the i16 view of a line does not validate (a diagonal stores i32 instead).
         * Capture prints the contour boxes as dot-dash outlines in the design colour - page 7
         * groups the optional capacitors in them - so they are drawn with the same pattern. */
        /* Ellipses (58) are not decoded yet: their record keeps only three corner values plus the
         * symbol colour, and the first reader that found a rectangle there was matching the
         * record's trailing padding (a constant 0,0-256,256), which is worse than drawing
         * nothing. Lines (56) and dashed boxes (57) are decoded. */
        const rect = ref.type === 58 ? null : readGraphicRect(page.buffer, ref.start);
        if (rect) {
          const ax1 = rect.x1 * WIRE_SCALE, ax2 = rect.x2 * WIRE_SCALE;
          const ay1 = fy(rect.y1), ay2 = fy(rect.y2);
          const code = page.buffer[findContentStart(page.buffer, ref.start) + 27];
          const color = ref.type === 56 || code === 48 ? null : colorOf(code);
          if (ref.type === 57) {
            const corners = [{ x: ax1, y: ay1 }, { x: ax2, y: ay1 }, { x: ax2, y: ay2 }, { x: ax1, y: ay2 }, { x: ax1, y: ay1 }];
            for (let i = 0; i < 4; i++) {
              for (const seg of dashedSegments(corners[i], corners[i + 1], 120, 60, 0)) {
                entities.push({ id: `gr${++id}`, layer: LAYER.frame, color, paperColor: color ?? '#000000', type: 'line', p1: seg.p1, p2: seg.p2 });
              }
            }
            continue;
          }
          entities.push({ id: `gl${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'line', p1: { x: ax1, y: ay1 }, p2: { x: ax2, y: ay2 } });
          continue;
        }
      }
    }
    /* every graphic instance carries its texts; they are read in their own pass, after the
     * shape pass - a record whose box was drawn (and then "continue"d) must not lose its note,
     * and that is exactly how page 7's EMC notes never reached the overlap check */
    for (const ref of page.graphics) {
      if (ref.type === 62) continue;
      try {
        rawTexts.push(...readCommentTexts(page.buffer, ref.start));
      } catch { /* keep the shapes even when one text record is broken */ }
    }
    const uniq = (list: number[]): number[] => [...new Set(list)].sort((a, b) => a - b);
    const cols = tableBox ? uniq([tableBox.x1, ...colXs, tableBox.x2]) : [];
    const rows = tableBox ? uniq([tableBox.y1, ...rowYs, tableBox.y2]) : [];
    const placedRuns: Array<{ entity: ConvertedEntity; x0: number; x1: number; baseline: number; h: number }> = [];
    const cellOf = (x: number, y: number): { cx: number; cy: number; h: number } | null => {
      if (cols.length < 2 || rows.length < 3) return null;
      let ci = -1;
      for (let i = 0; i + 1 < cols.length; i++) if (x >= cols[i] && x < cols[i + 1]) { ci = i; break; }
      let ri = -1;
      for (let i = 0; i + 1 < rows.length; i++) if (y >= rows[i] && y < rows[i + 1]) { ri = i; break; }
      if (ci < 0 || ri < 0) return null;
      const cx = (cols[ci] + cols[ci + 1]) / 2;
      const cy = (rows[ri] + rows[ri + 1]) / 2;
      const h = Math.min(120, Math.max(60, (rows[ri + 1] - rows[ri]) * WIRE_SCALE * 0.42));
      return { cx, cy, h };
    };
    /* a text may sit on the page (no dy) or on the graphic instance that carries it (dy): the
     * graphic record itself was not placed on the sheet by this reader */
    for (const t of rawTexts) {
      if (!inSheet(t.x, t.y)) continue;
      const cell = cellOf(t.x, t.y);
      const boxH = t.h ? t.h * WIRE_SCALE : 0;
      /* OrCAD records a colour per annotation; 48 is the design default and prints black, while
       * the diagram-sheet section headers are red (8). The stored colour is what Capture shows on
       * screen, so the paper preview keeps it instead of forcing black ink. */
      const ink = t.color && t.color !== 48 ? colorOf(t.color) : '#000000';
      /* A multi-line note carries raw CR/LF pairs and a box that covers every line. Capture sets
       * it as a grid of cells: each line is one row of the box (box height / line count) and each
       * character owns a cell of "longest line" width, so the note fills the box uniformly. No
       * stroke face gives that - the record's own edges do, and they are what makes the note read
       * the same as the sheet (page 7's "\u8bf4\u660e\uff1a" box). */
      if (/\r?\n/.test(t.text) && boxH > 0 && t.x2) {
        const lines = t.text.split(/\r?\n/);
        const cols = Math.max(1, ...lines.map((l) => Array.from(l).length));
        const h = (boxH / lines.length) * 0.82;
        const pitch = ((t.x2 - t.x) * WIRE_SCALE) / cols;
        entities.push({
          id: `gm${++id}`, layer: LAYER.frame, color: null, paperColor: ink, type: 'text',
          /* the client lays the grid out downwards from this corner, so it is the box's top-left:
           * the record's x/y are top-down page units, fy() flips them to the sheet's y-up space */
          p: { x: t.x * WIRE_SCALE, y: fy(t.y) }, text: t.text, h, rot: 0,
          pitch, lineHeight: boxH / lines.length,
          /* Capture sets a boxed note flush with the box's left edge, not centred in it */
          align: { h: 0, v: 0 }
        });
        continue;
      }
      /* The big titles of the diagram sheets are set in CJK brackets ("\u3010BLOCK DIAGRAM\u3011"): the
       * stored height is the font height (capitals are ~0.7 of it) and the text is centred in the
       * box. Black ink, like the rest of the printed sheet. The numbers are fitted to the Cadence
       * print by measuring the title's ink box: at 0.7 the run came out 216x19 px where the print
       * has 204x17, so the height factor drops to 0.626 and the advance is stretched to 1.09 to
       * keep the width; the print also sets the run one pixel (12 units) higher than the box top.
       * The section headers of the power-sequence sheet ("Sensor \u4e0a\u4e0b\u7535\u65f6\u5e8f") are plain
       * annotation texts, not titles: they print in the stored colour and in the stroke face, so
       * only the bracketed runs take this path. */
      if (boxH >= 150 && bitmaps.length && t.x2 && /[\u3010\u3011]/.test(t.text)) {
        const h = Math.round(boxH * 0.626);
        entities.push({
          id: `g${++id}`, layer: LAYER.frame, color: null, paperColor: '#000000', type: 'text',
          /* the printed title spaces its words wider than a text face's single space */
          p: { x: ((t.x + t.x2) / 2) * WIRE_SCALE, y: fy(t.y + boxH / WIRE_SCALE) + 12 },
          text: padCjkBrackets(t.text), h, rot: 0, xScale: 1.09, fontFamily: PAGE_TITLE_FONT,
          bold: true, align: { h: 1, v: 0 }
        });
        continue;
      }
      /* commented texts carry their own box (and therefore their real font height and width).
       * Capture's box is taller than the ink it prints: on the power-sequence sheet's section
       * headers a 19 wire-unit box shows 13 px of capitals at the 84% zoom, i.e. ~155 units, so
       * the stroke face is set to 0.82 of the box height (its ink is 0.96 of the height it is
       * asked for). */
      /* The annotation texts are set at the size Capture draws them on screen, not at the
       * stroke font's nominal box: measured against Capture's own rendering of this sheet, a
       * 310-unit caption is drawn 4-5 device units tall at its ~7.6/100-units-per-pixel screen
       * scale, i.e. ~0.14 of its nominal height - the CAD view is a small type out of the
       * drawing's own box, when a viewer renders the printed size instead the notes run into
       * each other (the \u8bf4\u660e block of the diagram sheets). Runs the sheet table sized from its
       * own cells keep that height; only the free annotations are scaled. */
      /* Page 4's red section headings are CJK strings (decoded correctly from GBK: the entity carries
       * "平台上下电时序" with 41 strokes) but come out about half the print's height at 0.36. Raising this to
       * 0.55 made page 4 marginally worse (18.30 -> 18.31), because that page's error is dominated by the
       * missing labels rather than by the headings - so the change was reverted instead of being kept on a
       * visual impression alone. Re-test once the labels are drawn and the headings dominate the error. */
      const FREE_TEXT = 0.36;
      const h = cell ? cell.h : (boxH > 0 ? Math.min(boxH, 400) * FREE_TEXT : LABEL_HEIGHT);
      const stroke = strokesFor(t.text, h);
      /* centre the run by its ink, not by its baseline: a baseline position leaves the glyphs
       * sitting low in the row, which is what made the sheet table look bottom-aligned */
      let x0 = 0, x1 = t.text.length * h * 0.6, y0 = -h * 0.75, y1 = 0;
      if (stroke.strokes && stroke.strokes.length) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const poly of stroke.strokes) for (const q of poly) {
          minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
          minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
        }
        if (Number.isFinite(minX)) { x0 = minX; x1 = maxX; y0 = minY; y1 = maxY; }
      }
      const inkW = x1 - x0;
      const boxW = t.h && t.x2 && !cell ? (t.x2 - t.x) * WIRE_SCALE : 0;
      /* The stored box is only a rough hint: a 28-character note stores 291 units of box where
       * its ink needs ~1200, and spreading the glyphs over such a box squashes the run and lets
       * the neighbouring notes land on it. The pitch layout is used only when the box is at
       * least half the natural width - the boxed captions of the cover sheet, not these notes. */
      const naturalW = stroke.strokes && stroke.strokes.length ? inkW : t.text.length * h * 0.6;
      const strokes = boxW > 0 && naturalW > 0 && boxW >= naturalW * 0.5
        ? layoutOnPitch(t.text, h, boxW)
        : stroke.strokes;
      /* the run starts at its box's left edge; its ink is usually wider than the stored x2 (the
       * record's box is only a rough hint - a 28-character note stores a 291-unit box where the
       * ink needs ~1200), so the extent for the overlap test comes from the ink */
      const px = cell
        ? cell.cx * WIRE_SCALE - inkW / 2 - x0
        : t.h && t.x2
          ? t.x * WIRE_SCALE
          : tableBox && t.y < tableBox.y1 && t.x >= tableBox.x1 && t.x <= tableBox.x2
            /* a caption above the table ([ COVER SHEET ] and friends) is centred over the table,
             * which is where OrCAD prints it, instead of being left at its raw anchor */
            ? ((tableBox.x1 + tableBox.x2) / 2) * WIRE_SCALE - inkW / 2 - x0
            : t.x * WIRE_SCALE;
      /* the stored box is the text's em box, not its ink box: Capture sets the capitals against
       * the box top (page 4's section headers leave their ~3 px of descender room at the bottom),
       * so an exact-box run is anchored by its ink top instead of its baseline */
      /* Measured on page 4: the print sets these runs about 120 units lower than the box top, i.e. its em box
       * keeps ascender room above the capitals that anchoring by the ink top throws away. */
      const py = t.h && !cell
        ? fy(t.y) - y1 - 120
        : (cell ? fy(cell.cy) : fy(t.y)) - (y0 + y1) / 2;
      const entity = {
        id: `g${++id}`, layer: LAYER.frame, color: null, paperColor: ink, type: 'text',
        p: { x: px, y: py }, text: t.text, h, rot: 0,
        fontFile: stroke.fontFile, strokes
      } as ConvertedEntity;
      entities.push(entity);
      /* remember where the run sits so the next ones can be kept clear of it (see separateOverlaps).
       * The extent has to be the ink's - a run whose strokes are longer than its stored box (a
       * red sentence with a CJK colon and punctuation) would otherwise look short and the note
       * printed over it would not be caught. */
      placedRuns.push({ entity, x0: px, x1: px + Math.max(inkW, 0), baseline: py, h });

    }
    /* The annotation records do not carry a paragraph layout: runs that share a line would be
     * printed on top of each other. Stack the ones that collide. */
    {
      const runs = placedRuns.map((r) => ({ x0: r.x0, x1: r.x1, baseline: r.baseline, h: r.h }));
      separateOverlaps(runs);
      placedRuns.forEach((r, i) => {
        const dy = runs[i].baseline - r.baseline;
        const text = r.entity as { p?: { x: number; y: number }; text?: string };
        if (dy !== 0 && text.text !== undefined && text.p) text.p = { x: text.p.x, y: text.p.y + dy };
      });
    }

    /* Net names on wires. The wire record's id field is the net's dbId (0x0113-tagged) and page.nets maps it
     * to the name, so the name can be lettered where the net actually is. The label records cannot do this
     * themselves: they contain neither a net id nor a name nor a usable position (nine paths tested, see
     * README 6.1.2c). A label hangs off a free wire end, so the name is placed at an endpoint whose node no
     * other wire shares, one name per net. */
    if (DRAW_NET_NAMES && page.nets.length && page.wires.length) {
      const netName = new Map<number, string>();
      for (const n of page.nets) netName.set(n.id >>> 0, n.name);
      const ends: Array<{ x: number; y: number; net: number }> = [];
      for (const ref of page.wires) {
        let w;
        try { w = readWire(page.buffer, ref.start); } catch { continue; }
        const id = w.id >>> 0;
        ends.push({ x: w.start.x, y: w.start.y, net: id });
        ends.push({ x: w.end.x, y: w.end.y, net: id });
      }
      /* node degree: how many wire ends share a point (rounded to whole units) */
      const degree = new Map<string, number>();
      for (const e of ends) {
        const k = `${Math.round(e.x)},${Math.round(e.y)}`;
        degree.set(k, (degree.get(k) || 0) + 1);
      }
      /* A label hangs off a DANGLING end: a wire end that no other wire shares AND that has no pin on it.
       * Measured on page 8, that rule selects 109 ends against the print's 106 labels - which is why the
       * earlier "one name per net" rule was wrong: the print labels an END, and one net can own several. */
      const pins: Array<{ x: number; y: number }> = [];
      for (const ref of page.placedInstances) {
        let list: Array<{ x: number; y: number }> = [];
        try { list = readPinInstances(page.buffer, ref.start); } catch { list = []; }
        for (const q of list) pins.push({ x: q.x, y: q.y });
      }
      const free = ends.filter((e) => {
        const k = `${Math.round(e.x)},${Math.round(e.y)}`;
        if ((degree.get(k) || 0) !== 1) return false;
        return !pins.some((q) => Math.abs(q.x - e.x) <= 10 && Math.abs(q.y - e.y) <= 10);
      });
      const placed: Array<{ x: number; y: number }> = [];
      for (const e of free) {
        const name = netName.get(e.net);
        if (!name) continue;
        const wx = e.x * WIRE_SCALE;
        const wy = flipY(e.y);
        if (placed.some((q) => Math.abs(q.x - wx) < 120 && Math.abs(q.y - wy) < 80)) continue;
        placed.push({ x: wx, y: wy });
        /* The print sets the label to the LEFT of the wire end, right-aligned against it, so the text runs
         * away from the wire instead of across it. */
        entities.push({
          id: `nn${++id}`, layer: LAYER.frame, color: null, paperColor: NET_NAME_INK, type: 'text',
          p: { x: wx + 40, y: wy - NET_NAME_HEIGHT * 0.35 }, text: name, h: NET_NAME_HEIGHT, rot: 0
        });
      }
    }
    /* Pasted pictures. A page can hold several (the power-sequence sheet has five); each record
     * carries the image blob and the display rectangle OrCAD draws it in, so the pictures are
     * placed exactly where OrCAD shows them. The flow layout below is only the fallback for a
     * record whose rectangle cannot be decoded. */
    const drawable = tableBox ?? { x1: 200, y1: 120, x2: pageW - 200, y2: pageH - 120 };
    /* keep the pictures clear of the title block: it sits in the lower-right corner, so the
     * drawing area for pictures stops above it when they share the same band */
    const sheetArea = { x1: 200, y1: 120, x2: pageW - 200, y2: pageH - 120 };
    /* The picture layout works in top-down page coordinates (drawable.y1 is the top edge), while
     * tbWire is y-up: convert the title block's band first, then stop the pictures above it. The
     * margin is a couple of percent of the sheet because the block's frame is drawn with a
     * heavier pen and a hairline gap still reads as an overlap on screen. */
    const tbTopDownTop = pageH - tbWire.y2;
    const overlapsTitleBand = tbWire.x2 > sheetArea.x1 && tbWire.x1 < sheetArea.x2;
    if (!tableBox && overlapsTitleBand) {
      drawable.y2 = Math.min(drawable.y2, tbTopDownTop - Math.max(12, pageH * 0.02));
    }
    /* one screen pixel in wire units: a metric sheet stores its page in 1/1000 mm while the
     * drawing is in 1/100 mm, so 1/96 inch is 26.46 wire units there instead of 100/96 */
    const PX = page.settings.isMetric ? 26.46 : 100 / 96;
    const GAP = 30;
    interface PicItem {
      key: string;
      size: { w: number; h: number } | null;
      /** stored display rectangle in wire units (top-down), when the record carries one */
      rect?: { x1: number; y1: number; x2: number; y2: number } | null;
    }
    interface PicRow { items: PicItem[]; height: number }
    /* A pasted picture records its display rectangle in the page stream (four i32 corners, then
     * the source pixel size). That rectangle is what OrCAD draws, so decode it and keep the
     * flow layout only for records that do not carry one. */
    const pics: PicItem[] = [];
    bitmaps.forEach((start, i) => {
      const pic = extractBitmap(page.buffer, start);
      if (!pic) return;
      const key = `orcad-${pages.indexOf(page)}-${i}`;
      pictures.set(key, pic);
      const size = imageSize(pic.data);
      pics.push({ key, size, rect: readBitmapRect(page.buffer, start, size) });
    });

    /* Pictures that all carry their rectangle are placed exactly where OrCAD prints them, so the
     * sheet matches 1:1 instead of being re-flowed. OrCAD stretches the bitmap into that frame
     * (the five pictures of the power-sequence sheet are scaled by different factors, and two of
     * them non-uniformly), so the frame is filled rather than aspect-fitted. */
    if (pics.length && pics.every((p) => p.rect)) {
      for (const p of pics) {
        const r = p.rect!;
        if (r.x1 < -50 || r.y1 < -50 || r.x2 > pageW + 50 || r.y2 > pageH + 50) continue;
        entities.push({
          id: `bmp${++id}`, layer: LAYER.pic, color: null, type: 'polyline', closed: true,
          ole: p.key, stretch: true,
          pts: [
            { x: r.x1 * WIRE_SCALE, y: fy(r.y1) },
            { x: r.x2 * WIRE_SCALE, y: fy(r.y1) },
            { x: r.x2 * WIRE_SCALE, y: fy(r.y2) },
            { x: r.x1 * WIRE_SCALE, y: fy(r.y2) }
          ]
        });
      }
    } else {
    /* Lay the pictures out as rows: a very wide picture takes a row of its own (it is a strip
     * under the diagrams on these sheets), the others pair up two per row. A row is as tall as
     * its tallest picture, so nothing can overlap, and the whole block is scaled down at the end
     * when the rows together are taller than the drawing area. */
    const availW = drawable.x2 - drawable.x1;
    const availH = drawable.y2 - drawable.y1;
    const aspectOf = (p: PicItem): number => (p.size && p.size.h > 0 ? p.size.w / p.size.h : 1.4);
    const naturalOf = (p: PicItem): { w: number; h: number } =>
      p.size && p.size.w > 0 && p.size.h > 0
        ? { w: p.size.w * PX, h: p.size.h * PX }
        : { w: availW / 2, h: availH / 4 };
    const picRows: PicRow[] = [];
    for (const p of pics) {
      const last: PicRow | undefined = picRows[picRows.length - 1];
      const rowIsWide = !!last && last.items.some((q) => aspectOf(q) > 1.8);
      if (aspectOf(p) > 1.8 || !last || last.items.length >= 2 || rowIsWide) picRows.push({ items: [p], height: 0 });
      else last.items.push(p);
    }
    for (const row of picRows) {
      const cols = row.items.length;
      const colW = (availW - GAP * (cols - 1)) / cols;
      row.height = Math.max(...row.items.map((p) => {
        const n = naturalOf(p);
        return n.h * Math.min(1, colW / n.w);
      }));
    }
    const totalH = picRows.reduce((sum, r) => sum + r.height, 0) + GAP * Math.max(0, picRows.length - 1);
    const fit = Math.min(1, availH / Math.max(1, totalH));
    let y = drawable.y1;
    for (const row of picRows) {
      const rowH = row.height * fit;
      const cols = row.items.length;
      const colW = (availW - GAP * (cols - 1)) / cols;
      row.items.forEach((p, i) => {
        const n = naturalOf(p);
        const scale = Math.min(1, colW / n.w) * fit;
        const w = n.w * scale;
        const h = n.h * scale;
        const bx1 = drawable.x1 + i * (colW + GAP) + (colW - w) / 2;
        const by1 = y + (rowH - h) / 2;
        entities.push({
          id: `bmp${++id}`, layer: LAYER.pic, color: null, type: 'polyline', closed: true,
          ole: p.key,
          pts: [
            { x: bx1 * WIRE_SCALE, y: fy(by1) },
            { x: (bx1 + w) * WIRE_SCALE, y: fy(by1) },
            { x: (bx1 + w) * WIRE_SCALE, y: fy(by1 + h) },
            { x: bx1 * WIRE_SCALE, y: fy(by1 + h) }
          ]
        });
      });
      y += rowH + GAP * fit;
    }
    }

    /* Title block: the frame sits in the sheet's bottom-right corner and its box comes from the
     * TitleBlock instance (resolved at the top of the page). The block is printed black on the
     * paper: five equal rows, label/value columns at the anchors the title block symbol defines. */
    {
      const b = tbRect;
      const sheetNo = pages.indexOf(page) + 1;
      /* The title block is laid out like the printed one: company on its own line, then the
       * label/value cells the reference sheet shows. The frame lines are drawn from the same
       * box so the block looks like a table instead of loose text. Values that the design does
       * store are used; the document number and revision come from the design's file name (that
       * is where OrCAD's "Document No" comes from), the rest from the page record. */
      const field = (label: string): string | undefined => {
        const v = titleFields?.find((f) => f.label === label)?.value;
        if (!v) return undefined;
        const cleaned = v.replace(/^[^:]*:\s*/, '').trim();
        return cleaned || undefined;
      };
      const stem = name.replace(/\.[^.]+$/, '');
      const revMatch = /REV\s*([\d.]+)/i.exec(stem);
      /* The date cell of an OrCAD title block is an auto field: the design stores only the
       * variable ("date_auto"), so the cell prints the date the sheet was last written. The page
       * stream keeps exactly that stamp (u32 unix seconds in the page settings), and it is what the
       * Cadence print of this sheet shows - 2026-06-23, while the design as a whole was modified a
       * week later. Falling back to "today" keeps the cell filled for pages without a stamp. */
      const autoDate = (stamp?: number): string => {
        const when = stamp && stamp > 0 ? new Date(stamp * 1000) : new Date();
        const day = Number.isNaN(when.getTime()) ? new Date() : when;
        const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day.getDay()];
        const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
          'September', 'October', 'November', 'December'][day.getMonth()];
        return `${weekday}, ${month} ${day.getDate()}, ${day.getFullYear()}`;
      };
      const H = b.y2 - b.y1;
      const company = field('Company') ?? '';
      /* The design stores the unresolved variable as "Page Name_auto"; Cadence prints it with the
       * space it carries (the underscore belongs to the variable's *name*), so it is not rewritten. */
      const titleValue = field('Title') ?? page.name;
      const rev = revMatch ? revMatch[1] : '';
      const docNo = stem;
      const size = page.pageSize || '';
      const department = field('Department') ?? '';
      const designer = field('Designer') ?? '';
      const date = field('Date') ?? autoDate(page.settings.modifyDate || page.settings.createDate);

      /* The title block, laid out from the print rather than from tuned offsets.
       *
       * The block is five equal bands (k = 0 bottom .. 4 top) and the print puts its lettering ON each
       * band. Position and size are separate concerns here, which is the point of this rewrite: the old
       * code derived the baseline from the font size (`y - h/2`), so any change to one moved the other and
       * three rounds of tuning made every page worse. Now
       *
       *     baseline = bandBottom + rowH * BASELINE_SHARE     (no h in it)
       *     size     = rowH * SIZE_SHARE                      (no position in it)
       *
       * so the two can be measured and set independently.
       *
       * The x positions are shares of the block's width, read off the Capture print of page 5 (block
       * 844x232 px at the bench's pixel density): the labels start at .053, and each value follows its own
       * label - the print stores every field at its own position, so the values do not share one offset.
       * The right half is split by the two dividers the print draws (.72 for the two upper rows, .575 for
       * the two lower ones). */
      const blockW = b.x2 - b.x1;
      const rowH = H / 5;
      const BASELINE_SHARE = 0.60;      /* from the band's bottom to the text baseline */
      /* Size sweep on page 5: 0.24 -> MAE 2.53, 0.26 -> 2.54, 0.30 -> 2.56, 0.40 -> 2.63. Every step down buys
       * ~0.01 MAE while moving our ink AWAY from the print (0.94 % -> 0.84 % against the print's 1.45 %), so
       * size is not the remaining error - it is just drawing the lettering paler. Kept at 0.30, the value the
       * round that improved all 18 pages validated. */
      const SIZE_SHARE = 0.30;          /* the field lettering's size, as a share of the band height */
      const COMPANY_SIZE_SHARE = 0.54;
      /* Report positions from the block's bottom edge: the block rectangle is written top-down (b.y1 is
       * the upper edge), so a share from the bottom has to be subtracted from b.y2 - measuring up from
       * b.y1 put the Date row below the block. */
      const at = (fx: number, fy: number): { x: number; y: number } => ({ x: b.x1 + blockW * fx, y: b.y2 - H * fy });
      /* band k's baseline, as a share of the block's height (rowH/H = .2 per band) */
      /* band 0 is the TOP row (the company line) and band 4 the bottom (Date), which is the order
       * the print reads in; t() measures up from b.y2, so the share is taken from the top. */
      const band = (k: number): number => (k * 0.2) + (0.2 * BASELINE_SHARE);
      const sizeOf = (share = SIZE_SHARE): number => rowH * share;
      const put = (text: string, fx: number, fy: number, opts: { h?: number; bold?: boolean; scale?: number; centre?: boolean } = {}): void => {
        if (!text) return;
        const a = at(fx, fy);
        entities.push({
          id: `tt${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'text',
          p: { x: a.x, y: a.y }, text, h: opts.h ?? sizeOf(), rot: 0,
          xScale: opts.scale ?? (opts.bold ? 0.98 : 1.03),
          fontFamily: PAGE_FONT, align: { h: opts.centre ? 1 : 0, v: 0 }, bold: opts.bold
        });
      };
      /* company band (k = 4), centred across the block */
      if (company) {
        const a = at(0.5, band(0));
        entities.push({
          id: `tt${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'text',
          p: a, text: company, h: sizeOf(COMPANY_SIZE_SHARE), rot: 0, xScale: 1.2, em: sizeOf(COMPANY_SIZE_SHARE) * 1.23,
          fontFamily: PAGE_FONT, align: { h: 1, v: 0 }, pen: 0.35
        });
      }
      /* left column: k = 3 Title, 2 Document No., 1 Department, 0 Date */
      put('Title :', 0.053, band(1), { bold: true });
      put(titleValue, 0.158, band(1), { bold: true });
      put('Document No. :', 0.057, band(2), { bold: true });
      /* the label is the widest in the column: at 0.136 the value ran into it ("Document N?DS-2J0K4"),
       * so its value starts clear of the label's last glyph */
      put(docNo, 0.232, band(2), { bold: true });
      put('Department :', 0.057, band(3), { bold: true });
      put(department, 0.237, band(3), { bold: true });
      put('Date :', 0.057, band(4), { bold: true });
      put(date, 0.166, band(4));
      /* right column: Rev / Size in the upper cells, Designer / Sheet in the lower ones */
      put('Rev', 0.776, band(1), { bold: true });
      put(rev, 0.877, band(1), { bold: true });
      put('Size', 0.774, band(2), { bold: true });
      put(size, 0.847, band(2), { bold: true });
      put('Designer :', 0.646, band(3), { bold: true });
      put(designer, 0.800, band(3), { bold: true });
      put('Sheet', 0.664, band(4), { bold: true });
      put(String(sheetNo), 0.776, band(4), { bold: true });
      put('of', 0.832, band(4), { bold: true });
      put(String(pages.length), 0.889, band(4), { bold: true });
      /* frame: outer rectangle, four row separators, two column dividers. The Cadence print uses
       * the same hairline pen for all of it (the frame's right/bottom edges are the sheet border). */
      entities.push({
        id: `tb${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'polyline', closed: true, w: 0.62,
        pts: [{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x2, y: b.y2 }, { x: b.x1, y: b.y2 }]
      });
      for (let i = 1; i < 5; i++) {
        entities.push({
          id: `tl${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'line', w: 0.62,
          p1: { x: b.x1, y: b.y1 + rowH * i }, p2: { x: b.x2, y: b.y1 + rowH * i }
        });
      }
      entities.push({
        id: `tvm${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'line', w: 0.62,
        p1: { x: b.x1 + blockW * 0.72, y: b.y1 + rowH * 2 }, p2: { x: b.x1 + blockW * 0.72, y: b.y1 + rowH * 4 }
      });
      entities.push({
        id: `tvl${++id}`, layer: LAYER.title, color: null, paperColor: '#000000', type: 'line', w: 0.62,
        p1: { x: b.x1 + blockW * 0.575, y: b.y1 }, p2: { x: b.x1 + blockW * 0.575, y: b.y1 + rowH * 2 }
      });
    }

    /* Bind the paper (print) ink once, here: an entity that carries its own colour keeps it,
     * everything else follows Capture's per-class palette. Doing it in one pass keeps the reader
     * itself colour-agnostic (the records only say "use the layer colour"). */
    for (const e of entities) {
      if (e.paperColor) continue;
      e.paperColor = e.color ?? paperInk(e.layer);
    }
    docPages.push({ name: page.name, entities });
  }

  const doc: ConvertedDoc = {
    format: 'HiCAD',
    version: 1,
    name,
    currentLayer: LAYER.wire,
    layers,
    entities: docPages[0]?.entities || [],
    pages: docPages,
    /* The Cadence print uses one hairline pen for the whole sheet: the border, the table rules and
     * the wires are all a single device pixel of ink. Measured on the reference rasters: 78.6% of
     * the blue-ink vertical runs are one pixel tall, and the same measurement on a 1.6 px pen gives
     * 56.9% (i.e. every line came out one antialiased pixel too heavy). Ink coverage measured on
     * one wire at the same zoom: reference 0.75 px, a 1.6 px pen 1.75 px, a 1.0 px pen 1.26 px, a
     * 0.65 px pen 0.8 px - so the pen that reproduces the print is the last one. */
    lineScale: 0.65
  };
  /* summarise what the page actually contains rather than what was read: the old stats only
   * counted wires, which made a 10k-entity drawing look like a 2.4k-entity one */
  const byType: Record<string, number> = {};
  for (const page of docPages) for (const entity of page.entities) byType[entity.type] = (byType[entity.type] || 0) + 1;
  const outputEntities = docPages.reduce((n, p) => n + p.entities.length, 0);
  if (unplacedLabels || titleBlockRulesMissing) {
    byType['unplaced-label'] = unplacedLabels;
    byType['title-block-rules-missing'] = titleBlockRulesMissing;
  }
  const stats: ConvertStats = {
    source: 'orcad',
    sourceEntities: wires + labels + parts + unplacedLabels,
    outputEntities,
    layers: layers.length,
    blocks: 0,
    skipped: 0,
    byType,
    ms: Date.now() - started
  };
  return { doc, stats, pictures };
}




