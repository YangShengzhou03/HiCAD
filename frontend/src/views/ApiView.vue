<script setup lang="ts">
/* 接口调试页（路由 /api）：在浏览器里直接调 HTTP 接口，验证「输入 DWG → 输出 PDF」等能力。
 * 支持多选文件成队列、按顺序逐个处理；只借应用外壳（路由 / 主题 / Element Plus），
 * 不启动引擎与宿主桥 —— main.ts 对非 viewer 路由跳过查看器装配；
 * 调用的端点见 src/api/client.ts 与 server.ts 路由表。 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElNotification } from 'element-plus';
import { View } from '@element-plus/icons-vue';
import { useI18n } from 'vue-i18n';
import { api, fetchJson } from '../api/client';
import type { ConvertStats, FontChoice } from '../api/client';
interface HealthInfo {
  app?: string; version?: string; build?: number; node?: string; pid?: number;
}

const { t } = useI18n();

/* ---------------- ① 服务状态 ---------------- */

const health = ref<HealthInfo | null>(null);
const healthBusy = ref(false);
const healthMs = ref(0);

async function checkHealth(): Promise<void> {
  healthBusy.value = true;
  const t0 = performance.now();
  try {
    health.value = await fetchJson<HealthInfo>('/api/health');
    healthMs.value = Math.round(performance.now() - t0);
    if (!health.value) ElNotification.error(t('apiDebug.healthFailed'));
    else ElNotification.success({ message: t('apiDebug.healthOk', { ms: healthMs.value }), duration: 2000 });
  } finally {
    healthBusy.value = false;
  }
}

/* ---------------- 字体清单（② 的下拉框数据源） ---------------- */

const fonts = ref<FontChoice[]>([]);
const font = ref('auto');
const fontsBusy = ref(false);

async function loadFonts(): Promise<void> {
  fontsBusy.value = true;
  try {
    const data = await api.fonts();
    if (!data) { ElNotification.error(t('apiDebug.fontsFailed')); return; }
    fonts.value = [...(data.stroke ?? []), ...(data.outline ?? [])];
    ElNotification.success({ message: t('apiDebug.fontsOk', { count: fonts.value.length }), duration: 2000 });
  } finally {
    fontsBusy.value = false;
  }
}

/* ---------------- ②③ 文件队列（可多选，按顺序处理） ---------------- */

type FileStatus = 'pending' | 'working' | 'done' | 'failed' | 'skipped';
interface QueueFile {
  id: number; name: string; buf: ArrayBuffer;
  status: FileStatus; note: string; pdfUrl?: string; pdfName?: string;
}

const queue = ref<QueueFile[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
let seq = 0;

function pick(): void { fileInput.value?.click(); }

async function onFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  for (const f of files) {
    queue.value.push({ id: ++seq, name: f.name, buf: await f.arrayBuffer(), status: 'pending', note: '' });
  }
}
const busy = computed(() => queue.value.some((f) => f.status === 'working'));

function clearDone(): void {
  for (const f of queue.value) if (f.pdfUrl) URL.revokeObjectURL(f.pdfUrl);
  queue.value = queue.value.filter((f) => f.status !== 'done' && f.status !== 'failed' && f.status !== 'skipped');
}

/* ---------------- ② DWG → PDF ---------------- */

/** 扩展名 → 转换端点；与 server.ts 的 cadMatch / tgz 路由对齐。 */
function kindOf(name: string): 'dwg' | 'dxf' | 'gerber' | 'dsn' | 'odb' | 'cdr' | 'office' | null {
  const x = (name.split('.').pop() || '').toLowerCase();
  if (x === 'dwg') return 'dwg';
  if (x === 'dxf') return 'dxf';
  if (x === 'art' || x === 'gbr' || x === 'ger') return 'gerber';
  if (x === 'dsn' || x === 'dsa') return 'dsn';
  if (x === 'tgz') return 'odb';
  if (x === 'cdr') return 'cdr';
  if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(x)) return 'office';
  return null;
}

