<script setup lang="ts">
/* 顶部菜单栏（Photoshop 式单行）：品牌 + 文件 / 编辑 / 视图 / 设置 下拉菜单，
 * 测量工具直接做成菜单栏按钮；右侧是居中的查找框、主题开关与窗口按钮。 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Check, Close, Minus, Moon, Sunny, ArrowRight } from '@element-plus/icons-vue';
import { api } from '../api/client';
import type { FontChoice } from '../api/client';
import type { MeasureMode } from '../stores/types';
import { useHostStore } from '../stores/host';
import { useUiStore } from '../stores/ui';
import { useToolStore } from '../stores/tool';
import { useMeasureStore } from '../stores/measure';
import { useViewStore } from '../stores/view';
import { useFontStore } from '../stores/font';
import { useDocStore } from '../stores/doc';
import FinderBar from './FinderBar.vue';
import { loadFile, registerFilePicker, triggerFilePicker } from '../composables/useFileOpen';
import { cmdSave, cmdPng, cmdExportPdf, cmdCloseCurrent } from '../composables/useDocCommands';
import { fitViewAndDraw, viewAt100, rotateCurrent, toggleGrid, toggleSnap } from '../composables/useViewCommands';
import { setMeasureMode, clearMeasureMarks } from '../composables/useMeasure';
import { setTextNudge } from '../composables/useTextNudge';
import { is3dOpen, arm3dMeasure, set3dMeasure, reset3dView } from '../composables/use3d';
import { applyUiThemeAnimated } from '../composables/useUiTheme';
import { applyFontChoice, loadFontChoices } from '../composables/useFonts';
import { openConvertDialog } from '../composables/useConvert';
import { openList } from '../composables/useFeedback';
import { togglePagePanel } from '../composables/usePagePanel';
import { selectAll } from '../composables/useKeyboard';
import { wheelZoomDir, setWheelZoomDir } from '../composables/usePointerTools';
import { recents, openRecent } from '../composables/useRecentFiles';
import { showPage } from '../composables/usePagedDoc';
import { toast } from '../composables/useToast';
import { useI18n } from 'vue-i18n';
import { LANGS, saveLang, type AppLang } from '../i18n';

const { t, locale } = useI18n();

/* 切换界面语言：即时生效并持久化（刷新后保持）。 */
function onLang(value: AppLang): void {
  locale.value = value;
  saveLang(value);
}

const host = useHostStore();
const ui = useUiStore();
const tool = useToolStore();
const measure = useMeasureStore();
const view = useViewStore();
const font = useFontStore();
const doc = useDocStore();

/* ---------------- 图页切换器（清除按钮右侧的 <N/M>） ----------------
 * 一张图纸带多张图页时出现；单图纸单页不显示。换页走 showPage（快照/清测量/重新取景）。 */

const pageIndex = computed(() => doc.pageIndex + 1);
const pageTotal = computed(() => doc.pages.length);

function switchPage(delta: number): void {
  showPage(doc.pageIndex + delta);
}

const pickerRef = ref<HTMLInputElement | null>(null);
const busy = computed(() => font.busy);

/* 没有打开的图纸时，依赖文档的菜单项置灰（而不是点了弹一个“没有图纸”）。 */
const hasCad = computed(() => doc.entityCount > 0);
const hasDoc = computed(() => hasCad.value || ui.docViewOpen || ui.view3dOpen || !!ui.archiveId);

onMounted(() => {
  registerFilePicker(pickerRef.value);
  void loadFontChoices();
});
onBeforeUnmount(() => { registerFilePicker(null); });

function onPickerChange(e: Event): void {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (f) void loadFile(f);
}

/* ---------------- 编辑 ---------------- */

function onResetNudge(): void {
  setTextNudge({ x: 0, y: 0 });
  toast(t('toast.nudgeReset'), 2000);
}

/* ---------------- 测量 ---------------- */

const MEASURE_3D: Record<string, '3d-distance' | '3d-diameter'> = { distance: '3d-distance', diameter: '3d-diameter' };

