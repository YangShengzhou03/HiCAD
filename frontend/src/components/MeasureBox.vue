<script setup lang="ts">
/* 测量结果框：Element Plus 的 el-card + el-descriptions。
 * 2D 显示标题 + 行；3D 面板开着时显示 3D 测量的那一行文字。 */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useMeasureStore } from '../stores/measure';
import { useUiStore } from '../stores/ui';

const { t } = useI18n();
const measure = useMeasureStore();
const ui = useUiStore();

const is3d = computed(() => ui.view3dOpen && !!measure.info3d);
const visible = computed(() => is3d.value || !!measure.info);
const title = computed(() => (is3d.value ? t('measure.title3d') : measure.info?.title || t('measure.defaultTitle')));
const rows = computed(() => (is3d.value ? [] : measure.info?.rows || []));
</script>

<template>
  <el-card v-if="visible" class="measure-box" shadow="never" :body-style="{ padding: '8px 10px' }">
    <el-descriptions :column="1" :title="title">
      <el-descriptions-item v-if="is3d">{{ measure.info3d }}</el-descriptions-item>
      <el-descriptions-item v-for="[k, v] in rows" :key="k" :label="k">{{ v }}</el-descriptions-item>
    </el-descriptions>
  </el-card>
</template>

<style scoped>
.measure-box {
  position: absolute; right: 12px; top: 12px; z-index: 12;
  width: max-content; min-width: 190px; max-width: 320px;
  pointer-events: none;
}
.measure-box :deep(.el-descriptions__title) { font-size: 12px; color: var(--el-color-warning); }
.measure-box :deep(.el-descriptions__body) { background: transparent; }
.measure-box :deep(.el-descriptions__label),
.measure-box :deep(.el-descriptions__content) { font-size: 12px; }
</style>
