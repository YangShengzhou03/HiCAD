/* HiCADDebug / probe-report / HiCADFeedback 的全局兼容面（app.ts 118-134, 669-757）。
 * tools/*.mjs 依赖的形状逐字保留：HiCADDebug.state/stats/draw/fitView/loadFile/probe、
 * HiCADFeedback、__hicadBooted、__probeDone。
 * 本模块允许挂 window 全局；Vue 侧经 installDebug() 注入引用（避免直接 import vue）。 */

import { api } from '../api/client';
import type { DocData } from '@shared/core';

export interface DebugHost {
  /** URL 参数（?probe-file= / ?probe-page= / ?probe-report= / ?probe=）。 */
  param(name: string): string | null;
  /** 引擎与 store 的 live 状态（旧代码直接挂 state 引用）。 */
  state(): unknown;
  stats(): unknown;
  draw(): void;
  fitView(): void;
  sizeCanvas(): void;
  loadDoc(data: DocData, name?: string): void;
  loadFile(file: File): Promise<void>;
  showPage(index: number): void;
  bench(times?: number): number[];
  /** 分页文档（beginPagedDoc）：不持有每张图页的图页列表。 */
  loadPages(meta: unknown, name: string, pages: unknown[][], token?: string): void;
  /** /api/probe-report 的请求体（页码、视图、前几个文字 run）。 */
  probeBody(): Promise<Record<string, unknown>> | Record<string, unknown>;
  toast(msg: string, ms?: number): void;
}

/* ---------------- probe-report ----------------
 * ?probe-report=1（配合 ?probe-file=）：观察器落定后把正在显示的内容写进宿主日志 ——
 * 无调试连接的 headless 检查就这样读取状态。 */
export async function reportProbe(host: DebugHost): Promise<void> {
  await new Promise((r) => window.setTimeout(r, 1500));
  try {
    const body = await host.probeBody();
    await api.probeReport(body);
  } catch { /* 这份报告只是诊断 */ }
}

/* ---------------- 启动标记 ---------------- */

/** 解除 index.html 里看门狗的武装：此后白窗是绘制问题，不是脚本没到。 */
export function markBooted(): void {
  (window as unknown as { __hicadBooted?: boolean }).__hicadBooted = true;
}

export function markProbeDone(): void {
  (window as unknown as { __probeDone?: boolean }).__probeDone = true;
}

/* 反馈模块（后续阶段）经此处安装它的探测 API。 */
export function setFeedbackApi(apiFace: unknown): void {
  (window as unknown as { HiCADFeedback?: unknown }).HiCADFeedback = apiFace;
}

/** ?debug=1：把 live 状态交给 tools/ 里经 CDP 驱动本页的工具 —— 它们需要知道渲染器
 * 正在看什么（实体数、视图、耗时），以便把手势对照帧预算评判而不是盯着截图猜。 */
export function installDebug(host: DebugHost): void {
  (window as unknown as { HiCADDebug?: unknown }).HiCADDebug = {
    get state() { return host.state(); },
    draw: () => host.draw(),
    fitView: () => host.fitView(),
    sizeCanvas: () => host.sizeCanvas(),
    /* 宿主转换的文档（/api/convert/:kind 的返回）：让工具检查多页文档（图页列表、翻页）
     * 而无需一次转换往返 */
    loadDoc: (data: DocData, name?: string): void => host.loadDoc(data, name),
    /* 用户走的文件路径：把文件丢进来，页面检测并转换它 */
    loadFile: (file: File): Promise<void> => host.loadFile(file),
    showPage: (index: number): void => host.showPage(index),
    /* settled 帧的可重复测量（tools/render-probe.mjs）：一帧太吵，同一视图五帧不算。
     * 先丢缓存画面，量的是真实渲染而不是 blit。 */
    bench: (times = 5): number[] => host.bench(times),
    /* ?probe-file=<url>&probe-page=<n>：打开宿主服务的文件，然后显示那张图 —— 没有对话框
     * 可驱动时，drop-in 测试需要的就是这个（tools/probe-*.mjs） */
    probe: (): void => {
      const probeUrl = host.param('probe-file');
      if (!probeUrl) return;
      void (async () => {
        const res = await fetch(probeUrl, { cache: 'no-store' });
        const buf = await res.arrayBuffer();
        const file = new File([buf], decodeURIComponent(probeUrl.split('/').pop() || 'probe.bin'));
        await host.loadFile(file);
        const wanted = Number(host.param('probe-page')) || 1;
        if (wanted > 1) host.showPage(wanted - 1);
        markProbeDone();
        if (host.param('probe-report') === '1') await reportProbe(host);
      })().catch((err: unknown) => host.toast(err instanceof Error ? err.message : String(err), 8000));
    },
    /* 分页文档（beginPagedDoc）：不持有每张图页的图页列表 */
    loadPages: (meta: unknown, name: string, pages: unknown[][], token?: string): void => {
      host.loadPages(meta, name, pages, token);
    },
    stats: () => host.stats()
  };
  /* ?probe-file=... 在观察器就绪后运行（测试打开宿主服务的文件） */
  if (host.param('probe') === '1') {
    const dbg = (window as unknown as { HiCADDebug?: { probe?: () => void } }).HiCADDebug;
    dbg?.probe?.();
  }
}
