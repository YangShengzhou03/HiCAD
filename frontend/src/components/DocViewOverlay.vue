<script setup lang="ts">
/* 文档覆盖层：PDF 在 iframe、图片在 img、文本在 pre（app.ts showDocBlob/showDocText
 * 的声明式渲染面）。旋转落在 CSS transform 上；多页 PDF 的 src 带 #page=。 */
import { computed } from 'vue';
import { useUiStore } from '../stores/ui';
import { useDocStore } from '../stores/doc';

const ui = useUiStore();
const doc = useDocStore();

const frameSrc = computed(() => {
  if (ui.docViewKind !== 'pdf' || !ui.docViewUrl) return '';
  if (doc.docPageCount > 1) {
    return `${ui.docViewUrl}#page=${doc.docPage}&zoom=page-width&toolbar=0&navpanes=0`;
  }
  return `${ui.docViewUrl}#toolbar=0&navpanes=0`;
});

/* 旋转 90/270 时宽高互换（app.ts applyDocRotation 的几何）。 */
const rotated = computed(() => ui.docViewRotation === 90 || ui.docViewRotation === 270);
</script>

<template>
  <div v-if="ui.docViewOpen" class="doc-view" :class="{ 'is-text': ui.docViewKind === 'text' }">
    <div class="doc-view-body">
      <iframe
        v-if="ui.docViewKind === 'pdf' && frameSrc"
        :src="frameSrc"
        :title="doc.docName"
        class="doc-frame"
        :class="{ rotated }"
        :style="{ transform: `translate(-50%, -50%) rotate(${ui.docViewRotation}deg)` }"
      ></iframe>
      <img
        v-else-if="ui.docViewKind === 'image'"
        :src="ui.docViewUrl"
        :alt="doc.docName"
        class="doc-image"
        :class="{ rotated }"
        :style="{ transform: `translate(-50%, -50%) rotate(${ui.docViewRotation}deg)` }"
      />
      <pre v-else-if="ui.docViewKind === 'text'" class="doc-text">{{ ui.docViewText }}</pre>
    </div>
  </div>
</template>

<style scoped>
.doc-view { position: absolute; inset: 0; background: var(--el-bg-color); z-index: 20; display: flex; }
.doc-view-body { position: relative; flex: 1; overflow: hidden; }
.doc-frame, .doc-image {
  position: absolute; left: 50%; top: 50%;
  width: 100%; height: 100%;
  border: 0; object-fit: contain; background: var(--el-bg-color);
}
.doc-frame.rotated, .doc-image.rotated { width: calc(100vh - 76px); height: 100%; }
.doc-text {
  position: absolute; inset: 0; margin: 0; overflow: auto;
  padding: 16px; color: var(--el-text-color-primary); background: var(--el-bg-color);
  font: 13px/1.6 Consolas, 'Courier New', monospace; white-space: pre-wrap;
}
</style>
