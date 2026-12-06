<script setup lang="ts">
/* 图页面板（app.ts pagePanel/renderPagePanel/pagePanelKey）：
 * 图纸集按图页名导航；过滤框（序号或名字）、↑↓ 走行、回车打开；钉住状态是习惯，
 * 存 localStorage（usePagePanel）。未钉住时是指针离开即收起的飞出层。 */
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Close, Search, Star, StarFilled } from '@element-plus/icons-vue';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import {
  currentPageRows, currentRowIndex, panelHovered,
  setPagePanel, setPagePanelPinned, filterPageRows
} from '../composables/usePagePanel';
import { goDocPage } from '../composables/useDocView';
import { showPage } from '../composables/usePagedDoc';

const { t } = useI18n();

const ui = useUiStore();
const doc = useDocStore();

const filter = ref('');
const hoverRow = ref(-1);
const listEl = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);

const rows = computed(() => currentPageRows());
const shown = computed(() => filterPageRows(rows.value, filter.value));
const current = computed(() => currentRowIndex());

watch(() => ui.pagePanelOpen, async (open) => {
  if (!open) return;
  filter.value = '';
  hoverRow.value = -1;
  /* 图纸集第一次打开：从屏上的图页开始 */
  await nextTick();
  const body = bodyEl.value;
  const active = listEl.value?.querySelector('.page-row.active') as HTMLElement | null;
  if (active && body) body.scrollTop = Math.max(0, active.offsetTop - body.clientHeight / 2);
  /* 聚焦过滤框，除非指针只是路过 */
  if (!panelHovered.value) focusFilter();
});

function focusFilter(): void {
  const el = bodyEl.value?.querySelector<HTMLInputElement>('.pp-filter');
  el?.focus();
}

function onEnterCard(): void { panelHovered.value = true; }
function onLeaveCard(): void {
  panelHovered.value = false;
  if (!ui.pagePanelPinned) setPagePanel(false);
}

function openRow(index: number): void {
  doc.docPage = index + 1;
  if (!goDocPage(0)) showPage(index);
}

function rowLabel(r: { index: number; name: string }): string {
  const no = String(r.index + 1).padStart(2, '0');
  /* 图纸集按自己的顺序给图页编号：图页名已以该序号开头时（"01 Cover Sheet"），
   * 隐藏列表的顺序号 */
  return r.name.trim().startsWith(no) ? '' : no;
}

/* ↑ ↓ 在结果间移动，回车打开高亮行 */
function onFilterKey(e: Event | KeyboardEvent): void {
  if (!(e instanceof KeyboardEvent)) return;
  if (e.key === 'Escape') { setPagePanel(false); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
  if (!shown.value.length) return;
  e.preventDefault();
  let at = hoverRow.value;
  if (e.key === 'ArrowDown') at = Math.min(shown.value.length - 1, at + 1);
  if (e.key === 'ArrowUp') at = at <= 0 ? 0 : at - 1;
  hoverRow.value = at;
  if (e.key === 'Enter') { openRow(shown.value[at].index); return; }
  awaitScroll(at);
}

async function awaitScroll(at: number): Promise<void> {
  await nextTick();
  listEl.value?.querySelectorAll('[data-page-index]')[at]?.scrollIntoView({ block: 'nearest' });
}
</script>

<template>
  <div
    v-if="ui.pagePanelOpen"
    class="page-panel"
    :class="{ pinned: ui.pagePanelPinned }"
    @mouseenter="onEnterCard"
    @mouseleave="onLeaveCard"
  >
    <div class="pp-head">
      <el-input
        v-model="filter"
        class="pp-filter"
        :placeholder="t('page.filter')"
        :prefix-icon="Search"
        @keydown="onFilterKey"
      />
      <el-button
        link
        :title="ui.pagePanelPinned ? t('page.pinOn') : t('page.pinOff')"
        @click="setPagePanelPinned(!ui.pagePanelPinned)"
      >
        <el-icon><StarFilled v-if="ui.pagePanelPinned" /><Star v-else /></el-icon>
      </el-button>
      <el-button link :title="t('page.close')" @click="setPagePanel(false)">
        <el-icon><Close /></el-icon>
      </el-button>
    </div>
    <div ref="bodyEl" class="pp-body">
      <div ref="listEl" class="pp-list">
        <template v-if="rows.length">
          <div v-if="filter.trim()" class="pp-count">{{ shown.length }} / {{ rows.length }}</div>
          <div
            v-for="r in shown"
            :key="r.index"
            class="page-row"
            :class="{ active: r.index === current, hover: hoverRow === r.index }"
            :data-page-index="r.index"
            :title="r.name"
            @click="openRow(r.index)"
            @mouseenter="hoverRow = r.index"
          >
            <span v-if="rowLabel(r)" class="page-no">{{ rowLabel(r) }}</span>
            <span class="page-name">{{ r.name }}</span>
          </div>
          <div v-if="!shown.length" class="page-row empty-row">{{ t('page.noMatch') }}</div>
        </template>
        <div v-else class="page-row empty-row">{{ t('page.single') }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page-panel {
  position: absolute; left: 0; top: 0; bottom: 0; width: 236px; z-index: 11;
  background: var(--el-bg-color-overlay); border-right: 1px solid var(--el-border-color-light);
  display: flex; flex-direction: column;
  box-shadow: 4px 0 16px rgba(0, 0, 0, .25);
}
.pp-head {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 10px; border-bottom: 1px solid var(--el-border-color-light); flex: none;
}
.pp-filter { flex: 1; min-width: 0; }
.pp-body { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
.pp-list { flex: 1; overflow-y: auto; padding: 4px 0; }
.pp-count { padding: 2px 12px; font-size: 11px; color: var(--el-text-color-placeholder); }
.page-row {
  display: flex; align-items: center; gap: 8px;
  height: 26px; padding: 0 12px; cursor: pointer; font-size: 12px; color: var(--el-text-color-primary);
}
.page-row:hover, .page-row.hover { background: var(--el-fill-color-light); }
.page-row.active { background: var(--el-fill-color-light); box-shadow: inset 2px 0 0 var(--el-color-primary); }
.page-no { color: var(--el-text-color-placeholder); font-size: 11px; flex: none; width: 20px; }
.page-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty-row { color: var(--el-text-color-placeholder); cursor: default; }
</style>
