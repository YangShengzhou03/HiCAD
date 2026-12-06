/* ODB++ (.tgz) -> HiCAD model: basic PCB layer vectorization. */
import { gunzipSync } from 'node:zlib';
import type { ConvertedDoc, ConvertedEntity, ConvertStats, Layer } from './dwg.js';

interface TarEntry { name: string; data: Buffer }
interface Sym { shape: string; size: number }
type Pt = { x: number; y: number };

function parseOct(s: string): number {
  const t = s.replace(/\0.*$/, '').trim();
  return t ? parseInt(t, 8) || 0 : 0;
}

function readTar(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  let longName = '';
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    const rawName = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    if (!rawName) break;
    const size = parseOct(h.subarray(124, 136).toString('utf8'));
    const type = String.fromCharCode(h[156] || 48);
    const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const name = longName || (prefix ? `${prefix}/${rawName}` : rawName);
    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    if (type === 'L') {
      longName = buf.subarray(dataStart, dataEnd).toString('utf8').replace(/\0.*$/, '');
    } else {
      if (type === '0' || type === '\0' || type === '0') out.set(name.replace(/^\.\//, ''), buf.subarray(dataStart, dataEnd));
      longName = '';
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return out;
}

function parseSymbols(text: string): Map<number, Sym> {
  const m = new Map<number, Sym>();
  for (const line of text.split(/\r?\n/)) {
    const hit = line.match(/^\$(\d+)\s+([a-zA-Z]+)([\d.]+)/);
    if (!hit) continue;
    m.set(Number(hit[1]), { shape: hit[2].toLowerCase(), size: Number(hit[3]) });
  }
  return m;
}

function addPad(out: ConvertedEntity[], id: () => string, layer: string, color: string, p: Pt, sym: Sym | undefined, page: string): void {
  const size = sym && Number.isFinite(sym.size) ? sym.size : 8;
  const mm = Math.max(0.03, size * 0.0254);
  const shape = sym?.shape || 'r';
  if (shape === 's' || shape === 'rect') {
    const h = mm / 2;
    out.push({ id: id(), layer, color, type: 'polyline', pts: [
      { x: p.x - h, y: p.y - h }, { x: p.x + h, y: p.y - h }, { x: p.x + h, y: p.y + h }, { x: p.x - h, y: p.y + h }
    ], closed: true } as any);
  } else if (shape === 'o') {
    const r = mm / 2;
    const pts = Array.from({ length: 8 }, (_, i) => ({ x: p.x + r * Math.cos(Math.PI / 8 + i * Math.PI / 4), y: p.y + r * Math.sin(Math.PI / 8 + i * Math.PI / 4) }));
    out.push({ id: id(), layer, color, type: 'polyline', pts, closed: true } as any);
  } else {
    out.push({ id: id(), layer, color, type: 'circle', c: p, r: mm / 2 } as any);
  }
  void page;
}

/* Points along an arc from `start` to `end` about `centre`.
 *
 * The sweep must actually reach `end`: normalising the flag the obvious way broke that - a
 * clockwise flag produced a sweep whose last point landed somewhere else, so the rounded
 * corners of a slot drew as crossed arcs. The sweep is therefore taken as the signed
 * difference between the two end angles, wrapped into (-pi, pi], which always ends exactly on
 * the given end point and always bulges the short way round (every corner round is <= half a
 * turn). Only at exactly half a turn is the flag needed to pick a side. */
function arcRun(start: Pt, center: Pt, end: Pt, clockwiseFlag: boolean): Pt[] {
  const r0 = Math.hypot(start.x - center.x, start.y - center.y);
  const r1 = Math.hypot(end.x - center.x, end.y - center.y);
  const r = (r0 + r1) / 2;
  if (!(r > 1e-9) || r > 1e5) return [start, end];
  const a0 = Math.atan2(start.y - center.y, start.x - center.x);
  const a1 = Math.atan2(end.y - center.y, end.x - center.x);
  const twoPi = Math.PI * 2;
  let sweep = a1 - a0;
  sweep = ((sweep + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;   /* -> (-pi, pi] */
  if (Math.abs(Math.abs(sweep) - Math.PI) < 1e-9) sweep = clockwiseFlag ? -Math.abs(sweep) : Math.abs(sweep);
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    pts.push({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) });
  }
  /* pin the ends exactly, so a rounded join cannot drift from its neighbour */
  pts[0] = { x: start.x, y: start.y };
  pts[pts.length - 1] = { x: end.x, y: end.y };
  return pts;
}

function parseFeatureLayer(text: string, layer: string, color: string, out: ConvertedEntity[], id: () => string): { records: number; units: number } {
  const lines = text.split(/\r?\n/);
  const syms = parseSymbols(text);
  let units = 25.4;
  let records = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('$') || line.startsWith('@') || line.startsWith('&')) continue;
    if (line.startsWith('U ')) {
      if (/\bMM\b/i.test(line)) units = 1;
      continue;
    }
    const t = line.split(/\s+/);
    if (t[0] === 'L' && t.length >= 5) {
      const a = { x: Number(t[1]) * units, y: Number(t[2]) * units };
      const b = { x: Number(t[3]) * units, y: Number(t[4]) * units };
      if (!Number.isFinite(a.x) || !Number.isFinite(b.x)) continue;
      out.push({ id: id(), layer, color, type: 'line', p1: a, p2: b } as any);
      records++;
    } else if (t[0] === 'P' && t.length >= 4) {
      const p = { x: Number(t[1]) * units, y: Number(t[2]) * units };
      const sym = syms.get(Number(t[3]));
      if (!Number.isFinite(p.x)) continue;
      addPad(out, id, layer, color, p, sym, layer);
      records++;
    } else if (t[0] === 'A' && t.length >= 5) {
      /* A <start x> <start y> <end x> <end y> [<centre x> <centre y> ...] - an ARC. Drawing it
       * as a chord turned every rounded feature into a polygon; the small slot beside the
       * board's top-left corner came out seven-sided instead of an obround.
       * Without a centre there is nothing to curve around, so it stays a straight segment. */
      const a = { x: Number(t[1]) * units, y: Number(t[2]) * units };
      const b = { x: Number(t[3]) * units, y: Number(t[4]) * units };
      const c = { x: Number(t[5]) * units, y: Number(t[6]) * units };
      if (!Number.isFinite(a.x) || !Number.isFinite(b.x)) continue;
      if (a.x === b.x && a.y === b.y) continue;
      const pts = Number.isFinite(c.x) && Number.isFinite(c.y)
        ? arcRun(a, c, b, /(^|\s)y(\s|$)/i.test(line))
        : [a, b];
      out.push({ id: id(), layer, color, type: 'polyline', pts, closed: false } as any);
      records++;
    }
  }
  return { records, units };
}

function layerStyle(name: string): { color: string; include: boolean; mirror: boolean } {
  const n = name.toLowerCase();
  /* Palette sampled from Creo View's own rendering of this job, so the two viewers agree
   * layer for layer: red board edge, blue-violet hole rings, magenta reference designator,
   * violet silkscreen, and the dark-yellow pads. */
  if (n === 'outline' || n === 'profile') return { color: '#ed0000', include: true, mirror: false };
  /* The rout layer is the board's milling cut: internal slots and the edge cut-out. A PCB
   * viewer draws it in the same red as the board edge, and it is what makes a routed slot
   * read as part of the board rather than as silkscreen. */
  if (n === 'rout') return { color: '#ed0000', include: true, mirror: false };
  if (n === 'panel') return { color: '#8a94a6', include: false, mirror: false };
  if (n === 'drill') return { color: '#b39408', include: true, mirror: false };
  /* comp_+_* holds the reference designators (Refdes) - the layer Creo tints magenta. */
  if (/^comp_\+_top$/.test(n)) return { color: '#fa01f8', include: true, mirror: false };
  if (/^comp_/.test(n)) return { color: '#fa01f8', include: false, mirror: true };
  /* 丝网印刷: silkscreen outlines and text */
  if (/^sst$/.test(n)) return { color: '#8052c6', include: true, mirror: false };
  if (/^ssb$/.test(n)) return { color: '#8052c6', include: false, mirror: true };
  /* Solder-mask openings are the yellow the reference uses for the pad dots; the copper
   * layer beneath them draws the larger blue rings around the mounting holes. */
  if (/^(smt)$/.test(n)) return { color: '#b39408', include: true, mirror: false };
  if (/^(smb)$/.test(n)) return { color: '#b39408', include: false, mirror: true };
  if (/^top$/.test(n)) return { color: '#6d6ce8', include: true, mirror: false };
  if (/^bottom$/.test(n)) return { color: '#6d6ce8', include: false, mirror: true };
  /* Assembly markers: the reference shows the "S1" arrow and its corner square, which live on
   * asmtop. Everything on it that belongs to this board is within a few millimetres of the
   * edge, so it is kept and the panel's other boards are filtered out later. */
  if (/^asmtop$/.test(n)) return { color: '#8a94a6', include: true, mirror: false };
  if (/^asmbotm$/.test(n)) return { color: '#8a94a6', include: false, mirror: true };
  /* inner signal layers and assembly/drill-source helpers stay available but off, so the
   * default view is the same single-side picture the reference shows */
  if (/^(spt|spb|asmtop|asmbotm|drill_sour|s2|s3|rout)$/.test(n)) return { color: '#8a94a6', include: false, mirror: /^(spb|asmbotm)$/.test(n) };
  return { color: '#8a94a6', include: false, mirror: false };
}

/* The step's `profile` is the board outline - the red contour every PCB viewer draws around
 * the panel. It is stored as a contour: OB starts it, OS draws a straight segment, OC draws a
 * *conic* segment (centre + end point + clockwise flag) and OE ends it. The corner rounds of
 * a board edge are OC segments, so treating them as straight lines turned every rounded
 * corner into a sharp one. */
function parseProfile(text: string): Pt[][] {
  const contours: Pt[][] = [];
  let units = 25.4;
  let cur: Pt[] = [];
  /* push an arc from `start` to `end` around `center`. ODB++ writes the sweep flag as Y/N,
   * which is the direction seen on the printed sheet; with y pointing up that is the
   * opposite sense, so the flag is inverted here. */
  const arc = (start: Pt, center: Pt, end: Pt, clockwise: boolean): void => {
    const run = arcRun(start, center, end, clockwise);
    /* arcRun already begins at `start`, which is the contour's current point */
    for (let i = 1; i < run.length; i++) cur.push(run[i]);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('@') || line.startsWith('&')) continue;
    const t = line.split(/\s+/);
    if (t[0] === 'U') {
      units = /\bMM\b/i.test(line) ? 1 : 25.4;
      continue;
    }
    if (t[0] === 'OB') {
      cur = [{ x: Number(t[1]) * units, y: Number(t[2]) * units }];
      continue;
    }
    if (t[0] === 'OS') {
      const px = Number(t[1]) * units, py = Number(t[2]) * units;
      if (Number.isFinite(px) && Number.isFinite(py)) cur.push({ x: px, y: py });
      continue;
    }
    if (t[0] === 'OC') {
      /* OC <end x> <end y> <centre x> <centre y> <Y|N> - the end point comes first and the
       * centre second. Reading them the other way round made the radius disagree at the two
       * ends of every segment, which threw the corner rounds into zigzags. */
      const ex = Number(t[1]) * units, ey = Number(t[2]) * units;
      const cx = Number(t[3]) * units, cy = Number(t[4]) * units;
      if (!Number.isFinite(cx) || !Number.isFinite(ex) || !cur.length) continue;
      arc(cur[cur.length - 1], { x: cx, y: cy }, { x: ex, y: ey }, /^y$/i.test(t[5] || ''));
      continue;
    }
    if (t[0] === 'OE') {
      if (cur.length >= 3) contours.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 3) contours.push(cur);
  return contours;
}

/* Flip a bottom-side feature back into the top view. `sum` is the board's left+right edge,
 * so x -> sum - x mirrors about its centre line. */
function mirrorEntity(e: ConvertedEntity, sum: number): void {
  const item = e as any;
  const flip = (p: Pt | undefined): void => { if (p && Number.isFinite(p.x)) p.x = sum - p.x; };
  if (item.type === 'line') { flip(item.p1); flip(item.p2); }
  else if (item.type === 'polyline') { for (const p of item.pts || []) flip(p); }
  else if (item.type === 'circle') { flip(item.c); }
  else if (item.type === 'text') { flip(item.p); if (item.rot) item.rot = -item.rot; }
  else if (item.type === 'rect') { flip(item.p1); flip(item.p2); }
}

/* Component bodies as the extract defines them. `steps/<step>/eda/data` holds one
 * `PKG <name> <rotation> <minx> <miny> <maxx> <maxy>` block per package (inches, relative to
 * the component origin), and each CMP record names its package by index. That rectangle is
 * the real place-bound - deriving the body from the pads instead produced a box roughly three
 * times too big on a BGA and the wrong shape on the corner locators. */
interface PkgBox { minX: number; minY: number; maxX: number; maxY: number }

function parsePackages(edaText: string): PkgBox[] {
  const out: PkgBox[] = [];
  const lines = edaText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^#\s*PKG\s+(\d+)\s*$/.exec(lines[i].trim());
    if (!m) continue;
    const idx = Number(m[1]);
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j].trim().split(/\s+/);
      if (t[0] !== 'PKG') continue;
      const nums = t.slice(2).map(Number).filter((v) => Number.isFinite(v));
      if (nums.length >= 5) {
        out[idx] = { minX: nums[1] * 25.4, minY: nums[2] * 25.4, maxX: nums[3] * 25.4, maxY: nums[4] * 25.4 };
      }
      break;
    }
  }
  return out;
}

