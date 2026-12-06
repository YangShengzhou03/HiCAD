/* Page splitting: a drawing that holds several framed sheets side by side in model space
 * becomes one page per frame.
 *
 * Three ways to find the frames, tried in order: block references whose drawn outline is a
 * sheet size; exploded frame rectangles drawn directly in model space; and, as a last resort,
 * clusters of geometry that look like equal sheets sitting apart. The resulting pages are
 * ordered the way the sheets are read - left to right across a row, then the next row. */

import { apply, mul, rot, scale, translate } from './matrix.js';

export interface FrameBox { x1: number; y1: number; x2: number; y2: number }

const CJK_CHARS = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Bounding box of one converted entity; text is estimated because it carries no box. */
function entityBox(e: any): FrameBox | null {
  if (!e) return null;
  if (e.type === 'line') {
    return { x1: Math.min(e.p1.x, e.p2.x), y1: Math.min(e.p1.y, e.p2.y), x2: Math.max(e.p1.x, e.p2.x), y2: Math.max(e.p1.y, e.p2.y) };
  }
  if (e.type === 'circle') return { x1: e.c.x - e.r, y1: e.c.y - e.r, x2: e.c.x + e.r, y2: e.c.y + e.r };
  if (e.type === 'text') {
    const text = String(e.text || '');
    const cjk = (text.match(new RegExp(CJK_CHARS, 'g')) || []).length;
    const latin = Math.max(0, text.length - cjk);
    const w = Math.max(1, (e.h || 2.5) * (cjk * 1.05 + latin * 0.62));
    const h = Math.max(1, e.h || 2.5);
    const rot = e.rot || 0;
    const c = Math.cos(rot), s = Math.sin(rot);
    const xs = [0, w].flatMap((x) => [0, h].map((y) => x * c - y * s));
    const ys = [0, w].flatMap((x) => [0, h].map((y) => x * s + y * c));
    return {
      x1: e.p.x + Math.min(...xs), y1: e.p.y + Math.min(...ys),
      x2: e.p.x + Math.max(...xs), y2: e.p.y + Math.max(...ys)
    };
  }
  const pts: any[] = e.pts || (e.p1 ? [e.p1, e.p2] : []);
  if (!pts.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y); }
  return { x1, y1, x2, y2 };
}

/* Bounding box of a block definition using DRAWN geometry only. Text is skipped
 * on purpose: its width has to be estimated and a wide note would otherwise
 * shift the frame rectangle and make every clipped page land slightly off. */
function blockGeometryBox(br: any): FrameBox | null {
  let box: FrameBox | null = null;
  const add = (p: any): void => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    if (!box) box = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
    else { box.x1 = Math.min(box.x1, p.x); box.y1 = Math.min(box.y1, p.y); box.x2 = Math.max(box.x2, p.x); box.y2 = Math.max(box.y2, p.y); }
  };
  for (const e of br.entities || []) {
    if (e.type === 'LINE') { add(e.startPoint || e.p1); add(e.endPoint || e.p2); }
    else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') { for (const v of e.vertices || []) add(v); }
    else if (e.type === 'CIRCLE' || e.type === 'ARC') {
      const c = e.center; const r = Number(e.radius) || 0;
      if (c) { add({ x: c.x - r, y: c.y - r }); add({ x: c.x + r, y: c.y + r }); }
    } else if (e.type === 'SOLID' || e.type === 'TRACE' || e.type === '3DFACE') {
      for (const p of [e.corner1, e.corner2, e.corner3, e.corner4]) add(p);
    } else if (e.type === 'HATCH') {
      for (const path of e.boundaryPaths || []) {
        for (const p of path?.polyline?.points || []) add(p);
        for (const edge of path?.edges || []) { add(edge.start); add(edge.end); }
      }
    } else if (e.type === 'SPLINE') {
      for (const p of e.fitPoints || e.controlPoints || []) add(p);
    } else if (e.type === 'ELLIPSE') {
      const c = e.center; const major = e.majorAxisEndPoint; const len = major ? Math.hypot(major.x, major.y) : 0;
      if (c) { add({ x: c.x - len, y: c.y - len }); add({ x: c.x + len, y: c.y + len }); }
    }
  }
  return box;
}

/* ISO A series (mm): frames in model space are inserted at 1:1 in mm. */
const PAPER_SIZES: Array<[number, number]> = [[1189, 841], [841, 594], [594, 420], [420, 297], [297, 210], [210, 148]];
const FRAME_NAME = /图框|标题栏|frame|title\s*block/i;

