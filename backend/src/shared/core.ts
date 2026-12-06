/* HiCAD Lite core: geometry, entities, document, history. No DOM. */
export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

export interface Pt { x: number; y: number }
export type EntityType = 'line' | 'rect' | 'circle' | 'text' | 'polyline';
export interface EntityBase { id: string; type: EntityType; layer: string; color: string | null; clip?: BBox; /** pen weight multiplier (1 = the drawing's default pen); 'hair' asks for the viewer's thinnest one */ w?: number | 'hair'; /** colour to use on the light (paper) background, e.g. black ink for a printed sheet */ paperColor?: string; /** generated hatch line work: drawn but not a snap target */ hatch?: boolean }
export interface LineEntity extends EntityBase { type: 'line'; p1: Pt; p2: Pt }
export interface RectEntity extends EntityBase { type: 'rect'; p1: Pt; p2: Pt }
export interface CircleEntity extends EntityBase { type: 'circle'; c: Pt; r: number }
export interface TextEntity extends EntityBase { type: 'text'; p: Pt; text: string; h: number; rot?: number; xScale?: number; fontFamily?: string; fontFile?: string; strokes?: { x: number; y: number }[][]; fit?: { x0: number; y0: number; x1: number; y1: number }; align?: { h: number; v: number }; em?: number; bold?: boolean; /** extra pen width in device pixels stroked on top of the filled glyphs: a plotter adds ink
   * around the face instead of widening it, which is what makes a printed sheet look heavier than
   * the same run drawn with antialiasing */ pen?: number; /** multi-line note: `p` is the text box's top-left corner in world units, `pitch` is the
   * cell width of one character and `lineHeight` the distance between two baselines (both world
   * units). OrCAD stores such a note with CR/LF inside one string plus a box, and Capture prints
   * it as that grid - one character per cell - which no single stroke run can reproduce. */
  pitch?: number; lineHeight?: number;
  /** The width the drawing reserves for this run, in world units (a DWG MTEXT box, a justified
   *  TEXT run's target width, a table cell's inner width). A substituted face is often wider than
   *  the one the sheet was laid out with, and the run then spills into the next cell; the renderer
   *  compresses (or, for a wrapped MTEXT, breaks) it so it stays inside this width. Absent means
   *  "no limit known" - the run is drawn at its own advance. */
  maxW?: number }
export interface PolylineEntity extends EntityBase { type: 'polyline'; pts: Pt[]; closed: boolean; filled?: boolean; holes?: Pt[][]; arc?: { c: Pt; r: number; a1: number; a2: number }; placeholder?: boolean; ole?: string; /** paint the OLE bitmap across the whole frame instead of aspect-fitting it (OrCAD pastes
   * pictures with an arbitrary, often non-uniform scale) */ stretch?: boolean }
export type Entity = LineEntity | RectEntity | CircleEntity | TextEntity | PolylineEntity;
export interface Layer { name: string; color: string; visible: boolean }
export interface DocData {
  format?: string;
  version?: number;
  name?: string;
  currentLayer?: string;
  layers?: Partial<Layer>[];
  entities?: unknown[];
  pages?: { name: string; entities: unknown[] }[];
  tables?: { name: string; rows: string[][] }[];
}
export interface BBox { x1: number; y1: number; x2: number; y2: number }
export interface SnapPoint { p: Pt; type: 'end' | 'mid' | 'center' }

export const uid = ((): ((prefix?: string) => string) => {
  let n = 0;
  return (p = 'e') => p + (++n).toString(36) + Math.random().toString(36).slice(2, 6);
})();

export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
export const fmt = (n: number, d = 2): string => (Math.round(n * 10 ** d) / 10 ** d).toFixed(d);
export const deg = (a: number): number => ((a * R2D) % 360 + 360) % 360;

