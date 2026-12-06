<script setup lang="ts">
/* 图层面板（app.ts renderLayers 的声明式渲染面）：
 * 每层一行：颜色块、名字、实体数、显隐眼睛。点行切换当前层（只读查看器里主要是
 * 视觉反馈），点眼睛翻转可见性 —— 墨色随图层可见性变化，基底要重画。 */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { engine } from '../composables/instance';
import { useDocStore } from '../stores/doc';
import { useUiStore } from '../stores/ui';
import { publishDocState } from '../composables/usePagedDoc';
import { requestDraw } from '../composables/useTool';

const { t } = useI18n();

const doc = useDocStore();
const ui = useUiStore();

const rows = computed(() => doc.layers);

function setVisible(name: string, visible: boolean): void {
  const l = engine.doc.layers.find((x) => x.name === name);
  if (!l) return;
  l.visible = visible;
  engine.doc.dirty = true;
  engine.bumpBase();
  publishDocState();
  requestDraw();
}

function onVisibleChange(name: string, value: string | number | boolean): void {
  setVisible(name, Boolean(value));
}

function pickLayer(name: string): void {
  engine.doc.currentLayer = name;
  engine.setSelection([]);
  publishDocState();
  requestDraw();
}
</script>

<template>
  <aside v-if="ui.layerPanelOpen" class="layer-panel">
    <div class="lp-head">
      <span class="lp-title">{{ t('layer.title') }}</span>
      <span class="lp-cur">{{ t('layer.current', { name: doc.currentLayer }) }}</span>
    </div>
    <div class="lp-body">
      <div
        v-for="l in rows"
        :key="l.name"
        class="layer-row"
        :class="{ current: l.name === doc.currentLayer, off: !l.visible }"
        :title="l.name"
        @click="pickLayer(l.name)"
      >
        <span class="sw" :style="{ background: l.color }"></span>
        <span class="nm">{{ l.name }}</span>
        <span class="ct">{{ l.count }}</span>
        <el-switch
          :model-value="l.visible"
          :title="l.visible ? t('layer.hide') : t('layer.show')"
          @click.stop
          @change="onVisibleChange(l.name, $event)"
        />
      </div>
      <div v-if="!rows.length" class="lp-empty">{{ t('layer.empty') }}</div>
    </div>
  </aside>
</template>

<style scoped>
.layer-panel {
  position: absolute; left: 0; top: 0; bottom: 0; width: 216px; z-index: 10;
  background: var(--el-bg-color-overlay); border-right: 1px solid var(--el-border-color-light);
  display: flex; flex-direction: column;
}
.lp-head {
  display: flex; align-items: center; justify-content: space-between;
  height: 34px; padding: 0 10px; border-bottom: 1px solid var(--el-border-color-light); flex: none;
}
.lp-title { font-size: 12px; color: var(--el-text-color-primary); font-weight: 600; }
.lp-cur { font-size: 11px; color: var(--el-text-color-placeholder); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lp-body { flex: 1; overflow-y: auto; padding: 4px 0; }
.layer-row {
  display: flex; align-items: center; gap: 8px;
  height: 32px; padding: 0 10px; cursor: pointer; font-size: 12px; color: var(--el-text-color-primary);
}
.layer-row:hover { background: var(--el-fill-color-light); }
.layer-row.current { background: var(--el-fill-color-light); box-shadow: inset 2px 0 0 var(--el-color-primary); }
.layer-row.off .nm { color: var(--el-text-color-placeholder); text-decoration: line-through; }
.sw { width: 12px; height: 12px; border-radius: 2px; border: 1px solid var(--el-border-color-darker); flex: none; }
.nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct { color: var(--el-text-color-placeholder); font-size: 11px; flex: none; }
.lp-empty { padding: 16px 10px; color: var(--el-text-color-placeholder); font-size: 12px; text-align: center; }
</style>