function paperSizeFor(w: number, h: number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestErr = Infinity;
  for (const [a, b] of PAPER_SIZES) {
    for (const [sw, sh] of [[a, b], [b, a]] as Array<[number, number]>) {
      const err = Math.abs(w - sw) + Math.abs(h - sh);
      if (err <= 0.04 * (sw + sh) * 0.5 + 6 && err < bestErr) { best = [sw, sh]; bestErr = err; }
    }
  }
  return best;
}

/* Last resort for drawings whose frames are neither blocks nor polylines (they may be
 * plain LINE work): group the model by proximity. Two or more equally sized clusters that
 * sit apart from each other are sheets side by side, so each becomes a page. */
function framesFromClusters(model: any[]): FrameBox[] {
  const boxes: Array<FrameBox & { i: number }> = [];
  for (let i = 0; i < model.length; i++) {
    if (model[i]?.placeholder) continue;
    const b = entityBox(model[i]);
    if (!b) continue;
    if (b.x2 - b.x1 > 3000 || b.y2 - b.y1 > 2000) continue;   /* skip absurd outliers */
    boxes.push({ ...b, i });
  }
  if (boxes.length < 20) return [];
  const CELL = 10;
  const cells = new Map<string, number[]>();
  const key = (cx: number, cy: number): string => `${cx}:${cy}`;
  for (const b of boxes) {
    const cx1 = Math.floor(b.x1 / CELL), cx2 = Math.floor(b.x2 / CELL);
    const cy1 = Math.floor(b.y1 / CELL), cy2 = Math.floor(b.y2 / CELL);
    for (let cx = cx1; cx <= cx2 && cx - cx1 < 400; cx++) {
      for (let cy = cy1; cy <= cy2 && cy - cy1 < 400; cy++) {
        const k = key(cx, cy);
        const list = cells.get(k);
        if (list) list.push(b.i); else cells.set(k, [b.i]);
      }
    }
  }
  const parent = new Map<number, number>();
  const find = (a: number): number => {
    let r = a;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r) as number;
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const list of cells.values()) {
    for (let k = 1; k < list.length; k++) union(list[0], list[k]);
  }
  const groups = new Map<number, FrameBox>();
  for (const b of boxes) {
    const root = find(b.i);
    const g = groups.get(root);
    if (!g) groups.set(root, { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 });
    else {
      g.x1 = Math.min(g.x1, b.x1); g.x2 = Math.max(g.x2, b.x2);
      g.y1 = Math.min(g.y1, b.y1); g.y2 = Math.max(g.y2, b.y2);
    }
  }
  const sheets = [...groups.values()].filter((g) => g.x2 - g.x1 >= 150 && g.y2 - g.y1 >= 100);
  if (sheets.length < 2) return [];
  /* the sheets have to look alike, otherwise this is one drawing plus stray geometry */
  const ws = sheets.map((s) => s.x2 - s.x1), hs = sheets.map((s) => s.y2 - s.y1);
  const near = (v: number[], tol: number): boolean => Math.max(...v) / Math.max(0.01, Math.min(...v)) <= tol;
  if (!near(ws, 1.35) || !near(hs, 1.35)) return [];
  return sheets;
}

/* Frames drawn as plain polyline rectangles (no block reference): many drawings explode
 * their 图框, so sheets sit side by side in model space with nothing to insert. Collect
 * closed, axis-aligned rectangles of sheet-like size, then keep the outermost one of each
 * group (a sheet usually has an inner border nested inside it). */
function framesFromGeometry(model: any[]): FrameBox[] {
  const boxes: FrameBox[] = [];
  for (const e of model) {
    if (e.type !== 'polyline' || e.placeholder) continue;
    const pts = e.pts || [];
    /* the closed flag is unreliable for exploded blocks, so the shape of the outline is
     * what counts: 4..8 axis-aligned corners whose bounding box has sheet proportions */
    if (pts.length < 4 || pts.length > 8) continue;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const p of pts) { x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y); }
    const w = x2 - x1, h = y2 - y1;
    if (w < 150 || h < 100 || w > 1600 || h > 1200) continue;
    /* sheet proportions only: an A-series ratio, landscape or portrait, so a wide OLE
     * picture box or a detail view is not mistaken for a page */
    const ratio = w / h;
    const sheetRatio = (ratio >= 1.15 && ratio <= 1.85) || (ratio >= 0.54 && ratio <= 0.87);
    if (!sheetRatio) continue;
    /* every edge has to be horizontal or vertical - rejects the odd polygon blob */
    let axisAligned = true;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      if (dx > 0.5 && dy > 0.5) { axisAligned = false; break; }
    }
    if (!axisAligned) continue;
    if (boxes.some((f) => f.x1 <= x1 + 1 && f.y1 <= y1 + 1 && f.x2 >= x2 - 1 && f.y2 >= y2 - 1)) continue;
    boxes.push({ x1, y1, x2, y2 });
  }
  /* nested inner borders are dropped in favour of the outer rectangle */
  const outer = boxes.filter((b, i) => !boxes.some((o, j) => {
    if (i === j) return false;
    const insideX = o.x1 <= b.x1 + 1 && o.x2 >= b.x2 - 1;
    const insideY = o.y1 <= b.y1 + 1 && o.y2 >= b.y2 - 1;
    const bigger = (o.x2 - o.x1) * (o.y2 - o.y1) > (b.x2 - b.x1) * (b.y2 - b.y1) + 1;
    return insideX && insideY && bigger;
  }));
  return outer;
}

