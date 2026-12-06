/* 轴对齐吸附：接近轴向的笔画落到半像素中心上，让一条发丝线读作实线，
 * 而不是两列各 50% 灰的列。自查看器渲染内核逐行移植，行为不变。
 *
 * 只有交给 2D 上下文的屏幕点被改写 —— 世界几何、命中测试与捕捉保持精确坐标。 */

import type { Pt } from '@shared/core';
import { snapCenter } from './pen';

const AXIS_EPS = 0.3;   /* 距轴的最大屏幕偏移，CSS px */
const AXIS_MIN = 2;     /* 更短的边全是软化端点，不去动它 */

function axisRoot(parent: number[], i: number): number {
  let r = i;
  while (parent[r] !== r) r = parent[r];
  while (parent[i] !== r) { const n = parent[i]; parent[i] = r; i = n; }
  return r;
}

/* 把一条屏幕空间路径的轴对齐边吸附到半像素中心。距竖直轴 AXIS_EPS 之内的边共用一列 x，
 * 距水平轴之内者共用一行 y；一个角点同时加入两组，于是角与闭合边保持连通、轮廓不会裂开。
 * 只接触斜边的顶点保持原位。顶点上的并查集让这一步保持 O(n)，一条带许多短折的折线
 * （采样弧、填充线）落到同一列上而不是阶梯状。
 *
 * 它对每个 settled 帧的每个矢量实体都要跑，所以在一万实体的图纸上不能靠分配内存过活：
 * 两点的笔画（CAD 线稿的绝大多数）不作任何缓冲直接回答，没有轴边的路径在拷贝之前就被
 * 拒绝，更长的路径复用模块级暂存数组。 */
const snapScratch = {
  colRoot: [] as number[], rowRoot: [] as number[],
  onCol: [] as boolean[], onRow: [] as boolean[],
  colSum: [] as number[], colCnt: [] as number[], rowSum: [] as number[], rowCnt: [] as number[]
};
function snapScratchSize(n: number): void {
  const s = snapScratch;
  if (s.colRoot.length >= n) return;
  s.colRoot = new Array<number>(n); s.rowRoot = new Array<number>(n);
  s.onCol = new Array<boolean>(n); s.onRow = new Array<boolean>(n);
  s.colSum = new Array<number>(n); s.colCnt = new Array<number>(n);
  s.rowSum = new Array<number>(n); s.rowCnt = new Array<number>(n);
}

export function snapAxis(pts: Pt[], closed: boolean, devW = 1, dpr = 1): Pt[] {
  const n = pts.length;
  if (n < 2) return pts;
  const edges = closed && n > 2 ? n : n - 1;
  /* 一条笔画：整条边吸附，或原样放行。 */
  if (n === 2) {
    const a = pts[0], b = pts[1];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy <= AXIS_MIN * AXIS_MIN) return pts;
    if (Math.abs(dx) < AXIS_EPS) {
      const x = snapCenter((a.x + b.x) / 2, devW, dpr);
      return [{ x, y: a.y }, { x, y: b.y }];
    }
    if (Math.abs(dy) < AXIS_EPS) {
      const y = snapCenter((a.y + b.y) / 2, devW, dpr);
      return [{ x: a.x, y }, { x: b.x, y }];
    }
    return pts;
  }
  /* 更长的路径：有没有边落在轴上？多数弧、填充线与斜轮廓没有，而只为弄清这一点就付出
   * 拷贝与暂存数组的代价曾是成本的一半。 */
  let anyAxis = false;
  for (let i = 0; i < edges; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy <= AXIS_MIN * AXIS_MIN) continue;
    if (Math.abs(dx) < AXIS_EPS || Math.abs(dy) < AXIS_EPS) { anyAxis = true; break; }
  }
  if (!anyAxis) return pts;
  snapScratchSize(n);
  const s = snapScratch;
  const { colRoot, rowRoot, onCol, onRow, colSum, colCnt, rowSum, rowCnt } = s;
  for (let i = 0; i < n; i++) { colRoot[i] = i; rowRoot[i] = i; onCol[i] = false; onRow[i] = false; }
  const out: Pt[] = new Array<Pt>(n);
  for (let i = 0; i < n; i++) out[i] = { x: pts[i].x, y: pts[i].y };
  const join = (root: number[], a: number, b: number): void => {
    const ra = axisRoot(root, a), rb = axisRoot(root, b);
    if (ra !== rb) root[ra] = rb;
  };
  let snapped = false;
  for (let i = 0; i < edges; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy <= AXIS_MIN * AXIS_MIN) continue;
    const j = (i + 1) % n;
    if (Math.abs(dx) < AXIS_EPS) { onCol[i] = onCol[j] = true; join(colRoot, i, j); snapped = true; }
    else if (Math.abs(dy) < AXIS_EPS) { onRow[i] = onRow[j] = true; join(rowRoot, i, j); snapped = true; }
  }
  if (!snapped) return pts;
  for (let i = 0; i < n; i++) { colSum[i] = 0; colCnt[i] = 0; rowSum[i] = 0; rowCnt[i] = 0; }
  for (let i = 0; i < n; i++) {
    if (onCol[i]) { const r = axisRoot(colRoot, i); colSum[r] += pts[i].x; colCnt[r]++; }
    if (onRow[i]) { const r = axisRoot(rowRoot, i); rowSum[r] += pts[i].y; rowCnt[r]++; }
  }
  for (let i = 0; i < n; i++) {
    if (onCol[i]) { const r = axisRoot(colRoot, i); out[i].x = snapCenter(colSum[r] / colCnt[r], devW, dpr); }
    if (onRow[i]) { const r = axisRoot(rowRoot, i); out[i].y = snapCenter(rowSum[r] / rowCnt[r], devW, dpr); }
  }
  return out;
}
