<script setup lang="ts">
/* 画布舞台：挂 canvas、绑定引擎与指针交互；提示条、空状态与拖放遮罩在这里显示。 */
import { computed, ref } from 'vue';
import { useCanvasEngine } from '../composables/useCanvasEngine';
import { usePointerTools } from '../composables/usePointerTools';
import { triggerFilePicker } from '../composables/useFileOpen';
import { useToolStore } from '../stores/tool';
import { useUiStore } from '../stores/ui';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const wrapRef = ref<HTMLElement | null>(null);

useCanvasEngine(canvasRef, wrapRef);
const cursorStyle = usePointerTools(canvasRef);

const tool = useToolStore();
const ui = useUiStore();

/* 图纸上屏后显示"仅供参考"水印：空白状态不显示，PDF/图片覆盖层有自己的内容层。
 * 只依赖 ui.empty 一个镜像：打开任何文件（图纸/3D/压缩包）都会把它置为 false。 */
const showWatermark = computed(() => !ui.empty || ui.docViewOpen);
/* 水印文字走 i18n：SVG data-URI 按当前语言即时生成（语言切换会重算）。 */
const watermarkStyle = computed(() => {
  const text = encodeURIComponent(t('stage.watermark'));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="220"><text x="170" y="110" font-size="16" font-family="%27Segoe UI%27,%27Microsoft YaHei%27,sans-serif" fill="%23808080" fill-opacity="0.20" text-anchor="middle" dominant-baseline="middle" transform="rotate(-24 170 110)">${text}</text></svg>`;
  return { backgroundImage: `url('data:image/svg+xml;utf8,${svg}')` };
});
</script>

<template>
  <div ref="wrapRef" class="canvas-stage">
    <canvas ref="canvasRef" class="stage-canvas" :style="{ cursor: cursorStyle }"></canvas>

    <div v-if="showWatermark" class="stage-watermark" :style="watermarkStyle" aria-hidden="true"></div>

    <el-alert
      v-if="tool.hint"
      class="stage-hint"
      :title="tool.hint"
      type="warning"
      :closable="false"
      show-icon
    />

    <el-empty
      v-if="ui.empty && !ui.docViewOpen"
      class="stage-empty"
      :image-size="120"
      :description="t('stage.emptyTitle')"
    >
      <div class="stage-empty-formats">
        <div class="fmt-groups">
          <span>{{ t('stage.groupDrawing') }}</span>
          <span>{{ t('stage.groupEda') }}</span>
          <span>{{ t('stage.groupDoc') }}</span>
          <span>{{ t('stage.groupArchive') }}</span>
        </div>
      </div>
      <el-button type="primary" class="stage-empty-btn" @click="triggerFilePicker()">{{ t('stage.openButton') }}</el-button>
    </el-empty>

    <div v-if="ui.dropHint" class="stage-drop">{{ t('stage.dropHint') }}</div>
  </div>
</template>

<style scoped>
.canvas-stage { position: relative; width: 100%; height: 100%; overflow: hidden; background: var(--el-bg-color); }
.stage-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
/* "仅供参考"水印：斜向平铺、半透明、不拦截任何指针事件（zoom/平移/拾取都穿透）。
 * 用中性灰低透明度，深浅主题下都恰好可见又不干扰读图；文字由 watermarkStyle 注入。 */
.stage-watermark {
  position: absolute; inset: 0; z-index: 2; pointer-events: none;
  background-repeat: repeat;
}
.stage-hint {
  position: absolute; left: 12px; bottom: 12px; z-index: 5;
  width: auto; max-width: 70%;
}
.stage-hint :deep(.el-alert__title) { font-size: 12px; }
.stage-empty {
  position: absolute; inset: 0; margin: 0; padding: 0;
  display: flex; align-items: center; justify-content: center;
}
.stage-empty :deep(.el-empty__description p) { color: var(--el-text-color-placeholder); font-size: 13px; }
/* 空状态里罗列支持的格式：按类别分组，统一字形与颜色 */
.stage-empty-formats { margin-top: 8px; text-align: center; }
.stage-empty-formats .fmt-groups {
  display: flex; flex-direction: column; gap: 4px;
  font-size: 12px; color: var(--el-text-color-placeholder); font-weight: 400;
}
/* 格式清单与按钮之间留出呼吸空间（el-empty 自带的间距都在上方，slot 内容与按钮间没有） */
.stage-empty-btn { margin-top: 20px; }
.stage-drop {
  position: absolute; inset: 10px; border: 2px dashed var(--el-color-primary); border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  color: var(--el-color-primary); font-size: 16px;
  background: color-mix(in srgb, var(--el-color-primary) 6%, transparent);
  pointer-events: none;
}
</style>
