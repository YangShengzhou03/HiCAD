/* 宿主桥：心跳、ping、构建重载、clientId、任务栏条带、postToHost 与 /api/close 信标。
 * 自 app.ts 494-582 段移植；行为逐字保留（间隔、端点、消息形状）。 */

import { api } from '../api/client';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/** 每窗口一个 id，跨重载保持（sessionStorage）。只有没有窗口再 ping 时宿主才停，所以
 * 关掉两个 HiCAD 窗口之一不再杀掉另一个窗口还在用的服务器。 */
export function getClientId(): string {
  try {
    const key = 'hicad.client';
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch { return ''; }
}

/** 向嵌入页（launcher 的 iframe 父窗口）发消息。 */
export function postToHost(type: string, payload: Record<string, unknown> = {}): void {
  try { parent.postMessage({ type, ...payload }, '*'); } catch { /* ignore */ }
}

export interface HostOptions {
  /** 本页是应用窗口（?standalone=1）：带标题栏按钮，也是唯一可以请求宿主退出的页面。 */
  standalone: boolean;
  /** 当前图纸是否有未保存修改（重建重载会丢掉它，所以改为提示）。 */
  isDirty: () => boolean;
  toast: (msg: string, ms?: number) => void;
  /** 从最小化恢复：窗口可能被 OS 改过尺寸（Aero Snap、换了显示器）。 */
  onVisible: () => void;
  /** 启动器转交的待打开文件（Explorer 里双击另一张图纸）。 */
  onPendingOpen: (item: { url?: string; name?: string; pdf?: string }) => void;
}

export interface HostBridge { stop(): void; isReloading(): boolean }

/** 已有窗口不得继续跑一份早已重建的脚本：服务器给每个文件盖上 mtime 戳，比本页新的
 * 戳就意味着"该重载了"。 */
export function startHost(opts: HostOptions): HostBridge {
  const clientId = getClientId();
  const pageLoadedAt = Math.round(performance.timeOrigin || Date.now());
  let buildReloading = false;
  let buildNoticeShown = false;
  const timers: number[] = [];

  function checkBuild(build: number): void {
    if (!build || buildReloading) return;
    if (build <= pageLoadedAt + 1500) return;
    /* 重载会丢掉编辑过的图纸：问一次，然后交给用户。 */
    if (opts.isDirty()) {
      if (!buildNoticeShown) { buildNoticeShown = true; opts.toast(t('host.updatedDirty'), 8000); }
      return;
    }
    buildReloading = true;
    opts.toast(t('host.updatedReloading'), 4000);
    window.setTimeout(() => location.reload(), 500);
  }

  function ping(): void {
    if (quitting) return;
    void api.ping(clientId)
      .then((payload) => { if (payload?.build) checkBuild(Number(payload.build)); })
      .catch(() => {});
  }
  let quitting = false;
  ping();
  timers.push(window.setInterval(ping, 3000));

  const close = (): void => {
    if (buildReloading) return;
    /* 只有应用窗口可以结束宿主。另一个浏览器里的页面（书签 URL、第二份拷贝）绝不能
     * 关掉用户正在工作的程序 —— 那个页面只在用户关闭它时离开。 */
    if (!opts.standalone) return;
    try { navigator.sendBeacon(`/api/close?sid=${encodeURIComponent(clientId)}`); } catch { /* ignore */ }
  };
  window.addEventListener('pagehide', close);
  window.addEventListener('beforeunload', close);

  /* 从最小化回来：按窗口现在的尺寸重新栅格化。 */
  document.addEventListener('visibilitychange', onVisibility);

  function onVisibility(): void {
    if (document.visibilityState === 'hidden') return;
    opts.onVisible();
  }

  /* Explorer 里双击另一张图纸经启动器转交本窗口；在这里接住，而不是开第二个窗口。 */
  timers.push(window.setInterval(() => {
    void api.openPending()
      .then((item) => {
        if (!item || !item.url) return;
        opts.onPendingOpen(item);
      })
      .catch(() => {});
  }, 1200));

  /* Windows 任务栏的条带。kiosk 窗口与屏幕（连任务栏）一样大，无法缩回工作区，所以
   * 页面把自己的条让出那条带。任务栏可以自动隐藏、换边或在应用运行时重启，因此条带
   * 经宿主再次测量。有框窗口自己停在工作区，无需预留。 */
  if (opts.standalone) {
    /* "covers,left,top,right,bottom"：窗口确实盖住任务栏条带；"0,..."：停在工作区
     * （吸附、还原、自动隐藏的任务栏），预留随之撤掉。 */
    const stripLog: Array<{ at: number; status: number; strip: string }> = [];
    (window as unknown as { HiCADStrip?: unknown }).HiCADStrip = stripLog;
    const syncInset = (): void => {
      void api.taskbarStrip()
        .then((data) => {
          const next = data && typeof data.strip === 'string' ? data.strip : '';
          stripLog.push({ at: Date.now(), status: next ? 200 : 200, strip: next });
          if (stripLog.length > 20) stripLog.shift();
          void next; /* 条带预留由 Vue 布局层消费（setInset 在旧页是空操作） */
        })
        .catch(() => {});
    };
    syncInset();
    timers.push(window.setInterval(syncInset, 5000));
    window.addEventListener('pagehide', () => {
      for (const t of timers) window.clearInterval(t);
    });
  }

  return {
    stop(): void {
      quitting = true;
      for (const t of timers) window.clearInterval(t);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('beforeunload', close);
      document.removeEventListener('visibilitychange', onVisibility);
    },
    isReloading: () => buildReloading
  };
}
