<script setup lang="ts">
/* 3D 模型面板（src/web/view3d.ts 的宿主）：面板出现时把 canvas 注册给 use3d，
 * 场景/相机/交互/测量全部在 composable 里；这里只提供画布与信息行。 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useUiStore } from '../stores/ui';
import { useViewStore } from '../stores/view';
import { bind3dCanvas, unbind3dCanvas } from '../composables/use3d';

const { t } = useI18n();
const ui = useUiStore();
const view = useViewStore();
const canvasRef = ref<HTMLCanvasElement | null>(null);

onMounted(() => {
  if (canvasRef.value) bind3dCanvas(canvasRef.value);
});
onBeforeUnmount(() => { unbind3dCanvas(); });
</script>

<template>
  <div v-if="ui.view3dOpen" class="view3d" :class="{ dark: view.bgTheme === 'dark' }">
    <canvas ref="canvasRef" class="v3d-canvas"></canvas>
    <div v-if="ui.v3dInfo" class="v3d-info">{{ ui.v3dInfo }}</div>
    <div class="v3d-tip">{{ t('three.tip') }}</div>
  </div>
</template>

<style scoped>
.view3d {
  position: absolute; inset: 0; z-index: 15;
  background: #f4f6f9;
}
.view3d.dark { background: #0a111b; }
.v3d-canvas { width: 100%; height: 100%; display: block; outline: none; touch-action: none; }
.v3d-info {
  position: absolute; left: 12px; bottom: 12px; max-width: 60vw;
  padding: 5px 10px; border-radius: 4px;
  background: rgba(20, 26, 36, .92); border: 1px solid var(--el-border-color-darker);
  color: var(--el-color-primary); font-size: 12px; pointer-events: none;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.v3d-tip {
  position: absolute; right: 12px; bottom: 12px;
  padding: 5px 10px; border-radius: 4px;
  background: rgba(20, 26, 36, .92); border: 1px solid var(--el-border-color-darker);
  color: var(--el-text-color-placeholder); font-size: 11px; pointer-events: none;
}
</style>