/* Inner drawing border of a sheet whose frame is drawn directly in model space (the usual
 * Chinese template: outer border on the sheet extents, inner border with a 25 mm binding
 * margin on the left and 10 mm on the other sides). Tables that lost their insertion point
 * have to dock against this border - docking against the drawing extents instead puts a
 * title block half outside the frame. */
export function detectSheetBorder(entities: any[]): FrameBox | null {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  const add = (p: any): void => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y);
  };
  /* long axis-parallel lines are the only candidates for a border; they are collected in
   * the same pass that measures the sheet */
  const spans: Array<{ horizontal: boolean; at: number; length: number }> = [];
  for (const e of entities) {
    if (!e) continue;
    if (e.type === 'line') {
      add(e.p1); add(e.p2);
      const dx = Math.abs(e.p2.x - e.p1.x), dy = Math.abs(e.p2.y - e.p1.y);
      if (dy <= 0.05) spans.push({ horizontal: true, at: e.p1.y, length: dx });
      else if (dx <= 0.05) spans.push({ horizontal: false, at: e.p1.x, length: dy });
    } else if (e.type === 'polyline') for (const p of e.pts || []) add(p);
    else if (e.type === 'text') add(e.p);
    else if (e.type === 'circle') { add({ x: e.c.x - e.r, y: e.c.y - e.r }); add({ x: e.c.x + e.r, y: e.c.y + e.r }); }
  }
  const W = x2 - x1, H = y2 - y1;
  if (!(W > 100) || !(H > 100)) return null;
  /* the border is the long line sitting 0.5..40 mm inside each edge */
  const edges = (horizontal: boolean, low: number, high: number): [number, number] | null => {
    const at = spans.filter((s) => s.horizontal === horizontal && s.length >= (horizontal ? W : H) * 0.7).map((s) => s.at);
    const near = at.filter((v) => v - low > 0.4 && v - low <= 40);
    const far = at.filter((v) => high - v > 0.4 && high - v <= 40);
    return near.length && far.length ? [Math.min(...near), Math.max(...far)] : null;
  };
  const hx = edges(false, x1, x2), hy = edges(true, y1, y2);
  if (!hx || !hy || hx[1] - hx[0] <= W * 0.7 || hy[1] - hy[0] <= H * 0.7) return null;
  return { x1: hx[0], y1: hy[0], x2: hx[1], y2: hy[1] };
}

/* Split a model-space drawing that holds several framed sheets side by side into
 * one page per frame. The page rectangle is the frame block's DRAWN outline
 * (420x297 etc.), never a re-centred approximation of it. */