export function pointSegDist(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x, aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  if (!l2) return dist(p, a);
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

export function makeEntity(type: 'line', data: { p1: Pt; p2: Pt }, layer: string, color?: string | null): LineEntity;
export function makeEntity(type: 'rect', data: { p1: Pt; p2: Pt }, layer: string, color?: string | null): RectEntity;
export function makeEntity(type: 'circle', data: { c: Pt; r: number }, layer: string, color?: string | null): CircleEntity;
export function makeEntity(type: 'text', data: { p: Pt; text: string; h: number }, layer: string, color?: string | null): TextEntity;
export function makeEntity(type: 'polyline', data: { pts: Pt[]; closed?: boolean }, layer: string, color?: string | null): PolylineEntity;
export function makeEntity(type: EntityType, data: Record<string, unknown>, layer: string, color: string | null = null): Entity {
  return { id: uid(), type, layer, color, ...data } as Entity;
}

export function rectNorm(e: Pick<RectEntity, 'p1' | 'p2'>): BBox {
  return {
    x1: Math.min(e.p1.x, e.p2.x), y1: Math.min(e.p1.y, e.p2.y),
    x2: Math.max(e.p1.x, e.p2.x), y2: Math.max(e.p1.y, e.p2.y)
  };
}

export function rectPts(e: Pick<RectEntity, 'p1' | 'p2'>): Pt[] {
  const r = rectNorm(e);
  return [{ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y1 }, { x: r.x2, y: r.y2 }, { x: r.x1, y: r.y2 }];
}

export function textBox(e: TextEntity): BBox {
  if (e.fit) {
    /* a substituted TTF run occupies exactly this box (see dwg.ts/textFit) */
    const rot = e.rot || 0;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const { x0, x1, y0, y1 } = e.fit;
    const xs: number[] = [], ys: number[] = [];
    for (const x of [x0, x1]) for (const y of [y0, y1]) {
      xs.push(x * cos - y * sin); ys.push(x * sin + y * cos);
    }
    return { x1: e.p.x + Math.min(...xs), y1: e.p.y + Math.min(...ys), x2: e.p.x + Math.max(...xs), y2: e.p.y + Math.max(...ys) };
  }
  if (e.strokes && e.strokes.length) {
    const rot = e.rot || 0;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const poly of e.strokes) {
      for (const p of poly) {
        const x = e.p.x + p.x * cos - p.y * sin;
        const y = e.p.y + p.x * sin + p.y * cos;
        x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y);
      }
    }
    if (Number.isFinite(x1)) return { x1, y1, x2, y2 };
  }
  const text = e.text || '';
  const cjk = (text.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
  const latin = Math.max(0, text.length - cjk);
  const h = e.h || 5;
  const w = Math.max(h * 0.62 * latin + h * 1.05 * cjk, h * 0.8) * Math.max(0.05, e.xScale || 1);
  const rot = e.rot || 0;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const xs: number[] = [], ys: number[] = [];
  for (const x of [0, w]) for (const y of [0, h]) { xs.push(x * cos - y * sin); ys.push(x * sin + y * cos); }
  return { x1: e.p.x + Math.min(...xs), y1: e.p.y + Math.min(...ys), x2: e.p.x + Math.max(...xs), y2: e.p.y + Math.max(...ys) };
}

export interface Segment { pts: Pt[]; closed: boolean }

export function sample(e: Entity): Segment[] {
  switch (e.type) {
    case 'line': return [{ pts: [e.p1, e.p2], closed: false }];
    case 'rect': return [{ pts: rectPts(e), closed: true }];
    case 'polyline': return [{ pts: e.pts, closed: !!e.closed }];
    case 'circle': {
      const pts: Pt[] = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i * 5) * D2R;
        pts.push({ x: e.c.x + e.r * Math.cos(a), y: e.c.y + e.r * Math.sin(a) });
      }
      return [{ pts, closed: true }];
    }
    case 'text': {
      const b = textBox(e);
      return [{ pts: [{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x2, y: b.y2 }, { x: b.x1, y: b.y2 }], closed: true }];
    }
    default: return [];
  }
}

export function bbox(e: Entity): BBox | null {
  let box: BBox | null = null;
  if (e.type === 'text') box = textBox(e);
  else {
    const ps: Pt[] = [];
    for (const s of sample(e)) ps.push(...s.pts);
    if (!ps.length) return null;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const p of ps) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y); }
    box = { x1, y1, x2, y2 };
  }
  if (!box) return null;
  /* A clipped entity can never paint outside its clip rectangle; keeping the raw
   * geometry box would make "适合" zoom out to content that is not visible. */
  if (e.clip) {
    box = {
      x1: Math.max(box.x1, e.clip.x1), y1: Math.max(box.y1, e.clip.y1),
      x2: Math.min(box.x2, e.clip.x2), y2: Math.min(box.y2, e.clip.y2)
    };
    if (box.x2 < box.x1 || box.y2 < box.y1) return null;
  }
  return box;
}

