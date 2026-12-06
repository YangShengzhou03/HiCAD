<template>
  <div class="about-scroll">
    <div class="about-view">
      <div class="about-head">
        <img :src="iconUrl" alt="HiCAD" class="about-logo" />
        <div>
          <h1>HiCAD</h1>
          <p class="sub">{{ t('about.tagline') }}</p>
        </div>
      </div>

      <el-card shadow="never">
        <template #header>{{ t('about.versionSection') }}</template>
        <el-descriptions :column="2" border>
          <el-descriptions-item :label="t('about.app')">{{ health?.app || 'HiCAD' }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.version')">{{ health?.version || '—' }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.build')">{{ health?.build ? `#${health.build}` : '—' }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.runtime')">{{ health?.node || '—' }}</el-descriptions-item>
        </el-descriptions>
        <div class="about-actions">
          <el-button :loading="healthBusy" @click="checkHealth">{{ t('about.refreshVersion') }}</el-button>
          <el-button tag="a" href="#/api" target="_blank">{{ t('about.openApiPage') }}</el-button>
        </div>
      </el-card>

      <el-card shadow="never">
        <template #header>{{ t('about.formatsSection') }}</template>
        <el-descriptions :column="1" border>
          <el-descriptions-item :label="t('about.labelDrawing')">DWG / DXF / PDF</el-descriptions-item>
          <el-descriptions-item label="EDA">OrCAD (DSN / DSA) · Gerber (ART / GBR / GER) · ODB++ (TGZ)</el-descriptions-item>
          <el-descriptions-item :label="t('about.labelDoc')">{{ t('about.docValue') }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.labelArchive')">{{ t('about.archiveValue') }}</el-descriptions-item>
        </el-descriptions>
        <el-alert class="about-note" type="info" :closable="false"
          :title="t('about.creoNote')" />
      </el-card>

      <el-card shadow="never">
        <template #header>{{ t('about.featuresSection') }}</template>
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
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { fetchJson } from '../api/client';

const { t } = useI18n();

interface HealthInfo { app?: string; version?: string; build?: number; node?: string }
const health = ref<HealthInfo | null>(null);
const healthBusy = ref(false);
/* 图标在后端 public/assets（运行时静态服务），运行期地址绑定避免构建期解析。 */
const iconUrl = '/assets/icon.svg';

async function checkHealth(): Promise<void> {
  healthBusy.value = true;
  try { health.value = await fetchJson<HealthInfo>('/api/health'); } finally { healthBusy.value = false; }
}

const features = computed(() => [
  t('about.featFormat'),
  t('about.featFind'),
  t('about.featMeasure'),
  t('about.featPanels'),
  t('about.feat3d'),
  t('about.featExport'),
  t('about.featTabs'),
  t('about.featTheme'),
  t('about.featDrop'),
  t('about.featOrcad')
]);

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