function onMeasure(mode: MeasureMode): void {
  /* 屏上是 3D 模型：同一组菜单项测量的是模型，而不是背后空白的图纸。 */
  if (is3dOpen()) { arm3dMeasure(mode); return; }
  set3dMeasure(null);
  setMeasureMode(mode);
}

const measureActive = (mode: MeasureMode): boolean =>
  is3dOpen()
    ? tool.measureMode3d === MEASURE_3D[mode]
    : tool.tool === 'measure' && measure.mode === mode && !tool.measureMode3d;

/* 菜单栏上的直接按钮：距离 / 直径 / 角度 / 清除（原"测量"下拉已拆出）。 */
const MEASURE_TITLE = computed<Record<MeasureMode, string>>(() => ({
  distance: t('measure.distance'),
  diameter: t('measure.diameter'),
  angle: t('measure.angle')
}));

function onMeasureClear(): void {
  clearMeasureMarks();
  toast(t('toast.measureCleared'), 2000);
}

/* ---------------- 视图 ---------------- */

function onFit(): void {
  /* 屏上有 3D 模型时，同一项改为重新取景模型 */
  if (is3dOpen()) reset3dView();
  else fitViewAndDraw();
}

/* ---------------- 帮助 ---------------- */

/** 关于页：新标签页打开 /about，不打断查看器（与接口调试页同模式）。 */
function openAbout(): void {
  window.open(`${location.origin}${location.pathname}#/about`, '_blank');
}

/* ---------------- 字体方案 ---------------- */

const strokeChoices = computed(() => font.strokeChoices);
const outlineChoices = computed(() => font.outlineChoices);

function fontLabel(value: string): string {
  if (value === 'auto') return t('menu.fontAuto');
  if (value === 'creo') return t('menu.fontCreo');
  const all: FontChoice[] = [...strokeChoices.value, ...outlineChoices.value];
  return all.find((f) => f.file === value)?.label || value;
}

function onFont(value: string): void {
  void applyFontChoice(value, fontLabel(value));
}

/* ---------------- 窗口 ---------------- */

function winCommand(action: 'minimize' | 'close'): void {
  void api.windowCommand(action).catch(() => {});
}

function onExit(): void {
  winCommand('close');
}

/* ---------------- 设置：明暗主题开关 + 操作说明弹框 ---------------- */

/* UI（Element Plus）与画布/3D 一起换主题；开关直接读画布的主题状态。 */
const darkMode = computed({
  get: () => view.bgTheme === 'dark',
  set: (v: boolean) => applyUiThemeAnimated(v ? 'dark' : 'light')
});

const opsOpen = ref(false);
/* 操作说明：固定条目只读；滚轮缩放方向可由用户选择（下拉），存 localStorage。
 * "放大"与"缩小"两行都可选，二者永远互补：改其中一个，另一个跟着取反。 */
const wheelZoomDirRef = ref<'up' | 'down'>(wheelZoomDir());
function setDir(dir: 'up' | 'down'): void {
  setWheelZoomDir(dir);
  wheelZoomDirRef.value = dir;
}
function onZoomInChange(v: string | number | boolean | undefined): void {
  setDir(v === 'down' ? 'down' : 'up');
}
function onZoomOutChange(v: string | number | boolean | undefined): void {
  /* 下拉值是"缩小"由哪个滚轮方向触发：选了它，放大自动取反方向 */
  setDir(v === 'up' ? 'down' : 'up');
}
/* 接口调试：新开一个浏览器页签进调试页（hash 路由，与宿主静态托管兼容） */
function openApiTest(): void {
  window.open(`${location.origin}${location.pathname}#/api`, '_blank');
}
const FIXED_OPS = computed(() => [
  { act: t('ops.pan'), key: t('ops.panKey') },
  { act: t('ops.rotate3d'), key: t('ops.rotate3dKey') },
  { act: t('ops.esc'), key: t('ops.escKey') },
  { act: t('ops.selectAll'), key: t('ops.selectAllKey') },
  { act: t('ops.open'), key: t('ops.openKey') }
]);
</script>

