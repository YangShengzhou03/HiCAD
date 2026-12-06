<script setup lang="ts">
/* 压缩包条目对话框：Element Plus 的 el-dialog + el-table。
 * 点一行解压并按扩展名打开；关闭对话框释放服务端会话。 */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useUiStore } from '../stores/ui';
import { openArchiveEntry, closeArchiveView } from '../composables/useFileOpen';

const { t } = useI18n();
const ui = useUiStore();

const open = computed({
  get: () => !!ui.archiveId,
  set: (value: boolean) => { if (!value) closeArchiveView(); }
});

function fmtSize(n: number): string {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function onRow(row: { path: string }): void {
  void openArchiveEntry(row.path);
}
</script>

<template>
  <el-dialog v-model="open" width="560px" append-to-body>
    <template #header>
      <span class="arc-title">{{ t('arc.title') }}</span>
      <span class="arc-count">{{ t('arc.entries', { count: ui.archiveEntries.length }) }}</span>
    </template>

    <el-table
      :data="ui.archiveEntries"
      height="360"
      :empty-text="t('arc.empty')"
      class="arc-table"
      @row-click="onRow"
    >
      <el-table-column prop="path" :label="t('arc.colPath')" show-overflow-tooltip />
      <el-table-column :label="t('arc.colSize')" width="110" align="right">
        <template #default="{ row }">{{ fmtSize(row.size) }}</template>
      </el-table-column>
    </el-table>

    <p class="arc-foot">{{ t('arc.hint') }}</p>
  </el-dialog>
</template>

<style scoped>
.arc-title { font-size: 14px; font-weight: 600; color: var(--el-text-color-primary); }
.arc-count { margin-left: 10px; font-size: 12px; color: var(--el-text-color-placeholder); }
.arc-table { cursor: pointer; }
.arc-foot { margin: 10px 0 0; font-size: 11px; color: var(--el-text-color-placeholder); }
</style>
