/* Geometry primitives shared by the DWG converter and the page splitter: 2D affine
 * transforms (AutoCAD's [a,b,c,d,e,f] order), and the arc/bulge interpolation the reader
 * needs to turn curved entities into polylines. */

export interface Pt { x: number; y: number }

/** AutoCAD transform, applied as x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Mat = [number, number, number, number, number, number];

export const ID: Mat = [1, 0, 0, 1, 0, 0];

export function apply(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

export function mul(m1: Mat, m2: Mat): Mat {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

export function translate(x: number, y: number): Mat { return [1, 0, 0, 1, x, y]; }
export function rot(a: number): Mat { const c = Math.cos(a), s = Math.sin(a); return [c, s, -s, c, 0, 0]; }
export function scale(sx: number, sy: number): Mat { return [sx, 0, 0, sy, 0, 0]; }
export function matrixScale(m: Mat): number { return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1; }
export function matrixAngle(m: Mat): number { return Math.atan2(m[1], m[0]); }

/** Points along an arc, ~72 per full turn, clamped so a tiny arc still gets a few points. */
export function arcPoints(c: Pt, r: number, a1: number, a2: number): Pt[] {
  let sweep = a2 - a1;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(4, Math.min(96, Math.ceil((sweep / (Math.PI * 2)) * 72)));
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a1 + (sweep * i) / n;
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

/** LWPOLYLINE bulge (tan of a quarter of the included angle) -> arc polyline. The included
 * angle theta = 4·atan(bulge) carries the sweep direction in its sign (negative = clockwise),
 * so the samples must run from start to start+theta with that sign. arcPoints() wraps a
 * non-positive sweep the wrong way here - a negative bulge came out as the complementary
 * major arc, which is how a rounded slot's end flipped into a full loop. */
export function bulgePoints(p1: Pt, p2: Pt, bulge: number): Pt[] {
  if (!bulge || Math.abs(bulge) < 1e-8) return [p1, p2];
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return [p1, p2];
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(theta / 2));
  const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
  const nx = -dy / chord, ny = dx / chord;
  const h = chord / 2 / Math.tan(theta / 2);
  const center = { x: mx + nx * h, y: my + ny * h };
  const start = Math.atan2(p1.y - center.y, p1.x - center.x);
  /* signed sweep: |theta| < 2π for a finite bulge, so start+theta is the end angle directly */
  const sweep = Math.abs(theta);
  const n = Math.max(4, Math.min(96, Math.ceil((sweep / (Math.PI * 2)) * 72)));
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = start + (theta * i) / n;
    out.push({ x: center.x + Math.abs(r) * Math.cos(a), y: center.y + Math.abs(r) * Math.sin(a) });
  }
  return out;
}

export function ellipsePoints(center: Pt, major: Pt, ratio: number, a1: number, a2: number, m: Mat): Pt[] {
  const len = Math.hypot(major.x, major.y);
  if (len < 1e-9) return [];
  const ux = major.x / len, uy = major.y / len;
  const vx = -uy * len * ratio, vy = ux * len * ratio;
  let sweep = a2 - a1;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = 72;
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a1 + (sweep * i) / n;
    out.push(apply(m, { x: center.x + ux * len * Math.cos(t) + vx * Math.sin(t), y: center.y + uy * len * Math.cos(t) + vy * Math.sin(t) }));
  }
  return out;
}

/** AutoCAD's arbitrary axis algorithm: the 2D affine that maps an entity's OCS plane
 * coordinates onto world XY. Entities carrying an extrusion normal (210 group code) store
 * their geometry in OCS - an arc with normal (0,0,-1) is stored mirrored in X - so the
 * converter must run every point through this before the block matrix. Returns null for
 * the common +Z normal (identity). */
export function ocsMatrix(n: { x: number; y: number; z: number } | null | undefined): Mat | null {
  if (!n || !Number.isFinite(n.x) || !Number.isFinite(n.y) || !Number.isFinite(n.z)) return null;
  const len = Math.hypot(n.x, n.y, n.z);
  if (!(len > 1e-9)) return null;
  const nx = n.x / len, ny = n.y / len, nz = n.z / len;
  /* Near-vertical normals: +Z is the identity, -Z is the classic mirrored arc (mirror in X). */
  if (Math.abs(nz) > 1 - 1e-7) return nz > 0 ? null : [-1, 0, 0, 1, 0, 0];
  /* General case per the DXF reference: Ax = Wz x N (normalized), Ay = N x Ax. A plane seen
   * edge-on collapses onto world X, which is the correct projection. */
  let axx = -ny, axy = nx;
  const alen = Math.hypot(axx, axy);
  if (!(alen > 1e-12)) return null;
  axx /= alen; axy /= alen;
  return [axx, axy, -nz * nx, -nz * ny, 0, 0];
}

/** De Boor evaluation of a B-spline (a NURBS when weights are given), sampled at n
 * parameters across the knot domain [knots[degree], knots[len-1-degree]]. Returns null
 * when degree or the knot vector do not describe a usable curve, so the caller can fall
 * back to fit points. Control points are not points the curve runs through - connecting
 * them with straight segments draws a spline nothing like the one AutoCAD shows. */
export function splinePoints(degree: number, cps: Pt[], knots: number[], weights: number[] | null, n: number): Pt[] | null {
  const p = Math.floor(degree);
  const nc = cps.length;
  if (!(p >= 1) || nc <= p || knots.length !== nc + p + 1) return null;
  const w = weights && weights.length === nc ? weights : null;
  const lo = knots[p], hi = knots[knots.length - 1 - p];
  if (!(hi > lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const out: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const t = lo + ((hi - lo) * k) / (n - 1);
    /* Span containing t: the last non-degenerate knot interval that starts at or below t. */
    let s = p;
    for (let i = p + 1; i <= nc - 1; i++) if (t >= knots[i] && knots[i] < knots[i + 1]) s = i;
    /* Homogeneous control values, folded down by the de Boor ladder. */
    const vx = new Float64Array(nc), vy = new Float64Array(nc), vw = new Float64Array(nc);
    for (let i = 0; i < nc; i++) {
      const wi = w ? (w[i] || 1) : 1;
      vx[i] = cps[i].x * wi; vy[i] = cps[i].y * wi; vw[i] = wi;
    }
    for (let l = 1; l <= p + 1; l++) {
      for (let i = s; i > s - p - 1 + l; i--) {
        const denom = knots[i + p + 1 - l] - knots[i];
        const alpha = denom === 0 ? 0 : (t - knots[i]) / denom;
        vx[i] = (1 - alpha) * vx[i - 1] + alpha * vx[i];
        vy[i] = (1 - alpha) * vy[i - 1] + alpha * vy[i];
        vw[i] = (1 - alpha) * vw[i - 1] + alpha * vw[i];
      }
    }
    const d = vw[s];
    if (!d) return null;
    out.push({ x: vx[s] / d, y: vy[s] / d });
  }
  return out;
}

/** Transform that moves a block's base point to the origin (blocks are stored absolute). */
export function matrixFromBlockBase(base: { x: number; y: number }): Mat {
  return translate(-base.x, -base.y);
}