export function convertOdbTgz(bytes: Uint8Array, fileName: string): { doc: ConvertedDoc; stats: ConvertStats } {
  const startedAt = Date.now();
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = readTar(gunzipSync(raw));
  const pageMap = new Map<string, TarEntry[]>();
  for (const [path, data] of entries) {
    const m = path.match(/^(?:.*\/)?steps\/([^/]+)\/layers\/([^/]+)\/(features|components)$/i);
    if (!m) continue;
    const key = `${m[1]}`;
    if (!pageMap.has(key)) pageMap.set(key, []);
    pageMap.get(key)!.push({ name: `${m[2]}/${m[3]}`, data });
  }
  if (!pageMap.size) throw new Error('TGZ 中没有 ODB++ 图层数据');

  let idn = 0;
  const id = (): string => `o${++idn}`;
  const layers: Layer[] = [];
  const seenLayers = new Set<string>();
  const pages: { name: string; entities: ConvertedEntity[] }[] = [];
  let records = 0;
  let skipped = 0;
  /* component body boxes and designators, resolved after every layer has been read (they
   * need the pads) */
  const pendingBounds: { layer: string; cx: number; cy: number; pkg: number; rot: number }[] = [];
  const pendingRefs: { layer: string; color: string; x: number; y: number; ref: string }[] = [];
  /* package place-bounds, per step */
  let packages: PkgBox[] = [];

  for (const [step, files] of pageMap) {
    const entities: ConvertedEntity[] = [];
    /* package definitions for this step, used for the component bodies */
    packages = parsePackages(entries.get(`odbjob/steps/${step}/eda/data`)?.toString('utf8') || '');
    /* The board outline first, so its colour and its bounds are known before the layers are
     * placed; bottom-side layers are mirrored about its vertical centre line. */
    const profileData = entries.get(`odbjob/steps/${step}/profile`);
    const contours = profileData ? parseProfile(profileData.toString('utf8')) : [];
    let mx1 = Infinity, mx2 = -Infinity;
    for (const c of contours) for (const p of c) { mx1 = Math.min(mx1, p.x); mx2 = Math.max(mx2, p.x); }
    const mirrorX = Number.isFinite(mx1) ? mx1 + mx2 : 0;
    if (contours.length) {
      if (!seenLayers.has('outline')) {
        seenLayers.add('outline');
        layers.push({ name: 'outline', color: '#ff3b3b', visible: true, locked: false });
      }
      records += contours.length;
    }
    /* Draw order decides what covers what. The solder mask sits on the copper in the real
     * stack-up, but a viewer shows the copper ring (blue) with the mask opening behind it and
     * the drill hole on top - so the layers are emitted in that order rather than in the
     * archive's arbitrary one, which had the yellow mask ring hiding every blue pad. */
    const drawRank = (name: string): number => {
      const n = name.toLowerCase();
      if (/^smt$|^smb$/.test(n)) return 0;
      if (/^spb$|^spt$/.test(n)) return 1;
      if (/^top$|^bottom$/.test(n)) return 2;
      if (/^sst$|^ssb$/.test(n)) return 3;
      if (/^drill/.test(n)) return 4;
      if (/^comp_/.test(n)) return 5;
      /* the routed slot and the board edge sit above everything else */
      if (/^rout$/.test(n)) return 7;
      return 6;
    };
    const ordered = [...files].sort((a, b) => drawRank(a.name.split('/')[0]) - drawRank(b.name.split('/')[0]));
    for (const file of ordered) {
      const [layerName, kind] = file.name.split('/');
      const style = layerStyle(layerName);
      if (!seenLayers.has(layerName)) {
        seenLayers.add(layerName);
        layers.push({ name: layerName, color: style.color, visible: style.include, locked: false });
      }
      if (!style.include) { skipped++; continue; }
      if (kind === 'features') {
        const before = entities.length;
        const r = parseFeatureLayer(file.data.toString('utf8'), layerName, style.color, entities, id);
        if (style.mirror && Number.isFinite(mirrorX)) {
          for (let i = before; i < entities.length; i++) mirrorEntity(entities[i], mirrorX);
        }
        records += r.records;
      } else if (kind === 'components') {
        const text = file.data.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim().split(/\s+/);
          if (t[0] !== 'CMP' || t.length < 8) continue;
          const x = Number(t[2]) * 25.4, y = Number(t[3]) * 25.4;
          const ref = t[6];
          /* "no_refdes+N" is the extract's placeholder for a component it could not name;
           * a viewer does not label those, and they sit at the panel corners, which only
           * stretches the view away from the board. */
          if (!Number.isFinite(x) || !ref || ref.length > 12 || /^no_refdes/i.test(ref)) continue;
          /* Sized later, once the pads are known: at this point the copper layers have not
           * been read yet, so the footprint a designator should fill is not measurable. */
          pendingRefs.push({ layer: layerName, color: style.color, x, y, ref });
        }
        /* 封装边界: the reference viewer draws the component body as a box. The extract gives
         * only the placement point and a body height, so the body box is taken as the
         * footprint of the pads around that point. Deferred until every layer has been read,
         * otherwise the pads it needs are not in `entities` yet. */
        if (layerName === 'comp_+_top' || layerName === 'comp_+_bot') {
          if (!seenLayers.has(layerName)) {
            seenLayers.add(layerName);
            layers.push({ name: layerName, color: '#a0522d', visible: true, locked: false });
          }
          for (const line of text.split(/\r?\n/)) {
            const t = line.trim().split(/\s+/);
            if (t[0] !== 'CMP' || t.length < 8) continue;
            const cx = Number(t[2]) * 25.4, cy = Number(t[3]) * 25.4;
            if (!Number.isFinite(cx)) continue;
            /* the body outline is wanted even for the unnamed locator packages, because the
             * reference viewer draws their place-bound too */
            pendingBounds.push({ layer: layerName, cx, cy, pkg: Number(t[1]), rot: Number(t[4]) || 0 });
          }
        }
      }
    }
    /* 封装边界 and the reference designators. */
    if (pendingBounds.length || pendingRefs.length) {
      const pads = entities.filter((e) => e.type === 'circle' && (e.layer === 'top' || e.layer === 'smt')) as Array<{ c: Pt; r: number }>;
      /* Body box from the package's own place-bound, rotated by the component angle. Falls back
       * to the pad cluster only when the extract carries no rectangle for that package. */
      const bodyBox = (b: { cx: number; cy: number; pkg: number; rot: number }): { x1: number; y1: number; x2: number; y2: number } | null => {
        const p = packages[b.pkg];
        if (p) {
          const corners: Pt[] = [
            { x: p.minX, y: p.minY }, { x: p.maxX, y: p.minY },
            { x: p.maxX, y: p.maxY }, { x: p.minX, y: p.maxY }
          ].map((q) => {
            const c = Math.cos(b.rot), s = Math.sin(b.rot);
            return { x: b.cx + q.x * c - q.y * s, y: b.cy + q.x * s + q.y * c };
          });
          const xs = corners.map((q) => q.x), ys = corners.map((q) => q.y);
          const box = { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
          if (box.x2 - box.x1 > 0.05 && box.y2 - box.y1 > 0.05) return box;
        }
        const dists = pads.map((e) => Math.hypot(e.c.x - b.cx, e.c.y - b.cy)).sort((p, q) => p - q);
        if (!dists.length) return null;
        const reach = Math.max(4, Math.min(12, dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.9))] + 1.5));
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const e of pads) {
          if (Math.hypot(e.c.x - b.cx, e.c.y - b.cy) > reach) continue;
          x1 = Math.min(x1, e.c.x - e.r); x2 = Math.max(x2, e.c.x + e.r);
          y1 = Math.min(y1, e.c.y - e.r); y2 = Math.max(y2, e.c.y + e.r);
        }
        return Number.isFinite(x1) ? { x1, y1, x2, y2 } : null;
      };
      for (const b of pendingBounds) {
        const f = bodyBox(b);
        if (!f) continue;
        /* The package rectangle is the body outline itself, so it needs no margin - adding
         * one made the corner locator 2.33 mm where the reference draws exactly 2.03 mm. */
        const m = packages[b.pkg] ? 0 : 0.15;
        entities.push({ id: id(), layer: b.layer, color: '#a0522d', type: 'polyline', closed: true,
          pts: [{ x: f.x1 - m, y: f.y1 - m }, { x: f.x2 + m, y: f.y1 - m }, { x: f.x2 + m, y: f.y2 + m }, { x: f.x1 - m, y: f.y2 + m }] } as any);
        records++;
      }
      for (const r of pendingRefs) {
        /* Measured off Creo View's own rendering: the designator's ink spans 13.1% of the
         * board's width. An em of 0.135 rendered 21.2% (the ink of "U2" is wider than one
         * em), so the em follows that ratio: 0.135 * 13.1 / 21.2 = 0.084. */
        const bw = Math.max(...contours.flatMap((c) => c.map((p) => p.x)))
          - Math.min(...contours.flatMap((c) => c.map((p) => p.x)));
        const base = Number.isFinite(bw) && bw > 1 ? bw * 0.084 : 4;
        const h = Math.max(1.2, Math.min(16, base));
        entities.push({
          id: id(), layer: r.layer, color: r.color, type: 'text',
          p: { x: r.x, y: r.y }, text: r.ref, h, rot: 0, xScale: 1,
          /* centred on the placement point, the way the designator sits on the body */
          align: { h: 1, v: 2 },
          fontFamily: 'Arial,"Helvetica Neue",sans-serif', fontFile: ''
        } as any);
        records++;
      }
    }
    /* The board edge goes in last so a pad or mask outline on the same contour cannot paint
     * over it; a viewer always shows the edge on top. */
    for (const c of contours) {
      entities.push({ id: id(), layer: 'outline', color: '#ff3b3b', type: 'polyline', pts: c, closed: true } as any);
    }
    /* The step describes the whole *panel*: the board is repeated across it, so every
     * copper/silk record of the other copies lands outside the profile. Testing against the
     * outline's bounding box was not enough - the board has rounded corners and notches, so
     * tooling marks sitting in the box corners survived and showed up as stray squares the
     * reference does not have. A real point-in-contour test drops them. */
    if (contours.length) {
      const insideContour = (p: Pt): boolean => {
        for (const c of contours) {
          let hit = false;
          for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
            const a = c[i], b = c[j];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
          }
          if (hit) return true;
        }
        return false;
      };
      /* The S1 arrow sits 3.8 mm outside the edge and its corner marker 3.1 mm; the panel's
       * next set of tooling marks begins 6.5 mm out. A 5 mm margin keeps this board's marks
       * and still drops the neighbours'. */
      const MARGIN = 5;
      const withinContour = (margin: number, p: Pt): boolean => {
        for (const c of contours) {
          for (let i = 0; i < c.length; i++) {
            const a = c[i], b = c[(i + 1) % c.length];
            const dx = b.x - a.x, dy = b.y - a.y;
            const l2 = dx * dx + dy * dy;
            let t = l2 > 1e-12 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            if (Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)) <= margin) return true;
          }
        }
        return false;
      };
      const nearContour = (p: Pt): boolean => withinContour(MARGIN, p);
      /* how far from the board the panel's neighbouring arrow positions sit */
      /* how far from the board the panel's neighbouring arrow positions sit. Only a
       * single-board step has siblings laid out around it; a panel step with many contours
       * has its arrows right beside each board, and widening the reach there would pull in
       * every component's courtyard line work. */
      const boardW = Math.max(...contours.flatMap((c) => c.map((p) => p.x))) - Math.min(...contours.flatMap((c) => c.map((p) => p.x)));
      const boardH = Math.max(...contours.flatMap((c) => c.map((p) => p.y))) - Math.min(...contours.flatMap((c) => c.map((p) => p.y)));
      /* The reference draws the whole 2x3 arrow grid of the panel - six arrows, the far row
       * included - so the reach must span it: the furthest position sits 103 mm from the
       * board on a 58 mm board, just under two board-lengths. */
      const arrowReach = contours.length === 1 ? Math.max(boardW, boardH) * 2.2 : MARGIN;
      const onBoard = (e: ConvertedEntity): boolean => {
        const it = e as any;
        if (it.layer === 'outline') return true;
        const pts: Pt[] = it.type === 'circle' ? [it.c]
          : it.type === 'text' ? [it.p]
          : it.type === 'line' ? [it.p1, it.p2]
          : it.type === 'polyline' ? (it.pts || [])
          : [];
        if (!pts.length) return true;
        const inside = pts.some(insideContour);
        const near = pts.some(nearContour);
        /* The assembly layer is the panel's orientation markers: one arrow per board position,
         * drawn as line work, plus a paste pad and a ring per pin that no viewer shows. Only
         * the line work is kept. The step carries a 2x3 grid of positions; the reference shows
         * the 2x2 of arrows around this board, so an arrow is kept when it sits within 1.5
         * board-lengths of the edge and the far row beyond that is dropped. */
        if (it.layer === 'asmtop') {
          if (it.type !== 'line' && it.type !== 'polyline') return false;
          /* an arrow never crosses the board: everything the layer draws inside it is
           * component courtyard line work, which no viewer shows */
          if (pts.some(insideContour)) return false;
          return pts.some((p) => withinContour(arrowReach, p));
        }
        /* The silhouette layer carries the same orientation arrow at every panel position,
         * drawn just outside each board. Silk work on this board is kept as usual; the copies
         * around the neighbouring positions are kept when they fall inside the arrow reach,
         * which is how all six arrows of the reference grid appear. */
        if ((it.layer === 'sst' || it.layer === 'ssb') && (it.type === 'line' || it.type === 'polyline')) {
          if (inside || near) return true;
          if (pts.some(insideContour)) return false;
          return pts.some((p) => withinContour(arrowReach, p));
        }
        /* A solder-mask opening belongs to the board when its centre is on it. The four panel
         * tooling openings have their centre just outside the edge and are what the reference
         * shows as stray yellow squares; the mask openings for real pads stay. */
        if ((it.layer === 'smt' || it.layer === 'smb') && it.type === 'polyline') {
          const n = pts.length || 1;
          const cx = pts.reduce((s, p) => s + p.x, 0) / n;
          const cy = pts.reduce((s, p) => s + p.y, 0) / n;
          return insideContour({ x: cx, y: cy });
        }
        return inside || near;
      };
      for (let i = entities.length - 1; i >= 0; i--) {
        if (onBoard(entities[i])) continue;
        entities.splice(i, 1);
        skipped++;
      }
    }
    /* Every layer carries its own copy of the board edge - the same contour the profile
     * draws, once as chorded straight segments and once as arcs for the corner rounds. Drawn
     * over the profile it reads as a stray zigzag along the edge and, where the copy is an
     * arc, as a coloured square sitting on each board corner. Any straight or arc feature
     * whose whole run lies on the outline is that duplicate and is dropped. */
    if (contours.length) {
      /* 2 mm: the chording segments sit on the straight runs of the edge, and the rounded
       * profile only bulges away from them near the corners */
      const EPS = 2;
      const nearOutline = (p: Pt): boolean => {
        for (const c of contours) {
          for (let i = 0; i < c.length; i++) {
            const a = c[i], b = c[(i + 1) % c.length];
            const dx = b.x - a.x, dy = b.y - a.y;
            const l2 = dx * dx + dy * dy;
            let t = l2 > 1e-12 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            if (Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)) <= EPS) return true;
          }
        }
        return false;
      };
      for (let i = entities.length - 1; i >= 0; i--) {
        const it = entities[i] as any;
        /* rout is included: its copy of the board edge goes too, while the slot it carries
         * stays - that lies inside the board and never matches the outline */
        if (it.layer === 'outline') continue;
        let on = false;
        if (it.type === 'line') on = nearOutline(it.p1) && nearOutline(it.p2);
        else if (it.type === 'polyline') {
          const pts: Pt[] = it.pts || [];
          on = pts.length > 1 && pts.every(nearOutline);
        }
        if (on) {
          entities.splice(i, 1);
          skipped++;
        }
      }
    }
    /* A fiducial is flashed as a coincident square on copper and again on the solder mask, so
     * it draws as a box inside a box. The reference omits these alignment marks, and at 1 mm
     * with a visible pen weight the pair reads as an octagon. Both copies are dropped when a
     * copper square and a mask square sit on top of each other. */
    {
      const squares: { i: number; layer: string; cx: number; cy: number; size: number }[] = [];
      entities.forEach((e, i) => {
        const it = e as any;
        if (it.type !== 'polyline' || (it.pts || []).length !== 4) return;
        if (it.layer !== 'top' && it.layer !== 'smt') return;
        const xs = it.pts.map((p: Pt) => p.x), ys = it.pts.map((p: Pt) => p.y);
        const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
        if (w > 1.6 || h > 1.6 || w < 0.4 || h < 0.4) return;
        squares.push({ i, layer: it.layer, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, size: w });
      });
      const drop = new Set<number>();
      const pads = entities.filter((e) => (e as any).type === 'circle') as Array<{ c: Pt }>;
      const nearAnyPad = (cx: number, cy: number, skip: number[]): boolean => {
        if (pads.some((p) => Math.hypot(p.c.x - cx, p.c.y - cy) < 3)) return true;
        return squares.some((s) => !skip.includes(s.i) && Math.hypot(s.cx - cx, s.cy - cy) < 3);
      };
      for (const a of squares) {
        for (const b of squares) {
          if (a.layer !== 'top' || b.layer !== 'smt') continue;
          if (Math.hypot(a.cx - b.cx, a.cy - b.cy) > 0.6) continue;
          /* a fiducial stands alone; a square pad belongs to an array of neighbours, and those
           * must stay - only an isolated coincident pair is the alignment mark */
          if (nearAnyPad(a.cx, a.cy, [a.i, b.i])) continue;
          drop.add(a.i); drop.add(b.i);
        }
      }
      if (drop.size) {
        for (const i of [...drop].sort((x, y) => y - x)) { entities.splice(i, 1); skipped++; }
      }
    }
    if (entities.length) pages.push({ name: step, entities });
  }

  if (!pages.length) throw new Error('ODB++ 中没有可显示图层');
  const doc: ConvertedDoc = {
    format: 'HiCAD',
    version: 1,
    name: fileName,
    currentLayer: pages[0].entities[0]?.layer || '0',
    layers: layers.length ? layers : [{ name: '0', color: '#e8edf5', visible: true, locked: false }],
    entities: pages[0].entities,
    pages: pages.length > 1 ? pages.map((p) => ({ name: p.name, entities: p.entities })) : [],
    /* a PCB viewer draws its layers with a visible pen weight; hairlines made the board read
     * far dimmer than the reference */
    lineScale: 2.2
  } as ConvertedDoc;

  return {
    doc,
    stats: {
      source: 'odb++',
      sourceEntities: records,
      outputEntities: pages.reduce((n, p) => n + p.entities.length, 0),
      layers: layers.length,
      blocks: 0,
      skipped,
      tables: 0,
      byType: { odb: records },
      ms: Date.now() - startedAt
    } as ConvertStats
  };
}