export function bboxOf(entities: Entity[]): BBox | null {
  let b: BBox | null = null;
  for (const e of entities) {
    const eb = bbox(e); if (!eb) continue;
    if (!b) b = { ...eb };
    else { b.x1 = Math.min(b.x1, eb.x1); b.y1 = Math.min(b.y1, eb.y1); b.x2 = Math.max(b.x2, eb.x2); b.y2 = Math.max(b.y2, eb.y2); }
  }
  return b;
}

export function hitTest(e: Entity, p: Pt, tol: number): boolean {
  for (const s of sample(e)) {
    const pts = s.pts;
    for (let i = 0; i < pts.length - 1; i++) if (pointSegDist(p, pts[i], pts[i + 1]) <= tol) return true;
    if (s.closed && pts.length > 2 && pointSegDist(p, pts[pts.length - 1], pts[0]) <= tol) return true;
  }
  return false;
}

export function snapPoints(e: Entity): SnapPoint[] {
  const out: SnapPoint[] = [];
  /* Hatching is line work the drawing engine generated, not geometry: its thousands of
   * cut-line ends would otherwise swamp the snap search and catch the cursor. */
  if ((e as Entity & { hatch?: boolean }).hatch) return out;
  const push = (p: Pt, type: SnapPoint['type']): void => { out.push({ p, type }); };
  if (e.type === 'line') { push(e.p1, 'end'); push(e.p2, 'end'); push(mid(e.p1, e.p2), 'mid'); }
  else if (e.type === 'polyline') {
    e.pts.forEach((p) => push(p, 'end'));
    for (let i = 0; i < e.pts.length - 1; i++) push(mid(e.pts[i], e.pts[i + 1]), 'mid');
    if (e.closed && e.pts.length > 2) push(mid(e.pts[e.pts.length - 1], e.pts[0]), 'mid');
  }
  else if (e.type === 'rect') {
    rectPts(e).forEach((p) => push(p, 'end'));
    const r = rectNorm(e);
    push({ x: (r.x1 + r.x2) / 2, y: r.y1 }, 'mid'); push({ x: (r.x1 + r.x2) / 2, y: r.y2 }, 'mid');
    push({ x: r.x1, y: (r.y1 + r.y2) / 2 }, 'mid'); push({ x: r.x2, y: (r.y1 + r.y2) / 2 }, 'mid');
  } else if (e.type === 'circle') { push(e.c, 'center'); }
  else if (e.type === 'text') push(e.p, 'end');
  return out;
}

