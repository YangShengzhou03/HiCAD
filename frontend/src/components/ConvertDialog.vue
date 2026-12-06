<script setup lang="ts">
/* 转换对话框：Element Plus 的 el-dialog + el-form。
 * 编排逻辑仍在 composables/useConvert.ts，这里只负责渲染与触发。 */
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useConvertStore } from '../stores/convert';
import {
  closeConvertDialog, canPickFolder, folderNote,
  pickOutputFolder, startConvert, keepConvertFiles
} from '../composables/useConvert';

const { t } = useI18n();
const store = useConvertStore();
const fileInput = ref<HTMLInputElement | null>(null);

const open = computed({
  get: () => store.open,
  set: (value: boolean) => { if (!value) closeConvertDialog(); }
});
const note = computed(() => folderNote());

function onPickFiles(): void { fileInput.value?.click(); }
function onFilesChange(e: Event): void {
  const input = e.target as HTMLInputElement;
  const picked = input.files;
  if (picked && picked.length) keepConvertFiles([...Array.from(picked)]);
  input.value = '';
}
/* 转换中不允许关窗，避免任务还在跑却看不到进度。 */
function beforeClose(done: () => void): void {
  if (!store.busy) done();
}
</script>

<template>
  <el-dialog v-model="open" :title="t('menu.batchConvert')" width="620px" :before-close="beforeClose" append-to-body>
    <el-form label-width="76px">
      <el-form-item :label="t('conv.inputLabel')">
        <el-button @click="onPickFiles">{{ t('conv.pickFiles') }}</el-button>
        <span class="conv-file" :title="store.fileLabel">{{ store.fileLabel }}</span>
        <input ref="fileInput" type="file" multiple hidden @change="onFilesChange" />
      </el-form-item>

      <el-form-item :label="t('conv.outLabel')">
        <el-button v-if="canPickFolder" @click="pickOutputFolder">{{ t('conv.pickFolder') }}</el-button>
        <span class="conv-file" :class="{ ready: store.outReady }" :title="store.outLabel">{{ store.outLabel }}</span>
      </el-form-item>
    </el-form>

    <p v-if="note" class="conv-note">{{ note }}</p>

    <el-progress
      :percentage="store.progressPct < 0 ? 0 : store.progressPct"
      :status="store.hasFailures ? 'exception' : store.progressPct >= 100 ? 'success' : undefined"
      :stroke-width="10"
    />
    <div class="conv-progress-text">
      <span>{{ store.progressText }}</span>
      <span class="conv-time">{{ store.elapsedLabel }}</span>
    </div>

    <div v-if="store.hasFailures" class="conv-failures">
      <div v-for="f in store.failures" :key="f" class="conv-fail">{{ f }}</div>
    </div>

    <template #footer>
      <el-button
        type="primary"
        :disabled="store.busy || !store.files.length"
        :loading="store.busy"
        @click="startConvert"
      >
        {{ store.busy ? t('conv.busy') : t('conv.start') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.conv-file {
  flex: 1; min-width: 0; margin-left: 10px;
  font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--el-text-color-regular);
}
.conv-file.ready { color: var(--el-color-success); }
.conv-note { margin: 4px 0 10px; font-size: 11px; line-height: 1.6; color: var(--el-text-color-placeholder); }
.conv-progress-text {
  display: flex; justify-content: space-between; gap: 12px;
  margin-top: 6px; font-size: 12px; color: var(--el-text-color-regular);
}
.conv-time { color: var(--el-text-color-placeholder); font-variant-numeric: tabular-nums; }
.conv-failures {
  margin: 8px 0; padding: 8px 10px; max-height: 120px; overflow-y: auto;
  background: color-mix(in srgb, var(--el-color-danger) 12%, var(--el-bg-color));
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 35%, var(--el-border-color));
  border-radius: 4px; font-size: 12px; color: var(--el-color-danger);
}
.conv-fail { line-height: 1.6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
