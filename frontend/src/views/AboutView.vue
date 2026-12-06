<template>
  <div class="about-scroll">
    <div class="about-view">
      <div class="about-head">
        <img :src="iconUrl" alt="HiCAD" class="about-logo" />
        <div>
          <h1>HiCAD</h1>
          <p class="sub">本地图纸查看器 —— 不上传、不联网，图纸数据全程留在本机。</p>
        </div>
      </div>

      <el-card shadow="never">
        <template #header>版本信息</template>
        <el-descriptions :column="2" border>
          <el-descriptions-item label="应用">{{ health?.app || 'HiCAD' }}</el-descriptions-item>
          <el-descriptions-item label="版本">{{ health?.version || '—' }}</el-descriptions-item>
          <el-descriptions-item label="构建">{{ health?.build ? `#${health.build}` : '—' }}</el-descriptions-item>
          <el-descriptions-item label="运行环境">{{ health?.node || '—' }}</el-descriptions-item>
        </el-descriptions>
        <div class="about-actions">
          <el-button :loading="healthBusy" @click="checkHealth">刷新版本信息</el-button>
          <el-button tag="a" href="#/api" target="_blank">打开接口调试页</el-button>
        </div>
      </el-card>

      <el-card shadow="never">
        <template #header>支持的格式</template>
        <el-descriptions :column="1" border>
          <el-descriptions-item label="图纸">DWG / DXF / PDF</el-descriptions-item>
          <el-descriptions-item label="EDA">OrCAD (DSN / DSA) · Gerber (ART / GBR / GER) · ODB++ (TGZ)</el-descriptions-item>
          <el-descriptions-item label="文档">Word · Excel · PPT · CDR · 图片 (PNG / JPG / WEBP)</el-descriptions-item>
          <el-descriptions-item label="压缩包">ZIP / RAR / 7Z（逐条目浏览打开）</el-descriptions-item>
        </el-descriptions>
        <el-alert class="about-note" type="info" :closable="false"
          title="Creo 专有格式（DRW / PRT / ASM / PVS）需要 Creo 才能解析，可先导出 PDF 再打开。" />
      </el-card>

      <el-card shadow="never">
        <template #header>主要功能</template>
        <el-space wrap size="large">
          <el-tag v-for="f in features" :key="f" effect="plain">{{ f }}</el-tag>
        </el-space>
      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
/* 关于页（路由 /about）：独立于查看器的静态信息页，版本数据来自 /api/health。
 * 只用 Element Plus 内置组件与主题变量，明暗跟随 html.dark，不写自定义配色。 */
import { onMounted, ref } from 'vue';
import { fetchJson } from '../api/client';

interface HealthInfo { app?: string; version?: string; build?: number; node?: string }
const health = ref<HealthInfo | null>(null);
const healthBusy = ref(false);
/* 图标在后端 public/assets（运行时静态服务），运行期地址绑定避免构建期解析。 */
const iconUrl = '/assets/icon.svg';

async function checkHealth(): Promise<void> {
  healthBusy.value = true;
  try { health.value = await fetchJson<HealthInfo>('/api/health'); } finally { healthBusy.value = false; }
}

const features = [
  '多格式解析 · 全矢量缩放',
  '文字/尺寸查找（X/N 循环命中）',
  '距离 / 直径 / 角度测量',
  '图层面板与图页列表',
  '3D 模型预览（STEP/IGES）',
  '导出 PNG / PDF',
  '多页签快照 · 最近打开',
  '深浅主题 · 圆形揭示切换',
  '拖放打开 · 文件关联双击直达',
  'OrCAD 多页原理图后台预取'
];

onMounted(() => { void checkHealth(); });
</script>

<style scoped>
/* 只做排版（间距/宽度），颜色一律交给 Element Plus 主题变量。 */
.about-scroll {
  min-height: 100vh;
  overflow-y: auto;
}
.about-view {
  max-width: 720px;
  margin: 0 auto;
  padding: 40px 24px 48px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.about-head {
  display: flex;
  align-items: center;
  gap: 16px;
}
.about-logo {
  width: 56px;
  height: 56px;
}
.about-head h1 {
  margin: 0;
  font-size: 24px;
}
.sub {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
}
.about-actions {
  margin-top: 16px;
  display: flex;
  gap: 12px;
}
.about-note {
  margin-top: 12px;
}
</style>