async function convertOne(f: QueueFile): Promise<void> {
  f.status = 'working';
  f.note = '';
  const t0 = performance.now();
  try {
    const blob = await api.convertPdf(f.buf, f.name, font.value);
    const ms = Math.round(performance.now() - t0);
    f.pdfUrl = URL.createObjectURL(blob);
    f.pdfName = f.name.replace(/\.[^.]+$/, '') + '.pdf';
    f.status = 'done';
    f.note = `${(blob.size / 1024).toFixed(1)} KB · ${ms} ms`;
  } catch (err) {
    f.status = 'failed';
    f.note = err instanceof Error ? err.message : String(err);
  }
}

/** 顺序处理队列里所有待转换文件（串行，避免并发把转换进程压满）。 */
async function convertQueue(): Promise<void> {
  const pending = queue.value.filter((f) => f.status === 'pending' && kindOf(f.name));
  if (!pending.length) { ElNotification.warning(t('apiDebug.queueEmptyConvert')); return; }
  for (const f of pending) await convertOne(f);
  const done = pending.filter((f) => f.status === 'done').length;
  const failed = pending.length - done;
  (failed ? ElNotification.warning : ElNotification.success)({
    message: t('apiDebug.convertDone', { done, failed }), duration: 2500
  });
}

const statusLabel = computed<Record<FileStatus, string>>(() => ({
  pending: t('apiDebug.statusPending'), working: t('apiDebug.statusWorking'), done: t('apiDebug.statusDone'),
  failed: t('apiDebug.statusFailed'), skipped: t('apiDebug.statusSkipped')
}));

/* 下载列的预览：blob URL 直接塞进 iframe 由浏览器内置 PDF 查看器渲染。 */
const previewOpen = ref(false);
const previewRow = ref<QueueFile | null>(null);
function previewPdf(row: QueueFile): void {
  previewRow.value = row;
  previewOpen.value = true;
}

/* ---------------- ③ 解析为 JSON 模型（逐个追加摘要） ---------------- */

const summaries = ref<Array<{ name: string; text: string; bad?: boolean }>>([]);
const modelBusy = ref(false);

function describeModel(doc: unknown, stats?: ConvertStats, pages?: number): string {
  const d = doc as { entities?: unknown[]; pages?: Array<{ entities?: unknown[] }>; layers?: unknown[] } | null;
  const ents = d?.entities ?? d?.pages?.flatMap((p) => p.entities ?? []) ?? [];
  const texts = ents.filter((e) => (e as { type?: string }).type === 'text').length;
  const lines = [
    t('apiDebug.entTotal', { count: ents.length }),
    t('apiDebug.textTotal', { count: texts }),
    t('apiDebug.layerTotal', { count: d?.layers?.length ?? 0 })
  ];
  if (pages !== undefined) lines.unshift(t('apiDebug.pageTotal', { count: pages }));
  if (stats && Object.keys(stats).length) lines.push(t('apiDebug.statLine', { stats: JSON.stringify(stats) }));
  return lines.join('\n');
}

async function parseOne(f: QueueFile): Promise<void> {
  const kind = kindOf(f.name);
  const push = (text: string, bad = false): void => { summaries.value.push({ name: f.name, text, bad }); };
  if (!kind || kind === 'cdr' || kind === 'office') {
    f.status = 'skipped';
    push(t('apiDebug.jsonUnsupported', { ext: f.name.split('.').pop() }), true);
    return;
  }
  const t0 = performance.now();
  try {
    const data = kind === 'dwg' ? await api.convertDwg(f.buf, font.value)
      : kind === 'dxf' ? await api.convertDxf(f.buf)
      : kind === 'gerber' ? await api.convertGerber(f.buf)
      : kind === 'dsn' ? await api.convertDsnPaged(f.buf, f.name)
      : await api.convertOdb(f.buf, f.name);
    const ms = Math.round(performance.now() - t0);
    const withDoc = data as { doc?: unknown; stats?: ConvertStats; pages?: number };
    push(describeModel(withDoc.doc, withDoc.stats, withDoc.pages) + '\n\n' + t('apiDebug.elapsed', { ms }));
  } catch (err) {
    push(t('apiDebug.parseFailed', { message: err instanceof Error ? err.message : String(err) }), true);
  }
}