export function splitByFrames(inserts: any[], blocks: Map<string, any>, model: any[]): { name: string; entities: any[] }[] {
  const frames: Array<FrameBox & { pageNo?: number }> = [];
  for (const e of inserts) {
    if (!e || e.type !== 'INSERT' || !e.name) continue;
    const br = blocks.get(String(e.name));
    if (!br) continue;
    const geom = blockGeometryBox(br);
    if (!geom) continue;
    if (Math.abs(Math.sin(e.rotation || 0)) > 0.05 && Math.abs(Math.cos(e.rotation || 0)) > 0.05) continue;
    const base = br.basePoint || { x: 0, y: 0 };
    const m = mul(
      translate(e.insertionPoint?.x || 0, e.insertionPoint?.y || 0),
      mul(rot(e.rotation || 0), mul(scale(e.xScale || 1, e.yScale || 1), translate(-base.x, -base.y)))
    );
    const corners = [{ x: geom.x1, y: geom.y1 }, { x: geom.x2, y: geom.y1 }, { x: geom.x2, y: geom.y2 }, { x: geom.x1, y: geom.y2 }].map((p) => apply(m, p));
    const box: FrameBox = {
      x1: Math.min(...corners.map((p) => p.x)), y1: Math.min(...corners.map((p) => p.y)),
      x2: Math.max(...corners.map((p) => p.x)), y2: Math.max(...corners.map((p) => p.y))
    };
    if (box.x2 - box.x1 < 150 || box.y2 - box.y1 < 100) continue;
    const isFrameName = FRAME_NAME.test(String(e.name));
    if (!paperSizeFor(box.x2 - box.x1, box.y2 - box.y1) && !isFrameName) continue;
    if (frames.some((f) => Math.abs(f.x1 - box.x1) < 1 && Math.abs(f.y1 - box.y1) < 1)) continue;
    let pageNo: number | undefined;
    for (const at of e.attribs || []) {
      if (String(at?.tag || '') === '第几页') {
        const n = parseInt(String(at?.text?.text ?? '').trim(), 10);
        if (Number.isFinite(n)) pageNo = n;
      }
    }
    frames.push({ ...box, pageNo });
  }
  /* exploded frames: rectangles drawn directly in model space */
  for (const box of framesFromGeometry(model)) {
    if (frames.some((f) => Math.abs(f.x1 - box.x1) < 2 && Math.abs(f.y1 - box.y1) < 2)) continue;
    frames.push({ ...box });
  }
  /* nothing recognised yet, but the model looks like several sheets side by side */
  if (frames.length < 2) {
    for (const box of framesFromClusters(model)) {
      if (frames.some((f) => Math.abs(f.x1 - box.x1) < 2 && Math.abs(f.y1 - box.y1) < 2)) continue;
      frames.push({ ...box });
    }
  }
  if (!frames.length) return [];
  /* Reading order: left to right across a row, then the next row down - the way the sheets
   * are numbered. Sorting by x alone reads them column by column (a 2-row x 13-column set
   * came out top-left, bottom-left, top-2nd, bottom-2nd ...). Rows are found by grouping
   * frames whose vertical centres line up within half a sheet height; the row pitch on such
   * a set is larger than that, so rows never merge. */
  {
    const heights = frames.map((f) => f.y2 - f.y1).sort((a, b) => a - b);
    const typical = heights[Math.floor(heights.length / 2)] || 1;
    const tol = typical * 0.5;
    const rows: { cy: number; items: typeof frames }[] = [];
    for (const f of [...frames].sort((a, b) => (b.y1 + b.y2) / 2 - (a.y1 + a.y2) / 2)) {
      const cy = (f.y1 + f.y2) / 2;
      const row = rows.find((r) => Math.abs(r.cy - cy) <= tol);
      if (row) {
        row.items.push(f);
        row.cy = row.items.reduce((s, i) => s + (i.y1 + i.y2) / 2, 0) / row.items.length;
      } else {
        rows.push({ cy, items: [f] });
      }
    }
    rows.sort((a, b) => b.cy - a.cy);
    const ordered = rows.flatMap((r) => r.items.sort((a, b) => a.x1 - b.x1));
    frames.length = 0;
    frames.push(...ordered);
  }
  /* A text box has to be estimated, so a wide note sitting just outside the frame
   * can appear to graze it. Require a real overlap (a sliver counts only for
   * zero-width geometry such as the frame's own border line). */
  const overlaps = (b: FrameBox, f: FrameBox): boolean => {
    const ox = Math.min(b.x2, f.x2) - Math.max(b.x1, f.x1);
    const oy = Math.min(b.y2, f.y2) - Math.max(b.y1, f.y1);
    if (ox < -0.25 || oy < -0.25) return false;
    const wide = (b.x2 - b.x1) > 1 && ox < 0.75;
    const tall = (b.y2 - b.y1) > 1 && oy < 0.75;
    return !wide && !tall;
  };
  /* Sheets sit a few mm apart, so the clip rectangle may be grown by a hair without
   * pulling in the neighbouring sheet. Without it a wide title-block line (公司名称)
   * is cut mid-glyph right at the frame border. */
  const CLIP_PAD = 2;
  return frames.map((frame, i) => ({
    name: '图纸 ' + (frame.pageNo || i + 1),
    entities: model
      .filter((e) => {
        const b = entityBox(e);
        return !!b && overlaps(b, frame);
      })
      .map((e) => ({
        ...e,
        clip: {
          x1: frame.x1 - CLIP_PAD, y1: frame.y1 - CLIP_PAD,
          x2: frame.x2 + CLIP_PAD, y2: frame.y2 + CLIP_PAD
        }
      }))
  }));
}