export function moveEntity<T extends Entity>(e: T, dx: number, dy: number): T {
  const walk = (o: unknown): unknown => {
    if (!o || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(walk);
    const rec = o as Record<string, unknown>;
    if (typeof rec.x === 'number' && typeof rec.y === 'number') return { x: rec.x + dx, y: rec.y + dy };
    const r: Record<string, unknown> = {};
    for (const k of Object.keys(rec)) r[k] = walk(rec[k]);
    return r;
  };
  const ne = walk(structuredClone(e)) as T;
  ne.id = e.id;
  return ne;
}

export function entitySummary(e: Entity): string {
  if (e.type === 'line') return `长度 ${fmt(dist(e.p1, e.p2))}  角度 ${fmt(deg(Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x)), 1)}°`;
  if (e.type === 'rect') { const r = rectNorm(e); return `宽 ${fmt(r.x2 - r.x1)}  高 ${fmt(r.y2 - r.y1)}`; }
  if (e.type === 'circle') return `半径 ${fmt(e.r)}  直径 ${fmt(e.r * 2)}`;
  if (e.type === 'polyline') return `顶点 ${e.pts.length} ${e.closed ? '闭合' : '开放'}`;
  return `文字「${e.text}」`;
}

const DEFAULT_LAYERS: Layer[] = [
  { name: '0', color: '#f2f5fa', visible: true },
  { name: '辅助线', color: '#45d6e8', visible: true }
];

export interface Snapshot {
  name: string;
  currentLayer: string;
  layers: Layer[];
  entities: Entity[];
}

export class Doc {
  name = '未命名';
  layers: Layer[] = structuredClone(DEFAULT_LAYERS);
  entities: Entity[] = [];
  currentLayer = '0';
  dirty = false;
  /* Stroke multiplier a converter can ask for: a PCB layer set is drawn with a visible pen
   * weight by the tools that produce it, and hairlines made it read far dimmer. */
  lineScale = 1;

  constructor(data?: DocData | null) {
    if (data) this.load(data);
  }
  reset(): void {
    this.name = '未命名.hcad';
    this.layers = structuredClone(DEFAULT_LAYERS);
    this.entities = [];
    this.currentLayer = '0';
    this.lineScale = 1;
    this.dirty = false;
  }
  layer(name: string): Layer { return this.layers.find((l) => l.name === name) || this.layers[0]; }
  layerColor(e: Entity): string { return e.color || this.layer(e.layer).color; }
  visible(e: Entity): boolean { return this.layer(e.layer).visible !== false; }
  add(e: Entity): Entity { this.entities.push(e); this.dirty = true; return e; }
  removeMany(ids: string[]): void {
    const s = new Set(ids);
    this.entities = this.entities.filter((e) => !s.has(e.id));
    this.dirty = true;
  }
  update(e: Entity): void {
    const i = this.entities.findIndex((x) => x.id === e.id);
    if (i >= 0) { this.entities[i] = e; this.dirty = true; }
  }
  byId(id: string): Entity | undefined { return this.entities.find((e) => e.id === id); }
  addLayer(name: string, color?: string): Layer | null {
    name = String(name || '').trim();
    if (!name || this.layers.some((l) => l.name === name)) return null;
    const l: Layer = { name, color: color || '#ffffff', visible: true };
    this.layers.push(l); this.dirty = true; return l;
  }
  delLayer(name: string): boolean {
    if (name === '0') return false;
    const i = this.layers.findIndex((l) => l.name === name);
    if (i < 0) return false;
    this.entities.forEach((e) => { if (e.layer === name) e.layer = '0'; });
    this.layers.splice(i, 1);
    if (this.currentLayer === name) this.currentLayer = '0';
    this.dirty = true; return true;
  }
  layerCount(name: string): number { return this.entities.filter((e) => e.layer === name).length; }
  extents(): BBox | null { return bboxOf(this.entities.filter((e) => this.visible(e))); }
  snapshot(): Snapshot {
    return { name: this.name, currentLayer: this.currentLayer, layers: structuredClone(this.layers), entities: structuredClone(this.entities) };
  }
  restore(s: Snapshot): void {
    this.name = s.name; this.currentLayer = s.currentLayer;
    this.layers = structuredClone(s.layers); this.entities = structuredClone(s.entities);
  }
  serialize(): Required<DocData> & { name: string; currentLayer: string; layers: Layer[]; entities: Entity[]; lineScale: number } {
    return { format: 'HiCAD', version: 1, name: this.name, currentLayer: this.currentLayer, layers: this.layers, entities: this.entities, pages: [], tables: [], lineScale: this.lineScale };
  }
  load(data: DocData): void {
    if (!data || !Array.isArray(data.entities)) throw new Error('不是有效的 HiCAD 图形文件');
    const source = (Array.isArray(data.layers) && data.layers.length ? data.layers : DEFAULT_LAYERS);
    this.lineScale = Number((data as { lineScale?: number }).lineScale) > 0 ? Number((data as { lineScale?: number }).lineScale) : 1;
    this.layers = source.map((l) => ({
      name: String(l.name ?? '0'), color: l.color || '#ffffff', visible: l.visible !== false
    }));
    if (!this.layers.some((l) => l.name === '0')) this.layers.unshift({ name: '0', color: '#f2f5fa', visible: true });
    this.entities = data.entities
      .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as { type?: unknown }).type === 'string')
      .map((e) => ({ ...structuredClone(e), id: typeof e.id === 'string' ? e.id : uid(), layer: typeof e.layer === 'string' ? e.layer : '0' } as unknown as Entity));
    this.currentLayer = this.layers.some((l) => l.name === data.currentLayer) ? String(data.currentLayer) : '0';
    this.name = data.name || this.name;
    this.dirty = false;
  }
}

export class History {
  doc: Doc;
  limit: number;
  stack: Snapshot[] = [];
  index = -1;
  constructor(doc: Doc, limit = 60) {
    this.doc = doc; this.limit = limit; this.reset();
  }
  reset(): void { this.stack = [this.doc.snapshot()]; this.index = 0; }
  push(): void {
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(this.doc.snapshot());
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }
  canUndo(): boolean { return this.index > 0; }
  canRedo(): boolean { return this.index < this.stack.length - 1; }
  undo(): boolean {
    if (!this.canUndo()) return false;
    this.index--; this.doc.restore(this.stack[this.index]); this.doc.dirty = true; return true;
  }
  redo(): boolean {
    if (!this.canRedo()) return false;
    this.index++; this.doc.restore(this.stack[this.index]); this.doc.dirty = true; return true;
  }
}