<template>
  <header class="menu-bar">
    <span class="brand">HiCAD</span>

    <el-dropdown trigger="click" :hide-on-click="true" popper-class="hicad-menu-pop" placement="bottom-start">
      <el-button text class="mb-menu">{{ t('menu.file') }}</el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item divided @click="triggerFilePicker()">
            <span class="mi-label">{{ t('menu.open') }}</span><span class="mi-key">Ctrl+O</span>
          </el-dropdown-item>
          <el-dropdown trigger="hover" placement="right-start" popper-class="hicad-menu-pop" :teleported="true">
            <span class="mi-sub" :class="{ disabled: !recents.length }">
              <span class="mi-label">{{ t('menu.recentOpen') }}</span>
              <el-icon class="mi-arrow"><ArrowRight /></el-icon>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="!recents.length" disabled>{{ t('menu.recentEmpty') }}</el-dropdown-item>
                <el-dropdown-item v-for="r in recents" :key="r.key" :title="r.name" @click="openRecent(r, loadFile)">
                  <span class="mi-label">{{ r.name }}</span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-dropdown-item @click="cmdSave()" :disabled="!hasDoc">{{ t('menu.saveHcad') }}</el-dropdown-item>
          <el-dropdown-item @click="cmdPng()" :disabled="!hasDoc">{{ t('menu.exportPng') }}</el-dropdown-item>
          <el-dropdown-item @click="cmdExportPdf()" :disabled="!hasDoc">{{ t('menu.exportPdf') }}</el-dropdown-item>
          <el-dropdown-item @click="openConvertDialog()">{{ t('menu.batchConvert') }}</el-dropdown-item>
          <el-dropdown-item divided @click="cmdCloseCurrent()" :disabled="!hasDoc">{{ t('menu.closeCurrent') }}</el-dropdown-item>
          <el-dropdown-item v-if="host.standalone && host.hasTitlebar" @click="onExit()">{{ t('menu.exitApp') }}</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <el-dropdown trigger="click" :hide-on-click="true" popper-class="hicad-menu-pop" placement="bottom-start">
      <el-button text class="mb-menu">{{ t('menu.edit') }}</el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item @click="selectAll()" :disabled="!hasCad">
            <span class="mi-label">{{ t('menu.selectAll') }}</span><span class="mi-key">Ctrl+A</span>
          </el-dropdown-item>
          <el-dropdown-item divided @click="onResetNudge()" :disabled="!hasCad">
            <span class="mi-label">{{ t('menu.resetNudge') }}</span><span class="mi-key">Alt+0</span>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <el-dropdown trigger="click" :hide-on-click="true" popper-class="hicad-menu-pop" placement="bottom-start">
      <el-button text class="mb-menu">{{ t('menu.view') }}</el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item @click="onFit()" :disabled="!hasDoc">{{ t('menu.fitWindow') }}</el-dropdown-item>
          <el-dropdown-item @click="viewAt100()" :disabled="!hasDoc">{{ t('menu.actualSize') }}</el-dropdown-item>
          <el-dropdown-item divided @click="rotateCurrent(-90)" :disabled="!hasCad">{{ t('menu.rotateCcw') }}</el-dropdown-item>
          <el-dropdown-item @click="rotateCurrent(90)" :disabled="!hasCad">{{ t('menu.rotateCw') }}</el-dropdown-item>
          <el-dropdown-item divided @click="toggleGrid()">
            <span class="mi-check"><el-icon v-if="view.grid"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.grid') }}</span>
          </el-dropdown-item>
          <el-dropdown-item @click="toggleSnap()">
            <span class="mi-check"><el-icon v-if="view.snap"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.snap') }}</span>
          </el-dropdown-item>
          <el-dropdown-item divided @click="ui.layerPanelOpen = !ui.layerPanelOpen" :disabled="!hasCad">
            <span class="mi-check"><el-icon v-if="ui.layerPanelOpen"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.layerPanel') }}</span>
          </el-dropdown-item>
          <el-dropdown-item @click="togglePagePanel()" :disabled="!hasCad">
            <span class="mi-check"><el-icon v-if="ui.pagePanelOpen"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.pageList') }}</span>
          </el-dropdown-item>
          <el-dropdown-item divided disabled class="mi-section">{{ t('menu.fontSection') }}</el-dropdown-item>
          <el-dropdown-item @click="onFont('auto')">
            <span class="mi-check"><el-icon v-if="font.fontMode === 'auto'"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.fontAuto') }}</span>
          </el-dropdown-item>
          <el-dropdown-item @click="onFont('creo')">
            <span class="mi-check"><el-icon v-if="font.fontMode === 'creo'"><Check /></el-icon></span>
            <span class="mi-label">{{ t('menu.fontCreo') }}</span>
          </el-dropdown-item>
          <el-dropdown-item v-if="strokeChoices.length" disabled class="mi-section">{{ t('menu.fontStrokeSection') }}</el-dropdown-item>
          <el-dropdown-item v-for="f in strokeChoices" :key="f.file" :disabled="busy" @click="onFont(f.file)">
            <span class="mi-check"><el-icon v-if="font.fontMode === f.file"><Check /></el-icon></span>
            <span class="mi-label">{{ f.label }}</span>
          </el-dropdown-item>
          <el-dropdown-item v-if="outlineChoices.length" disabled class="mi-section">{{ t('menu.fontSystemSection') }}</el-dropdown-item>
          <el-dropdown-item v-for="f in outlineChoices" :key="f.file" :disabled="busy" @click="onFont(f.file)">
            <span class="mi-check"><el-icon v-if="font.fontMode === f.file"><Check /></el-icon></span>
            <span class="mi-label">{{ f.label }}</span>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <el-dropdown trigger="click" :hide-on-click="true" popper-class="hicad-menu-pop" placement="bottom-start">
      <el-button text class="mb-menu">{{ t('menu.settings') }}</el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item @click="opsOpen = true">
            <span class="mi-label">{{ t('menu.opsSettings') }}</span>
          </el-dropdown-item>
          <el-dropdown trigger="hover" placement="right-start" popper-class="hicad-menu-pop" :teleported="true">
            <span class="mi-sub">
              <span class="mi-label">{{ t('menu.language') }}</span>
              <el-icon class="mi-arrow"><ArrowRight /></el-icon>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="l in LANGS" :key="l.value" @click="onLang(l.value)">
                  <span class="mi-check"><el-icon v-if="locale === l.value"><Check /></el-icon></span>
                  <span class="mi-label">{{ l.label }}</span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-dropdown-item @click="openApiTest()">
            <span class="mi-label">{{ t('menu.apiDebug') }}</span>
          </el-dropdown-item>
          <el-dropdown-item divided @click="openList()">
            <span class="mi-label">{{ t('menu.feedback') }}</span><span class="mi-key">F8</span>
          </el-dropdown-item>
          <el-dropdown-item @click="openAbout">{{ t('menu.about') }}</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <span class="mb-sep"></span>
    <button
      v-for="m in (['distance', 'diameter', 'angle'] as MeasureMode[])"
      :key="m"
      class="mb-menu tool-btn"
      :class="{ active: measureActive(m) }"
      :disabled="!hasDoc"
      :title="MEASURE_TITLE[m]"
      @click="onMeasure(m)"
    >{{ MEASURE_TITLE[m] }}</button>
    <button class="mb-menu tool-btn" :disabled="!hasDoc || measure.marksCount === 0" :title="measure.marksCount ? t('measure.clearTip') : t('measure.clearIdle')" @click="onMeasureClear()">{{ t('measure.clear') }}</button>

    <!-- 多图页切换器：一张图纸有多张图页时出现（<1/N> 翻图页，单图纸不显示）。 -->
    <template v-if="pageTotal > 1">
      <button class="mb-menu pager-btn" :disabled="pageIndex <= 1" :title="t('pager.prev')" @click="switchPage(-1)">‹</button>
      <span class="pager-label" :title="doc.pages[doc.pageIndex]?.name || t('pager.sheet', { index: pageIndex })">{{ pageIndex }} / {{ pageTotal }}</span>
      <button class="mb-menu pager-btn" :disabled="pageIndex >= pageTotal" :title="t('pager.next')" @click="switchPage(1)">›</button>
    </template>

    <el-dialog v-model="opsOpen" :title="t('ops.title')" width="460px" append-to-body>
      <div class="ops-hint">{{ t('ops.hint') }}</div>
      <div class="ops-row">
        <span class="ops-act">{{ t('ops.zoomIn') }}</span>
        <el-select :model-value="wheelZoomDirRef" size="small" style="width: 128px" @change="onZoomInChange">
          <el-option value="up" :label="t('ops.wheelUp')" />
          <el-option value="down" :label="t('ops.wheelDown')" />
        </el-select>
      </div>
      <div class="ops-row">
        <span class="ops-act">{{ t('ops.zoomOut') }}</span>
        <el-select
          :model-value="wheelZoomDirRef === 'down' ? 'up' : 'down'"
          size="small"
          style="width: 128px"
          @change="onZoomOutChange"
        >
          <el-option value="up" :label="t('ops.wheelUp')" />
          <el-option value="down" :label="t('ops.wheelDown')" />
        </el-select>
      </div>
      <div v-for="row in FIXED_OPS" :key="row.act" class="ops-row">
        <span class="ops-act">{{ row.act }}</span>
        <span class="ops-key">{{ row.key }}</span>
      </div>
      <template #footer>
        <el-button type="primary" @click="opsOpen = false">{{ t('ops.done') }}</el-button>
      </template>
    </el-dialog>

    <span class="mb-spacer"></span>

    <div class="mb-center">
      <FinderBar />
    </div>

    <el-tooltip :content="t('chrome.themeTip')" placement="bottom">
      <el-switch
        v-model="darkMode"
        class="theme-toggler"
        inline-prompt
        :active-icon="Moon"
        :inactive-icon="Sunny"
        aria-label="toggle dark mode"
      />
    </el-tooltip>

    <span v-if="host.standalone && host.hasTitlebar" class="win-btns">
      <el-button link class="win-btn" :title="t('chrome.minimize')" @click="winCommand('minimize')">
        <el-icon><Minus /></el-icon>
      </el-button>
      <el-button link class="win-btn close" :title="t('chrome.closeWindow')" @click="winCommand('close')">
        <el-icon><Close /></el-icon>
      </el-button>
    </span>

    <input ref="pickerRef" type="file" class="mb-picker" @change="onPickerChange" />
  </header>
