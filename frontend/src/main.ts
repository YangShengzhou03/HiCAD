/* 启动编排（app.ts boot() 642-777 的 Vue 装配）：
 * mount → 引擎 attach（CanvasStage 的 onMounted）→ markBooted → 参数装配
 * （?font / ?nosnap / ?debug / ?probe / ?embed / ?standalone / ?taskbar）
 * → opener host → 调试面 → 反馈注入口 → 启动文件（会话恢复 / ?file=）
 * → 嵌入消息 → 宿主桥（心跳/构建重载/待打开文件/任务栏）。 */

import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import App from './App.vue';
import { router } from './router';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import './styles/global.css';

import { urlParams, engine } from './composables/instance';
import { markBooted, setFeedbackApi } from './core/debug';
import { startHost } from './core/host';
import { installOpenerHost, loadStartupFile, openPendingItem } from './composables/useFileOpen';
import { applyFontParam } from './composables/useFonts';
import { loadDefaultTextNudge } from './composables/useTextNudge';
import { restorePagePanelPinned } from './composables/usePagePanel';
import { setupDebug } from './composables/useDebugHost';
import { initEmbed } from './composables/useEmbed';
import { setTool } from './composables/useTool';
import { sizeCanvasNow } from './composables/useCanvasEngine';
import { toast } from './composables/useToast';
import i18n from './i18n';
import { useDocStore } from './stores/doc';
import { useHostStore } from './stores/host';
import { initUiTheme } from './composables/useUiTheme';

async function boot(): Promise<void> {
  const app = createApp(App);
  app.use(createPinia());
  app.use(router);
  app.use(i18n);
  /* Element Plus 全量注册：所有 el-* 组件与样式一次引入，不再依赖按需导入插件。 */
  app.use(ElementPlus);
  /* 等首屏路由落定再上屏，避免空白帧；查看器页面本身是同步组件，代价可忽略。 */
  await router.isReady();
  initUiTheme();
  app.mount('#app');
  /* CanvasStage 的 onMounted 已把引擎 attach 到 canvas；此刻视图命令可用。 */
  await nextTick();

  /* 解除 index.html 看门狗的武装：此后的白窗是绘制问题，不是脚本没到。 */
  markBooted();

  /* 接口调试页（#/api）不装配查看器：它没有画布与图纸，也不该有心跳 ——
   * startHost 的 ping 会让 launcher 一直认为有活着的窗口、永不退场。 */
  if (router.currentRoute.value.name === 'api') return;

  /* URL 契约（README 9.1）：应用窗口 / 无框标题 / 嵌入页。 */
  const host = useHostStore();
  host.standalone = urlParams.get('standalone') === '1';
  host.hasTitlebar = urlParams.get('taskbar') !== '1';
  host.embed = urlParams.get('embed') === '1';

  /* CAD 图纸一律深色开场（引擎默认）；?font= 预选第一次转换请求的字体方案；
   * 全局文字偏移的默认值与图页面板的钉住习惯各自归位。 */
  applyFontParam();
  loadDefaultTextNudge();
  restorePagePanelPinned();

  /* opener 的宿主回调（toast/上屏/分页/覆盖层/3D 占位），然后工具初值与首帧。 */
  installOpenerHost();
  setTool('select');
  engine.fitView();
  engine.requestDraw();

  /* 调试面：?debug=1 挂 HiCADDebug（?probe=1 的探测在安装时自动运行）。 */
  if (urlParams.get('debug') === '1') setupDebug();

  /* 反馈模块的注入口（P5 接入 feedback.ts 时替换为 feedbackProbeApi() 的产物）。 */
  setFeedbackApi(null);

  /* 启动文件：只认 ?file= / 嵌入参数，刷新后从空白开始（不自动重开上次图纸）。 */
  loadStartupFile();

  /* 嵌入页消息（?embed=1）：hicad:load / fit / getDoc / setTool 与 window.HiCAD。 */
  initEmbed();

  /* 宿主桥：心跳与构建重载、待打开文件的轮询、任务栏条带。 */
  startHost({
    standalone: host.standalone,
    isDirty: () => useDocStore().dirty,
    toast: (msg, ms) => toast(msg, ms),
    onVisible: () => sizeCanvasNow(),
    onPendingOpen: (item) => { void openPendingItem(item); }
  });
}

void boot();
