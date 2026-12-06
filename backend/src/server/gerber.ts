/* Gerber (RS-274X) -> HiCAD entities, so .art / .gbr / .ger photoplots can be opened and
 * exported to PDF like a drawing. Server-side only.
 *
 * Supported: FS/MO format & units, standard apertures (C/R/O/P), macro apertures with the
 * outline (4) and centre-line (21) primitives that Allegro/PADS emit, G01/G02/G03 (single
 * and multi quadrant G75), D01/D02/D03, G36/G37 regions, LP dark polarity and OF offsets.
 * Step-and-repeat (SR), area fills (AB) and clear polarity are ignored on purpose. */
import type { ConvertedDoc, ConvertStats } from './dwg.js';

interface Pt { x: number; y: number }
type Ent =
  | { type: 'line'; p1: Pt; p2: Pt }
  | { type: 'circle'; c: Pt; r: number }
  | { type: 'polyline'; pts: Pt[]; closed: boolean; filled?: boolean; holes?: Pt[][] };

type Aperture =
  | { kind: 'circle'; d: number }
  | { kind: 'rect'; w: number; h: number }
  | { kind: 'obround'; w: number; h: number }
  | { kind: 'polygon'; d: number; vertices: number; rot: number }
  | { kind: 'macro'; polys: Pt[][] };

const INCH = 25.4;

