/* 3D 模型面板（src/web/view3d.ts 全量移植）：STEP/IGES 网格经 OCCT(WASM) 解析，
 * three.js 渲染。three 改为 npm 动态 import（独立 chunk，首屏不加载）；
 * OCCT 胶水 JS 从 /vendor 动态加载，locateFile 指向同目录的 wasm。
 * 契约面保持：show3d / close3dIfOpen / is3dOpen / apply3dTheme / reset3dView /
 * set3dMeasure —— opener 的 show3d 回调与工具栏的 3D 测量分支照旧调用。 */

import { nextTick } from 'vue';
import type * as ThreeNS from 'three';
import { useUiStore } from '../stores/ui';
import { useToolStore } from '../stores/tool';
import { useMeasureStore } from '../stores/measure';
import { useViewStore } from '../stores/view';
import { closeDocView } from './useDocView';
import { closeArchiveView } from './useFileOpen';
import { toast } from './useToast';
import { resetMeasureState } from './useMeasure';
import { wheelZoomDir } from './usePointerTools';
import { i18n } from '../i18n';
import type { MeasureMode } from '../stores/types';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

interface Scene3d {
  scene: ThreeNS.Scene;
  camera: ThreeNS.PerspectiveCamera;
  renderer: ThreeNS.WebGLRenderer;
  raf: number;
  THREE: typeof ThreeNS;
  reset: () => void;
  observer: ResizeObserver;
  /** 点击可能命中的网格（group 的 Mesh 子节点）。 */
  meshes: ThreeNS.Mesh[];
  /** 承载测量点与两点连线的叠加组。 */
  overlay: ThreeNS.Group;
  /** 测量状态：模式与已拾取的点。 */
  measure: { mode: '3d-distance' | '3d-diameter' | null; points: ThreeNS.Vector3[] };
}

type OcctModule = {
  ReadStepFile: (data: Uint8Array, params: null) => OcctResult;
  ReadIgesFile: (data: Uint8Array, params: null) => OcctResult;
};
interface OcctResult {
  success: boolean;
  meshes: Array<{
    attributes: { position: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } };
    index: { array: ArrayLike<number> };
    color?: [number, number, number];
  }>;
}

type DirFace = 'vertex' | 'edge' | 'surface';
interface PickResult { p: ThreeNS.Vector3; kind: DirFace }

let THREE: typeof ThreeNS | null = null;
let occt: OcctModule | null = null;
let view: Scene3d | null = null;
let canvasEl: HTMLCanvasElement | null = null;

/* 面板组件的生命周期挂接：canvas 在面板挂载时注册。 */
export function bind3dCanvas(el: HTMLCanvasElement): void { canvasEl = el; }
export function unbind3dCanvas(): void {
  disposeScene();
  canvasEl = null;
}

/* 3D 拾取的吸附容差（屏幕像素）：点击落在顶点该距离内即吸附顶点，落在边该距离内即
 * 吸附边。10 px 在 100% 缩放下约一个指尖宽。 */
const SNAP_PX = 10;

/* 三点确定的 3D 圆：圆心与半径；三点共线时返回 null。 */
function circleThrough(
  a: ThreeNS.Vector3, b: ThreeNS.Vector3, c: ThreeNS.Vector3, T: typeof ThreeNS
): { centre: ThreeNS.Vector3; r: number } | null {
  const ax = b.x - a.x, ay = b.y - a.y, az = b.z - a.z;
  const bx = c.x - a.x, by = c.y - a.y, bz = c.z - a.z;
  const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const nn = nx * nx + ny * ny + nz * nz;
  if (nn < 1e-18) return null;                       /* 共线：不存在圆 */
  const aa = ax * ax + ay * ay + az * az;
  const bb = bx * bx + by * by + bz * bz;
  /* centre = a + (|B|^2 (n x A) + |A|^2 (B x n)) / (2 |n|^2)，其中 A = b-a、B = c-a */
  const ux = ny * az - nz * ay, uy = nz * ax - nx * az, uz = nx * ay - ny * ax;   /* n x A */
  const vx = by * nz - bz * ny, vy = bz * nx - bx * nz, vz = bx * ny - by * nx;   /* B x n */
  const centre = new T.Vector3(
    a.x + (bb * ux + aa * vx) / (2 * nn),
    a.y + (bb * uy + aa * vy) / (2 * nn),
    a.z + (bb * uz + aa * vz) / (2 * nn)
  );
  const r = Math.hypot(a.x - centre.x, a.y - centre.y, a.z - centre.z);
  return { centre, r };
}