/** 顺序解析队列（模型接口不产生文件，结果只追加摘要）。 */
async function parseQueue(): Promise<void> {
  const targets = queue.value.filter((f) => f.status === 'pending');
  if (!targets.length) { ElNotification.warning(t('apiDebug.queueEmptyParse')); return; }
  modelBusy.value = true;
  try {
    for (const f of targets) await parseOne(f);
  } finally {
    modelBusy.value = false;
  }
}

/* ---------------- ④ 命令行示例（按当前地址生成） ---------------- */

const exampleUrl = `${location.origin}/api/convert/pdf?filename=drawing.dwg&font=auto&inline=1`;
const pwshExample = computed(() =>
  t('apiDebug.pwshExample', { url: exampleUrl })
);
const curlExample =
  `curl -X POST "${exampleUrl}" \\\n` +
  `     -H "Content-Type: application/octet-stream" \\\n` +
  `     --data-binary "@drawing.dwg" \\\n` +
  `     -o out.pdf`;

onMounted(() => {
  void checkHealth();
  void loadFonts();
});
onBeforeUnmount(() => {
  for (const f of queue.value) if (f.pdfUrl) URL.revokeObjectURL(f.pdfUrl);
});
</script>

<template>
  <div class="api-scroll">
    <div class="api-view">
      <h1>{{ t('apiDebug.title') }}</h1>
      <p class="sub">{{ t('apiDebug.sub') }}</p>

      <el-card shadow="never">
        <template #header>{{ t('apiDebug.secHealth') }}</template>
        <el-space>
          <el-button type="primary" :loading="healthBusy" @click="checkHealth">GET /api/health</el-button>
          <el-button :loading="fontsBusy" @click="loadFonts">GET /api/fonts</el-button>
          <span class="mono muted">{{ health ? `HTTP 200 · ${healthMs} ms` : '' }}</span>
        </el-space>
        <el-descriptions v-if="health" :column="2" class="health-desc" size="small" border>
          <el-descriptions-item :label="t('about.app')">{{ health.app }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.version')">{{ health.version }}</el-descriptions-item>
          <el-descriptions-item :label="t('about.build')">{{ health.build }}</el-descriptions-item>
          <el-descriptions-item label="Node">{{ health.node }}</el-descriptions-item>
          <el-descriptions-item label="PID">{{ health.pid }}</el-descriptions-item>
        </el-descriptions>
      </el-card>

      <el-card shadow="never">
        <template #header>{{ t('apiDebug.secConvert') }}</template>
        <p class="muted note">
          {{ t('apiDebug.convertNotePre') }}<code class="mono">POST /api/convert/pdf?filename=&lt;{{ t('apiDebug.paramName') }}&gt;&amp;font=&lt;{{ t('apiDebug.paramFont') }}&gt;&amp;inline=1</code> {{ t('apiDebug.convertNotePost') }}
        </p>
        <el-space wrap>
          <el-button :disabled="busy" @click="pick">{{ t('apiDebug.addFiles') }}</el-button>
          <el-select v-model="font" class="font-select">
            <el-option :label="t('apiDebug.fontAuto')" value="auto" />
            <el-option v-for="f in fonts" :key="f.file" :value="f.file"
              :label="t('apiDebug.fontHint', { label: f.label, hint: f.hint || f.file })" />
          </el-select>
          <el-button type="primary" :loading="busy" :disabled="!queue.length" @click="convertQueue">{{ t('apiDebug.convertBtn') }}</el-button>
          <el-button :loading="modelBusy" :disabled="!queue.length" @click="parseQueue">{{ t('apiDebug.parseBtn') }}</el-button>
          <el-button :disabled="!queue.length || busy" @click="clearDone">{{ t('apiDebug.clearQueue') }}</el-button>
          <input ref="fileInput" type="file" multiple hidden
            accept=".dwg,.dxf,.pdf,.cdr,.tgz,.dsn,.dsa,.art,.gbr,.ger,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
            @change="onFile" />
        </el-space>

        <el-table v-if="queue.length" :data="queue" size="small" class="queue-table">
          <el-table-column prop="name" :label="t('apiDebug.colFile')" min-width="220" show-overflow-tooltip />
          <el-table-column :label="t('apiDebug.colStatus')" width="90">
            <template #default="{ row }">
              <el-tag :type="row.status === 'done' ? 'success' : row.status === 'failed' ? 'danger' : row.status === 'working' ? 'primary' : 'info'"
                size="small">{{ statusLabel[row.status as FileStatus] }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="note" :label="t('apiDebug.colResult')" min-width="140" show-overflow-tooltip />
          <el-table-column :label="t('apiDebug.colDownload')" min-width="200" width="300" show-overflow-tooltip>
            <template #default="{ row }">
              <span v-if="row.pdfUrl" class="dl-cell">
                <el-link type="primary" :href="row.pdfUrl" :download="row.pdfName">{{ row.pdfName }}</el-link>
                <el-tooltip :content="t('apiDebug.previewPdf')" placement="top">
                  <el-button link class="dl-preview" @click="previewPdf(row)">
                    <el-icon><View /></el-icon>
                  </el-button>
                </el-tooltip>
              </span>
            </template>
          </el-table-column>
        </el-table>
        <el-dialog v-model="previewOpen" :title="previewRow?.pdfName" width="80%" top="6vh" append-to-body destroy-on-close>
          <iframe v-if="previewRow?.pdfUrl" :src="previewRow.pdfUrl" class="preview-frame" />
        </el-dialog>
        <pre v-if="summaries.length" class="mono out">{{ summaries.map(s => `■ ${s.name}\n${s.text}`).join('\n\n') }}</pre>
      </el-card>

      <el-card shadow="never">
        <template #header>{{ t('apiDebug.secCli') }}</template>
        <p class="muted note">PowerShell</p>
        <pre class="mono out">{{ pwshExample }}</pre>
        <p class="muted note">curl</p>
        <pre class="mono out">{{ curlExample }}</pre>
      </el-card>
    </div>
  </div>
</template>

<style scoped>
/* 查看器把 body 设成 overflow:hidden（图纸画布要占满视口），
 * 本页需要滚动：自己成为滚动容器，不依赖 body。 */
.api-scroll { height: 100%; overflow-y: auto; }
.api-view { padding: 24px 32px 40px; }h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; color: var(--el-text-color-primary); }
.sub { margin: 0 0 20px; color: var(--el-text-color-secondary); font-size: 13px; }
.el-card { margin-bottom: 16px; }
.mono { font-family: Consolas, 'Courier New', monospace; font-size: 12.5px; }
.muted { color: var(--el-text-color-secondary); }
.note { margin: 0 0 10px; font-size: 12px; }
.note + .note { margin-top: 12px; }
.font-select { width: 240px; }
.health-desc { margin-top: 12px; }
.queue-table { margin-top: 12px; }
/* 表格单元格只显示一行，过长截断（配合各列的 show-overflow-tooltip 悬停看全名）。 */
:deep(.el-table .cell) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
:deep(.el-table .el-link) { display: inline-block; max-width: 100%; vertical-align: bottom; }
:deep(.el-table .el-link__inner) { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dl-cell { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dl-cell .el-link { flex: 1; min-width: 0; }
.dl-preview { flex: none; }
.preview-frame { width: 100%; height: 76vh; border: 0; }
.out {
  background: var(--el-fill-color-light); border: 1px solid var(--el-border-color-light);
  border-radius: 6px; padding: 12px; overflow: auto; max-height: 320px; margin: 0 0 6px;
  color: var(--el-text-color-regular); white-space: pre-wrap; word-break: break-all;
}
</style>