</template>

<style scoped>
.menu-bar {
  position: relative;
  display: flex; align-items: center; gap: 2px;
  height: 42px; padding: 0 10px;
  background: var(--el-bg-color); border-bottom: 1px solid var(--el-border-color-light);
  flex: none; min-width: 0;
}
.brand {
  font-size: 14px; font-weight: 600; color: var(--el-text-color-secondary); letter-spacing: .5px;
  margin: 0 12px 0 2px; user-select: none; white-space: nowrap;
}
.mb-menu {
  height: 32px; padding: 0 12px; border: 0; border-radius: 4px;
  background: transparent; color: var(--el-text-color-regular); font-size: 13px; white-space: nowrap;
}
.mb-menu:hover { background: var(--el-fill-color-light); color: var(--el-text-color-primary); }
.mb-menu.tool-btn { margin-left: 4px; }
.mb-menu.tool-btn:disabled { cursor: not-allowed; opacity: .45; background: transparent; color: var(--el-text-color-regular); }
.mb-menu.tool-btn.active { background: var(--el-color-primary-light-9); color: var(--el-color-primary); font-weight: 600; }
/* 多图页切换器：< 1/N >，居中窄按钮 + 灰色读数 */
.mb-menu.pager-btn {
  margin-left: 0; padding: 0 8px; min-width: 28px;
  font-size: 15px; line-height: 1;
}
.pager-label {
  font-size: 12px; color: var(--el-text-color-secondary);
  padding: 0 2px; user-select: none; white-space: nowrap; max-width: 160px;
  overflow: hidden; text-overflow: ellipsis;
}
/* 菜单与工具按钮之间的细分隔线 */
.mb-sep { width: 1px; height: 18px; margin: 0 4px; background: var(--el-border-color); flex: none; }
.mb-spacer { flex: 1; min-width: 12px; }
/* 查找框真正居中于菜单栏（不随左右内容宽度漂移）。 */
.mb-center {
  position: absolute; left: 50%; top: 50%;
  transform: translate(-50%, -50%);
  display: flex; align-items: center;
  max-width: 46vw; min-width: 0;
}
/* 窗口变窄时收窄查找框，避免压到左侧菜单。 */
@media (max-width: 980px) {
  .mb-center { max-width: 40vw; }
  .mb-center :deep(.finder-input) { width: 140px; }
}
.win-btns { display: flex; align-items: center; gap: 2px; margin-left: 6px; flex: none; }
.win-btn {
  width: 34px; height: 32px; padding: 0; border: 0; border-radius: 4px;
  background: transparent; color: var(--el-text-color-regular); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
}
.win-btn:hover { background: var(--el-fill-color-light); color: var(--el-text-color-primary); }
.win-btn.close:hover { background: var(--el-color-danger); color: var(--el-color-white); }
/* 明暗主题开关：内联图标（月/日），与窗口按钮同高，直接放菜单栏右侧。 */
.theme-toggler { margin: 0 4px; }
.theme-toggler.el-switch { height: 32px; }
.mb-picker { display: none; }
</style>

