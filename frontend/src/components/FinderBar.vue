<script setup lang="ts">
/* 查找条：直接用 Element Plus 的 el-input（前缀搜索图标、clearable 自带清空）。
 * 行为：输入即查并定位第一个命中，回车循环到下一处；命中时右侧显示 X/N 计数，Esc 清空。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { Search } from '@element-plus/icons-vue';
import type { InputInstance } from 'element-plus';
import { runFinder, stepFinder, hideFinder, registerFinderInput, finderHitsRef, finderIndexRef } from '../composables/useFinder';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

const query = ref('');
const inputRef = ref<InputInstance | null>(null);

/* X/N 计数：命中列表非空时显示在输入框右侧（X 是当前定位，1 基）。 */
const hitTotal = computed(() => finderHitsRef.value.length);
const hitPos = computed(() => (finderIndexRef.value >= 0 ? finderIndexRef.value + 1 : 1));

onMounted(async () => {
  await nextTick();
  registerFinderInput(inputRef.value?.input ?? null);
});
onBeforeUnmount(() => { registerFinderInput(null); });

function onInput(): void {
  runFinder(query.value);
}

function onKey(e: Event | KeyboardEvent): void {
  if (!(e instanceof KeyboardEvent)) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    stepFinder();
  } else if (e.key === 'Escape') {
    hideFinder();
    query.value = '';
    inputRef.value?.blur();
  }
}

function onClear(): void {
  hideFinder();
}
</script>

<template>
  <el-input
    ref="inputRef"
    v-model="query"
    class="finder-bar"
    :prefix-icon="Search"
    clearable
    :placeholder="t('finder.placeholder')"
    @input="onInput"
    @keydown="onKey"
    @clear="onClear"
  >
    <template #suffix>
      <span v-if="hitTotal > 0" class="finder-count" :title="t('finder.countTip', { pos: hitPos, total: hitTotal })">{{ hitPos }}/{{ hitTotal }}</span>
    </template>
  </el-input>
</template>

<style scoped>
.finder-bar { width: 320px; }
/* X/N 命中计数：小号灰字，与清除按钮同列不抢输入内容 */
.finder-count {
  font-size: 11px; color: var(--el-text-color-secondary);
  padding: 0 4px; user-select: none; white-space: nowrap;
}
</style>