function fmtMm(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 100) return v.toFixed(2);
  if (Math.abs(v) >= 1) return v.toFixed(3);
  return v.toFixed(4);
}

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-hicad-src="${src}"]`);
    if (existing) { resolve(); return; }
    const el = document.createElement('script');
    el.src = src;
    el.dataset.hicadSrc = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error(t('three.scriptFailed', { src })));
    document.head.appendChild(el);
  });
}

async function getThree(): Promise<typeof ThreeNS> {
  if (!THREE) THREE = (await import('three')) as unknown as typeof ThreeNS;
  return THREE;
}

async function getOcct(): Promise<OcctModule> {
  if (!occt) {
    await loadScriptOnce('/vendor/occt-import-js.js');
    const win = window as unknown as { occtimportjs?: (cfg?: { locateFile?: (f: string) => string }) => Promise<OcctModule> };
    const factory = win.occtimportjs;
    if (!factory) throw new Error(t('three.occtFailed'));
    occt = await factory({ locateFile: (f: string) => '/vendor/' + f });
  }
  return occt;
}

/* ---------------- 发布值的小写法 ---------------- */

function publishInfo(text: string): void { useUiStore().v3dInfo = text; }

function publishMeasure(text: string | null): void {
  useMeasureStore().info3d = text || '';
}

/* ---------------- 场景 ---------------- */

function disposeScene(): void {
  if (view) {
    if (view.raf) cancelAnimationFrame(view.raf);
    try {
      view.scene.traverse((obj: ThreeNS.Object3D) => {
        const g = (obj as ThreeNS.Mesh).geometry as ThreeNS.BufferGeometry | undefined;
        g?.dispose?.();
        const m = (obj as ThreeNS.Mesh).material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose?.());
        else m?.dispose?.();
      });
      view.renderer.dispose();
      view.observer.disconnect();
    } catch { /* ignore */ }
    view = null;
  }
}

/** 关闭 3D 面板并清场景（打开别的文件前由 opener/命令调用）。 */
export function close3d(): void {
  set3dMeasure(null);
  disposeScene();
  useUiStore().view3dOpen = false;
  publishInfo('');
}

export function close3dIfOpen(): void {
  if (is3dOpen()) close3d();
}

export function is3dOpen(): boolean {
  return !!view || useUiStore().view3dOpen;
}

/** 主题跟随（工具栏的背景切换）。 */
export function apply3dTheme(): void {
  const dark = useViewStore().bgTheme === 'dark';
  if (view?.scene) {
    const T = view.THREE;
    view.scene.background = new T.Color(dark ? 0x0a111b : 0xf4f6f9);
  }
}

/** 重新取景（3D 打开时"适合"按钮的落点）。 */
export function reset3dView(): void { view?.reset(); }

/** 3D 测量的开/关；null 回到纯查看并清掉上一次画的标记。 */
export function set3dMeasure(mode: '3d-distance' | '3d-diameter' | null): void {
  if (!view) return;
  view.measure.mode = mode;
  view.measure.points = [];
  const overlay = view.overlay;
  while (overlay.children.length) {
    const c = overlay.children.pop() as ThreeNS.Object3D & { geometry?: ThreeNS.BufferGeometry; material?: ThreeNS.Material };
    c.geometry?.dispose?.();
    c.material?.dispose?.();
  }
  if (mode) {
    publishMeasure(mode === '3d-distance'
      ? t('three.distStart')
      : t('three.diamStart'));
  } else publishMeasure(null);
}

/** 工具栏测量按钮的 3D 分支（app.ts data-measure 的 v3d.isOpen() 分支）。 */
export function arm3dMeasure(mode: MeasureMode): void {
  if (mode === 'angle') { toast(t('three.measureUnsupported'), 4000); return; }
  const tool = useToolStore();
  tool.measureMode3d = mode === 'distance' ? '3d-distance' : '3d-diameter';
  tool.measureMode = mode;
  resetMeasureState();
  set3dMeasure(tool.measureMode3d);
}

/** 3D 模型上屏（OpenerHost.show3d 的落点）。 */
export async function show3d(buf: ArrayBuffer, name: string, kind: 'step' | 'iges'): Promise<void> {
  const ui = useUiStore();
  /* 3D 面板独占页面：文档覆盖层与压缩包列表先关闭。 */
  closeDocView();
  closeArchiveView();
  disposeScene();
  publishMeasure(null);
  publishInfo(t('three.parsingInfo', { name }));
  if (ui.view3dOpen) { ui.view3dOpen = false; await nextTick(); }
  ui.view3dOpen = true;
  await nextTick();
  const canvas = canvasEl;
  if (!canvas) { publishInfo(''); ui.view3dOpen = false; throw new Error(t('three.panelNotReady')); }
  try {
    const [T, occtMod] = await Promise.all([getThree(), getOcct()]);
    /* 网格仍在解析时按了 Esc：面板已关闭，丢弃结果。 */
    if (!ui.view3dOpen || canvasEl !== canvas) return;
    const data = new Uint8Array(buf);
    const result = kind === 'iges' ? occtMod.ReadIgesFile(data, null) : occtMod.ReadStepFile(data, null);
    if (!result || !result.success || !result.meshes || !result.meshes.length) throw new Error(t('three.noSolids'));

    const renderer = new T.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const rect0 = canvas.getBoundingClientRect();
    renderer.setSize(rect0.width, rect0.height, false);

    const scene = new T.Scene();
    scene.background = new T.Color(useViewStore().bgTheme === 'dark' ? 0x0a111b : 0xf4f6f9);
    const camera = new T.PerspectiveCamera(45, Math.max(0.1, rect0.width / rect0.height), 0.01, 1e9);
    camera.up.set(0, 0, 1);
    scene.add(new T.AmbientLight(0xffffff, 0.75));
    const key = new T.DirectionalLight(0xffffff, 1.1); key.position.set(1, -1, 2); scene.add(key);
    const fill = new T.DirectionalLight(0x7fb7ff, 0.5); fill.position.set(-2, 1, 1); scene.add(fill);

    const group = new T.Group();
    for (const m of result.meshes) {
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(Array.from(m.attributes.position.array), 3));
      if (m.attributes.normal) g.setAttribute('normal', new T.Float32BufferAttribute(Array.from(m.attributes.normal.array), 3));
      else g.computeVertexNormals();
      g.setIndex(new T.BufferAttribute(Uint32Array.from(m.index.array), 1));
      const hasColor = !!m.color && (m.color[0] + m.color[1] + m.color[2]) > 0.05;
      const c = m.color || [0.56, 0.72, 0.85];
      const color = hasColor ? new T.Color(c[0], c[1], c[2]) : new T.Color(0x8fb8d8);
      group.add(new T.Mesh(g, new T.MeshStandardMaterial({ color, metalness: 0.15, roughness: 0.55, side: T.DoubleSide })));
      group.add(new T.LineSegments(new T.EdgesGeometry(g, 35), new T.LineBasicMaterial({ color: 0x7f8b9c, transparent: true, opacity: 0.55 })));
    }
    scene.add(group);

    /* 叠加组承载测量点与两点连线；它挂在场景里，环绕与缩放时标记始终贴在零件上 */
    const overlay = new T.Group();
    scene.add(overlay);

    const box = new T.Box3().setFromObject(group);
    if (box.isEmpty()) throw new Error(t('three.emptySolids'));
    const center = box.getCenter(new T.Vector3());
    const size = box.getSize(new T.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;

    let target = center.clone();
    let dist = maxDim * 2.2;
    let theta = Math.PI * 0.28;
    let phi = Math.PI * 0.36;
    const updateCamera = (): void => {
      camera.position.set(
        target.x + dist * Math.sin(phi) * Math.cos(theta),
        target.y + dist * Math.sin(phi) * Math.sin(theta),
        target.z + dist * Math.cos(phi)
      );
      camera.lookAt(target);
    };
    updateCamera();

    /* 右键环绕、左键平移、滚轮缩放 */
    let drag = 0, lastX = 0, lastY = 0;
    canvas.onpointerdown = (e: PointerEvent) => {
      drag = e.button === 2 ? 1 : 2;
      lastX = e.clientX; lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      if (drag === 1) {
        theta -= dx * 0.008;
        phi = Math.max(0.12, Math.min(Math.PI - 0.12, phi - dy * 0.008));
      } else {
        const right = new T.Vector3().setFromMatrixColumn(camera.matrix, 0);
        const up = new T.Vector3().setFromMatrixColumn(camera.matrix, 1);
        const k = dist * 0.0012;
        target.addScaledVector(right, -dx * k);
        target.addScaledVector(up, dy * k);
      }
      updateCamera();
    };
    canvas.onpointerup = () => { drag = 0; };
    canvas.oncontextmenu = (e: Event) => e.preventDefault();
    canvas.onwheel = (e: WheelEvent) => {
      e.preventDefault();
      /* 与 2D 图纸共用设置 → 操作设置里的滚轮方向（默认向上放大）。
       * dy>0 拉远相机（缩小）：默认档滚轮向上（deltaY<0）应放大，取负即滚上=dy<0。 */
      const dy = wheelZoomDir() === 'down' ? -e.deltaY : e.deltaY;
      dist = Math.max(maxDim * 0.05, Math.min(maxDim * 120, dist * Math.exp(dy * 0.0012)));
      updateCamera();
    };

    const resize = (): void => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      renderer.setSize(r.width, r.height, false);
      camera.aspect = r.width / r.height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const loop = (): void => {
      if (!view || view.renderer !== renderer) return;
      view.raf = requestAnimationFrame(loop);
      renderer.render(scene, camera);
    };

    /* ---------------- 测量 ----------------
     * 一次拾取 = 一个特征点。吸附顺序：SNAP_PX 内的网格顶点，其次命中三角形边上
     * SNAP_PX 内的最近点，否则取原始表面命中点。 */
    const raycaster = new T.Raycaster();
    const ndc = new T.Vector2();
    const pick = (clientX: number, clientY: number): PickResult | null => {
      const r = canvas.getBoundingClientRect();
      ndc.x = ((clientX - r.left) / r.width) * 2 - 1;
      ndc.y = -((clientY - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const meshes = group.children.filter((o) => (o as ThreeNS.Mesh).isMesh) as ThreeNS.Mesh[];
      const hit = raycaster.intersectObjects(meshes, false)[0];
      if (!hit) return null;
      const point = hit.point.clone();
      const geo = (hit.object as ThreeNS.Mesh).geometry as ThreeNS.BufferGeometry;
      const pos = geo.getAttribute('position') as ThreeNS.BufferAttribute;
      const idx = geo.getIndex();
      const tri = hit.faceIndex ?? 0;
      const i0 = idx ? idx.getX(tri * 3) : tri * 3;
      const i1 = idx ? idx.getX(tri * 3 + 1) : tri * 3 + 1;
      const i2 = idx ? idx.getX(tri * 3 + 2) : tri * 3 + 2;
      const v = [0, 1, 2].map((k) => new T.Vector3().fromBufferAttribute(pos, [i0, i1, i2][k]));
      /* 世界点的屏幕距离，用于与 SNAP_PX 比较 */
      const px = (q: ThreeNS.Vector3): number => {
        const p2 = q.clone().project(camera);
        return Math.hypot((p2.x + 1) / 2 * r.width + r.left - clientX, (1 - p2.y) / 2 * r.height + r.top - clientY);
      };
      let best: { d: number; p: ThreeNS.Vector3; kind: DirFace } = { d: Infinity, p: point.clone(), kind: 'surface' };
      for (const vv of v) {
        const d = px(vv);
        if (d < best.d && d <= SNAP_PX) best = { d, p: vv.clone(), kind: 'vertex' };
      }
      if (best.kind === 'surface') {
        /* 命中三角形三条边上的最近点 */
        for (let k = 0; k < 3; k++) {
          const a = v[k], b = v[(k + 1) % 3];
          const ab = new T.Vector3().subVectors(b, a);
          const t = Math.max(0, Math.min(1, new T.Vector3().subVectors(point, a).dot(ab) / Math.max(1e-18, ab.lengthSq())));
          const q = a.clone().addScaledVector(ab, t);
          const d = px(q);
          if (d < best.d && d <= SNAP_PX) best = { d, p: q, kind: 'edge' };
        }
      }
      return best;
    };

    const clearOverlay = (): void => {
      while (overlay.children.length) {
        const c = overlay.children.pop() as ThreeNS.Object3D & { geometry?: ThreeNS.BufferGeometry; material?: ThreeNS.Material };
        c.geometry?.dispose?.();
        c.material?.dispose?.();
      }
    };
    const markPoint = (pt: ThreeNS.Vector3): void => {
      const k = Math.max(maxDim * 0.012, 1e-3);
      const mat = new T.LineBasicMaterial({ color: 0xffd400, depthTest: false, transparent: true });
      const pts = [
        new T.Vector3(pt.x - k, pt.y, pt.z), new T.Vector3(pt.x + k, pt.y, pt.z),
        new T.Vector3(pt.x, pt.y - k, pt.z), new T.Vector3(pt.x, pt.y + k, pt.z),
        new T.Vector3(pt.x, pt.y, pt.z - k), new T.Vector3(pt.x, pt.y, pt.z + k)
      ];
      const g1 = new T.BufferGeometry().setFromPoints([pts[0], pts[1]]);
      const g2 = new T.BufferGeometry().setFromPoints([pts[2], pts[3]]);
      const g3 = new T.BufferGeometry().setFromPoints([pts[4], pts[5]]);
      for (const g of [g1, g2, g3]) {
        const line = new T.LineSegments(g, mat.clone());
        line.renderOrder = 10;
        overlay.add(line);
      }
    };
    const doPick = (clientX: number, clientY: number): void => {
      const m = view?.measure;
      if (!m || !m.mode) return;
      const got = pick(clientX, clientY);
      if (!got) { publishMeasure(t('three.pickMiss')); return; }
      m.points.push(got.p);
      markPoint(got.p);
      if (m.mode === '3d-distance') {
        if (m.points.length === 1) {
          publishMeasure(t('three.distFirstPoint', { kind: got.kind === 'vertex' ? t('three.kindVertex') : got.kind === 'edge' ? t('three.kindEdge') : t('three.kindFace') }));
          return;
        }
        const [a, b] = m.points;
        const seg = new T.BufferGeometry().setFromPoints([a, b]);
        const line = new T.Line(seg, new T.LineBasicMaterial({ color: 0xffd400, depthTest: false, transparent: true }));
        line.renderOrder = 10;
        overlay.add(line);
        const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        publishMeasure(t('three.distResult', { d: fmtMm(d), dx: fmtMm(b.x - a.x), dy: fmtMm(b.y - a.y), dz: fmtMm(b.z - a.z) }));
        m.points = [a, b];
        return;
      }
      /* 直径：在圆特征上取三点 */
      if (m.points.length < 3) {
        publishMeasure(t('three.diamProgress', { n: m.points.length, m: 3 - m.points.length }));
        return;
      }
      const [a, b, c] = m.points.slice(-3);
      const circ = circleThrough(a, b, c, T);
      if (!circ) { publishMeasure(t('three.collinear')); m.points = []; clearOverlay(); return; }
      const ring: ThreeNS.Vector3[] = [];
      const n = new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a)).normalize();
      const u = new T.Vector3().subVectors(a, circ.centre).normalize();
      const w = new T.Vector3().crossVectors(n, u);
      for (let i = 0; i <= 96; i++) {
        const t = (i / 96) * Math.PI * 2;
        ring.push(new T.Vector3(
          circ.centre.x + circ.r * (u.x * Math.cos(t) + w.x * Math.sin(t)),
          circ.centre.y + circ.r * (u.y * Math.cos(t) + w.y * Math.sin(t)),
          circ.centre.z + circ.r * (u.z * Math.cos(t) + w.z * Math.sin(t))
        ));
      }
      const ringLine = new T.Line(new T.BufferGeometry().setFromPoints(ring), new T.LineBasicMaterial({ color: 0xffd400, depthTest: false, transparent: true }));
      ringLine.renderOrder = 10;
      overlay.add(ringLine);
      publishMeasure(t('three.diamResult', { d: fmtMm(circ.r * 2), r: fmtMm(circ.r) }));
      m.points = [];
    };

    /* 左键单击拾取、左键拖动仍是平移：记住按下时的位置 */
    let pressedAt: { x: number; y: number } | null = null;
    const innerDown = canvas.onpointerdown as ((this: HTMLCanvasElement, e: PointerEvent) => void) | null;
    canvas.onpointerdown = (e: PointerEvent) => {
      if (e.button === 0) pressedAt = { x: e.clientX, y: e.clientY };
      innerDown?.call(canvas, e);
    };
    const innerUp = canvas.onpointerup as ((this: HTMLCanvasElement, e: PointerEvent) => void) | null;
    canvas.onpointerup = (e: PointerEvent) => {
      innerUp?.call(canvas, e);
      if (e.button === 0 && pressedAt) {
        const moved = Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y);
        pressedAt = null;
        if (moved <= 4) doPick(e.clientX, e.clientY);
      }
    };

    view = {
      scene, camera, renderer, raf: 0, THREE: T, observer,
      meshes: group.children.filter((o) => (o as ThreeNS.Mesh).isMesh) as ThreeNS.Mesh[],
      overlay,
      measure: { mode: null, points: [] },
      reset: () => {
        target = center.clone(); dist = maxDim * 2.2; theta = Math.PI * 0.28; phi = Math.PI * 0.36;
        updateCamera();
      }
    };
    apply3dTheme();
    loop();
    publishInfo(t('three.loadedInfo', { name, kind: kind.toUpperCase(), count: result.meshes.length }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    publishInfo(t('three.parseInfo', { name, message }));
    toast(t('three.parseFailed', { message }), 7000);
    view = null;
  }
}