<style>
/* 下拉菜单 teleport 到 body：这里只补布局（勾选列 / 快捷键列 / 滚动），
 * 背景、边框、阴影、hover、禁用色全部由 Element Plus 深色主题的 CSS 变量提供。 */
.hicad-menu-pop { padding: 4px; }
.hicad-menu-pop .el-dropdown-menu {
  padding: 2px; max-height: min(72vh, 560px); overflow-y: auto;
}
.hicad-menu-pop .el-dropdown-menu__item {
  display: flex; align-items: center; gap: 6px;
  height: 28px; line-height: 28px; padding: 0 10px; border-radius: 4px;
  font-size: 12px;
}
.hicad-menu-pop .mi-check {
  width: 14px; flex: none; display: inline-flex; align-items: center; justify-content: center;
  color: var(--el-color-primary); font-size: 13px;
}
.hicad-menu-pop .mi-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hicad-menu-pop .mi-key { margin-left: 24px; color: var(--el-text-color-secondary); font-size: 11px; flex: none; }
.hicad-menu-pop .mi-section { height: 24px; line-height: 24px; font-size: 11px; letter-spacing: .3px; }
/* "最近打开"二级子菜单的触发项：与普通菜单项同款布局，右侧箭头指示展开 */
.hicad-menu-pop .mi-sub {
  display: flex; align-items: center; gap: 6px;
  height: 28px; line-height: 28px; padding: 0 10px; border-radius: 4px;
  font-size: 12px; color: var(--el-text-color-regular); cursor: pointer;
  min-width: 120px;
}
.hicad-menu-pop .mi-sub:hover { background: var(--el-fill-color-light); color: var(--el-text-color-primary); }
.hicad-menu-pop .mi-sub.disabled { color: var(--el-text-color-disabled); cursor: not-allowed; }
.hicad-menu-pop .mi-sub .mi-arrow { margin-left: auto; font-size: 12px; color: var(--el-text-color-secondary); }
/* 操作说明弹框：行布局与提示（两端对齐：操作在左，方式在右） */
.ops-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 34px; padding: 0 4px; min-width: 0; }
.ops-row:hover { background: var(--el-fill-color-light); border-radius: 4px; }
.ops-act { color: var(--el-text-color-primary); font-size: 12px; white-space: nowrap; }
.ops-key { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--el-text-color-secondary); font-size: 12px; text-align: right; }
.ops-hint { margin-bottom: 8px; font-size: 12px; color: var(--el-text-color-secondary); }
</style>