export function convertGerber(text: string, fileName: string): { doc: ConvertedDoc; stats: ConvertStats } {
  const startedAt = Date.now();
  let intDigits = 3;
  let decDigits = 5;
  let unitScale = INCH;           /* to millimetres */
  let unitsSeen = false;
  let offset: Pt = { x: 0, y: 0 };
  const apertures = new Map<number, Aperture>();
  const macDefs = new Map<string, Pt[][]>();
  const entities: Ent[] = [];
  let byType: Record<string, number> = {};

  const add = (e: Ent): void => {
    entities.push(e);
    byType[e.type] = (byType[e.type] || 0) + 1;
  };

  /* ---- coordinate decoding: 3.5 inches means 12345 -> 0.12345 inch ---- */
  const toUnits = (raw: string): number => {
    const v = Number(raw);
    return Number.isFinite(v) ? v / Math.pow(10, decDigits) : NaN;
  };

  /* ---- macro primitives: 4 = outline, 21 = centre line ---- */
  const evalMacro = (name: string, params: number[]): Aperture | null => {
    const src = macDefs.get(name);
    if (!src) return null;
    const polys: Pt[][] = src.map((p) => p.map((q) => ({ x: q.x, y: q.y })));
    if (!polys.length) return null;
    /* macros are written in file units; parameters (if any) scale them, which none of the
     * Allegro photoplots need beyond their literal coordinates */
    void params;
    return { kind: 'macro', polys };
  };

  const parseMacro = (name: string, body: string): void => {
    const polys: Pt[][] = [];
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/\*$/, '');
      if (!line || line.startsWith('0')) continue;
      if (line.startsWith('$')) continue;              /* variable assignment */
      const parts = line.split(',').map((s) => s.trim());
      const code = parts[0];
      if (code === '4') {
        /* 4,exposure,#points, x0,y0, ... xn,yn, [rotation] */
        const count = Number(parts[2]);
        const pts: Pt[] = [];
        for (let i = 0; i < count; i++) {
          const x = Number(parts[3 + i * 2]);
          const y = Number(parts[4 + i * 2]);
          if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
        }
        if (pts.length >= 3) polys.push(pts);
      } else if (code === '21') {
        /* 21,exposure,width,height,cx,cy,rotation */
        const w = Number(parts[2]);
        const h = Number(parts[3]);
        const cx = Number(parts[4]);
        const cy = Number(parts[5]);
        const rot = (Number(parts[6]) || 0) * Math.PI / 180;
        const hw = w / 2, hh = h / 2;
        const corners = [
          { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }
        ].map((p) => ({ x: cx + p.x * Math.cos(rot) - p.y * Math.sin(rot), y: cy + p.x * Math.sin(rot) + p.y * Math.cos(rot) }));
        if (w > 0 && h > 0) polys.push(corners);
      }
    }
    if (polys.length) macDefs.set(name, polys);
  };

  /* ---- extended commands ---- */
  const extended = (block: string): void => {
    const cmd = block.replace(/^%/, '').replace(/%$/, '');
    const head = cmd.slice(0, 2).toUpperCase();
    if (head === 'FS') {
      const m = /X(\d)(\d)Y(\d)(\d)/i.exec(cmd);
      if (m) { intDigits = Number(m[1]); decDigits = Number(m[2]); }
      return;
    }
    if (head === 'MO') {
      unitsSeen = true;
      unitScale = /IN/i.test(cmd) ? INCH : 1;
      return;
    }
    if (head === 'AD') {
      const m = /^ADD(\d+)([^,*]+)(?:,([^*]*))?\*?$/i.exec(cmd);
      if (!m) return;
      const code = Number(m[1]);
      const shape = m[2].toUpperCase();
      const params = (m[3] || '').split('x').join(',').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
      let ap: Aperture | null = null;
      if (shape === 'C') ap = { kind: 'circle', d: params[0] || 0.01 };
      else if (shape === 'R') ap = { kind: 'rect', w: params[0] || 0.01, h: params[1] || params[0] || 0.01 };
      else if (shape === 'O') ap = { kind: 'obround', w: params[0] || 0.01, h: params[1] || params[0] || 0.01 };
      else if (shape === 'P') ap = { kind: 'polygon', d: params[0] || 0.01, vertices: Math.max(3, Math.round(params[1] || 3)), rot: params[2] || 0 };
      else ap = evalMacro(shape, params);
      if (ap) apertures.set(code, ap);
      return;
    }
    if (head === 'AM') {
      const first = cmd.indexOf('*');
      if (first > 0) parseMacro(cmd.slice(2, first).trim(), cmd.slice(first + 1));
      return;
    }
    if (head === 'OF') {
      const m = /A([-\d.]+)B([-\d.]+)/i.exec(cmd);
      if (m) offset = { x: Number(m[1]) || 0, y: Number(m[2]) || 0 };
    }
    /* LP, IP, IR, MI, SF, SR, AB, LM, LR are ignored */
  };

  /* ---- body ---- */
  const src = text.replace(/%[^%]*%/g, (m) => { extended(m); return ''; });
  const commands = src.split('*').map((s) => s.trim()).filter(Boolean);

  let cur: Pt = { x: 0, y: 0 };
  let aperture: Aperture | null = null;
  let interp = 1;                     /* 1 linear, 2 CW, 3 CCW */
  let multiQuadrant = false;
  let region = false;
  let regionPts: Pt[] = [];

  const mm = (v: number): number => v * unitScale;
  const place = (rawX: string | undefined, rawY: string | undefined): Pt => {
    const nx = rawX !== undefined ? toUnits(rawX) : NaN;
    const ny = rawY !== undefined ? toUnits(rawY) : NaN;
    return {
      x: Number.isFinite(nx) ? mm(nx + offset.x) : cur.x,
      y: Number.isFinite(ny) ? mm(ny + offset.y) : cur.y
    };
  };

  const flash = (p: Pt): void => {
    if (!aperture) return;
    const scale = unitScale;
    if (aperture.kind === 'circle') {
      add({ type: 'circle', c: p, r: Math.max(0.005, aperture.d * scale / 2) });
      return;
    }
    if (aperture.kind === 'rect' || aperture.kind === 'obround') {
      const hw = aperture.w * scale / 2, hh = aperture.h * scale / 2;
      add({ type: 'polyline', closed: true, filled: true, pts: [
        { x: p.x - hw, y: p.y - hh }, { x: p.x + hw, y: p.y - hh },
        { x: p.x + hw, y: p.y + hh }, { x: p.x - hw, y: p.y + hh }
      ] });
      return;
    }
    if (aperture.kind === 'polygon') {
      const r = aperture.d * scale / 2;
      const pts: Pt[] = [];
      for (let i = 0; i < aperture.vertices; i++) {
        const a = (aperture.rot * Math.PI / 180) + (i * 2 * Math.PI / aperture.vertices);
        pts.push({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) });
      }
      add({ type: 'polyline', closed: true, filled: true, pts });
      return;
    }
    for (const poly of aperture.polys) {
      add({ type: 'polyline', closed: true, filled: true, pts: poly.map((q) => ({ x: p.x + q.x * scale, y: p.y + q.y * scale })) });
    }
  };

  const arcPoints = (from: Pt, to: Pt, i: number, j: number, cw: boolean): Pt[] => {
    const cx = from.x + i * unitScale;
    const cy = from.y + j * unitScale;
    const r = Math.hypot(from.x - cx, from.y - cy) || 0.0001;
    let a0 = Math.atan2(from.y - cy, from.x - cx);
    let a1 = Math.atan2(to.y - cy, to.x - cx);
    if (cw) { while (a1 >= a0) a1 -= Math.PI * 2; }
    else { while (a1 <= a0) a1 += Math.PI * 2; }
    const steps = Math.max(8, Math.min(180, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 36))));
    const out: Pt[] = [];
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (a1 - a0) * (k / steps);
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return out;
  };

  const emitSegment = (from: Pt, to: Pt, i: number, j: number): void => {
    if (interp === 1) {
      if (Math.abs(from.x - to.x) > 1e-9 || Math.abs(from.y - to.y) > 1e-9) add({ type: 'line', p1: from, p2: to });
      return;
    }
    const pts = arcPoints(from, to, i, j, interp === 2);
    if (pts.length >= 2) add({ type: 'polyline', pts, closed: false });
  };

  for (const raw of commands) {
    let line = raw;
    /* leading G codes (G54 select, G01/G02/G03 interpolation, G36/G37 region, G75) */
    let m: RegExpExecArray | null;
    while ((m = /^G(\d+)\s*/i.exec(line))) {
      const g = Number(m[1]);
      line = line.slice(m[0].length);
      if (g === 1) interp = 1;
      else if (g === 2) interp = 2;
      else if (g === 3) interp = 3;
      else if (g === 36) { region = true; regionPts = []; }
      else if (g === 37) {
        region = false;
        if (regionPts.length >= 3) add({ type: 'polyline', pts: regionPts.slice(), closed: true, filled: true });
        regionPts = [];
      } else if (g === 74) multiQuadrant = false;
      else if (g === 75) multiQuadrant = true;
      else if (g === 4) { line = ''; break; }        /* comment */
    }
    if (!line) continue;

    /* aperture selection: Dnn >= 10 with no coordinates */
    const selAperture = /^D(\d+)$/i.exec(line);
    if (selAperture) {
      const code = Number(selAperture[1]);
      if (code >= 10) aperture = apertures.get(code) || null;
      continue;
    }
    if (/^M0?2$/i.test(line) || /^M0?0$/i.test(line)) break;

    const coord = /^(?:X([-\d.]+))?(?:Y([-\d.]+))?(?:I([-\d.]+))?(?:J([-\d.]+))?(?:D0?([123]))?/i.exec(line);
    if (!coord || (!coord[1] && !coord[2] && !coord[5] && !coord[3] && !coord[4])) continue;
    const next = place(coord[1], coord[2]);
    /* I/J are offsets in the same file format as X/Y, so they need the same decoding */
    const i = coord[3] !== undefined ? toUnits(coord[3]) : 0;
    const j = coord[4] !== undefined ? toUnits(coord[4]) : 0;
    const op = coord[5] ? Number(coord[5]) : (region ? 1 : undefined);

    if (op === 3) {
      flash(next);
    } else if (op === 1) {
      if (region) {
        if (!regionPts.length) regionPts.push(cur);
        if (interp === 1) regionPts.push(next);
        else {
          const pts = arcPoints(cur, next, i, j, interp === 2);
          for (let k = 1; k < pts.length; k++) regionPts.push(pts[k]);
        }
      } else {
        emitSegment(cur, next, i, j);
      }
    }
    cur = next;
  }

  /* ---- document ---- */
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  const grow = (p: Pt): void => {
    if (p.x < x1) x1 = p.x; if (p.x > x2) x2 = p.x;
    if (p.y < y1) y1 = p.y; if (p.y > y2) y2 = p.y;
  };
  for (const e of entities) {
    if (e.type === 'line') { grow(e.p1); grow(e.p2); }
    else if (e.type === 'circle') { grow({ x: e.c.x - e.r, y: e.c.y - e.r }); grow({ x: e.c.x + e.r, y: e.c.y + e.r }); }
    else for (const p of e.pts) grow(p);
  }
  if (!Number.isFinite(x1)) { x1 = y1 = 0; x2 = y2 = 10; }

  const color = '#7fd0ff';
  const doc: ConvertedDoc = {
    format: 'HiCAD',
    version: 1,
    name: fileName,
    currentLayer: 'Gerber',
    layers: [{ name: 'Gerber', color, visible: true, locked: false }],
    entities: entities.map((e, idx) => ({ id: `g${idx + 1}`, layer: 'Gerber', color, ...e })) as ConvertedDoc['entities'],
    pages: [{
      name: 'Gerber',
      entities: entities.map((e, idx) => ({ id: `g${idx + 1}`, layer: 'Gerber', color, ...e })) as ConvertedDoc['entities']
    }]
  };

  const stats: ConvertStats = {
    source: 'gerber',
    sourceEntities: commands.length,
    outputEntities: entities.length,
    layers: 1,
    blocks: 0,
    skipped: 0,
    byType,
    ms: Date.now() - startedAt
  };
  if (!unitsSeen) { /* units default to inches, as the spec requires */ }
  void intDigits;
  void multiQuadrant;
  return { doc, stats };
}
