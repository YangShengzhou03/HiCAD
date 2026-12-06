<script setup lang="ts">
/* 查看器页面（路由 /）：把菜单栏、画布、面板、对话框装进布局，
 * 并接管页面级的快捷键与拖放。新增面板只改这里，不再动应用根。 */
import ViewerLayout from '../layouts/ViewerLayout.vue';
import MenuBar from '../components/MenuBar.vue';
import CanvasStage from '../components/CanvasStage.vue';
import PagePanel from '../components/PagePanel.vue';
import LayerPanel from '../components/LayerPanel.vue';
import DocViewOverlay from '../components/DocViewOverlay.vue';
import View3dPanel from '../components/View3dPanel.vue';
import MeasureBox from '../components/MeasureBox.vue';
import ArchiveDialog from '../components/ArchiveDialog.vue';
import ConvertDialog from '../components/ConvertDialog.vue';
import FeedbackDialog from '../components/FeedbackDialog.vue';
import { useKeyboard } from '../composables/useKeyboard';
import { useDropOpen } from '../composables/useDropOpen';
import { triggerFilePicker } from '../composables/useFileOpen';
import { focusFinderInput } from '../composables/useFinder';
import { openList } from '../composables/useFeedback';

/* Ctrl+O 弹开菜单栏的文件选择器，Ctrl+F 聚焦查找条，F8 打开反馈；拖放整个窗口都可用。 */
useKeyboard({ openPicker: triggerFilePicker, focusFinder: focusFinderInput, openFeedback: openList });
useDropOpen();
</script>

<template>
  <ViewerLayout>
    <template #titlebar>
      <MenuBar />
    </template>

    <CanvasStage />
    <PagePanel />
    <LayerPanel />
    <DocViewOverlay />
    <View3dPanel />
    <MeasureBox />
  </ViewerLayout>

  <ArchiveDialog />
  <ConvertDialog />
  <FeedbackDialog />
</template>
