<script setup lang="ts">
/* 反馈列表对话框（src/web/feedback.ts 的列表/详情面）：
 * 左列报告（缩略图 + 标题 + 状态），右侧详情（截图、短语、处理时间线），
 * 60 秒自动刷新进度；「全屏截图」进入批注（FeedbackShotDialog）。 */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFeedbackStore } from '../stores/feedback';
import {
  closeFeedback, refreshListManual, openDetail, startShot
} from '../composables/useFeedback';

const { t } = useI18n();
const fb = useFeedbackStore();

const listUrl = (id: string, file: string, at: number): string =>
  `/api/feedback/png?id=${encodeURIComponent(id)}&f=${encodeURIComponent(file)}&t=${at}`;

const open = computed({
  get: () => fb.listOpen,
  set: (value: boolean) => { if (!value) closeFeedback(); }
});
const hasDetail = computed(() => !!fb.detail);

/* 一张截图对应的短语，就是其保留区域覆盖的那些（feedback.ts phrasesOf）。 */
function phrasesOf(k: number): number[] {
  const d = fb.detail;
  if (!d) return [];
  const shots = d.shots || [];
  const spots = d.spots || [];
  if (shots.length <= 1) return spots.map((_, i) => i);
  const shotRect = shots[k].rect;
  const inShot = (s: typeof spots[number]): boolean => {
    const r = s.shot || { ...shotRect };
    return Math.abs(r.x - shotRect.x) < 2 && Math.abs(r.y - shotRect.y) < 2
      && Math.abs(r.w - shotRect.w) < 2 && Math.abs(r.h - shotRect.h) < 2;
  };
  return spots.map((s, i) => (inShot(s) ? i : -1)).filter((i) => i >= 0);
}

/* 详情头的"图纸 · 页 · 尺寸 · 底色 · 缩放"一行（feedback.ts renderDetail 的 where）。 */
const where = computed(() => {
  const d = fb.detail;
  if (!d) return '';
  const screen = (d.screen || {}) as Record<string, unknown>;
  const parts = [
    d.doc ? t('feedback.whereDoc', { doc: d.doc }) : '',
    screen.page ? t('feedback.page', { page: String(screen.page) }) : '',
    screen.width ? `${screen.width}×${screen.height}` : '',
    screen.theme === 'light' ? t('feedback.lightBg') : t('feedback.darkBg'),
    screen.zoom ? t('feedback.zoom', { value: Math.round(Number(screen.zoom)) }) : ''
  ].filter(Boolean);
  return parts.join(' · ');
});

function fmtTime(at: number): string {
  const d = new Date(at || Date.now());
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
</script>

<template>
  <el-dialog v-model="open" width="min(1080px, 94vw)" top="6vh" append-to-body>
    <template #header>
      <div class="fb-head">
        <span class="fb-title">{{ t('menu.feedback') }}</span>
        <span class="fb-host" :title="fb.hostLabel">{{ fb.hostLabel }}</span>
        <span class="fb-actions">
          <el-button @click="refreshListManual()">{{ t('feedback.refresh') }}</el-button>
          <el-button type="primary" @click="startShot()">{{ t('feedback.fullShot') }}</el-button>
        </span>
      </div>
    </template>

      <div class="fb-status" :class="{ bad: fb.statusBad }">{{ fb.statusLine }}</div>

      <div class="fb-body">
        <div class="fb-list" :class="{ alone: !fb.items.length }">
          <div v-if="!fb.items.length" class="fb-empty">{{ t('feedback.emptyHint') }}</div>
          <template v-else>
            <el-card
              v-for="item in fb.items"
              :key="item.id"
              shadow="hover"
              class="fb-row"
              :class="{ open: item.id === fb.openItemId }"
              :body-style="{ padding: '8px', display: 'flex', alignItems: 'center', gap: '10px' }"
              @click="openDetail(item.id)"
            >
              <img v-if="item.thumb" class="fb-thumb" :src="listUrl(item.id, 'thumb.png', item.updatedAt)" alt="" />
              <span v-else class="fb-thumb"></span>
              <span class="fb-col">
                <span class="fb-row-title">{{ item.title || t('feedback.titleFallback') }}</span>
                <span class="fb-meta">{{ fmtTime(item.createdAt) }} · {{ t('feedback.spotsCount', { count: item.spots }) }}</span>
              </span>
              <span class="fb-tag" :data-status="item.status">{{ fb.statusLabel(item.status) }}</span>
            </el-card>
            <div class="fb-hint">{{ t('feedback.listHint') }}</div>
          </template>
        </div>

        <div v-if="hasDetail && fb.detail" class="fb-detail">
          <div class="fd-head">
            <span class="fd-title">{{ fb.detail.title || t('feedback.titleFallback') }}</span>
            <span class="fb-tag" :data-status="fb.detail.status">{{ fb.statusLabel(fb.detail.status) }}</span>
          </div>
          <div class="fd-sub">{{ fmtTime(fb.detail.createdAt) }}<template v-if="where"> · {{ where }}</template></div>
          <p v-if="fb.detail.phrase" class="fd-phrase">{{ fb.detail.phrase }}</p>

          <div v-for="(s, k) in fb.detail.shots" :key="s.file" class="fd-shot">
            <a :href="listUrl(fb.detail!.id, s.file, fb.detail!.updatedAt)" target="_blank" rel="noreferrer" :title="t('feedback.openOriginal')">
              <img :src="listUrl(fb.detail!.id, s.file, fb.detail!.updatedAt)" :alt="t('feedback.shotAlt', { index: k + 1 })" class="fd-img" />
            </a>
            <ul class="fd-phrases">
              <template v-if="phrasesOf(k).length">
                <li v-for="i in phrasesOf(k)" :key="i">
                  {{ fb.detail!.spots[i].text }}
                  <span v-if="fb.detail!.spots[i].answer" class="fd-answer">{{ t('feedback.answer', { answer: fb.detail!.spots[i].answer }) }}</span>
                </li>
              </template>
              <li v-else class="empty">{{ t('feedback.noPhrase') }}</li>
            </ul>
          </div>
          <div v-if="!fb.detail.shots?.length" class="fd-note">{{ t('feedback.noShots') }}</div>

          <ol v-if="fb.detail.entries?.length" class="fd-timeline">
            <li v-for="(e, i) in fb.detail.entries" :key="i">
              {{ e.by === 'user' ? t('feedback.byUser') : fb.statusLabel(e.status) }}<template v-if="e.note"> · {{ e.note }}</template>
              <time>{{ fmtTime(e.at) }}</time>
            </li>
          </ol>

          <div class="fd-foot-note">{{ t('feedback.progressNote') }}</div>
          <div v-if="fb.detail.remote && /^https?:/.test(fb.detail.remote)" class="fd-foot-note">
            {{ t('feedback.remoteNote') }}<a :href="fb.detail.remote" target="_blank" rel="noreferrer">{{ fb.detail.remote }}</a>
          </div>
        </div>
        <div v-else-if="fb.detailNote" class="fb-detail"><div class="fd-note">{{ fb.detailNote }}</div></div>
      </div>
  </el-dialog>
</template>

<style scoped>
.fb-head { display: flex; align-items: center; gap: 10px; }
.fb-title { font-size: 14px; font-weight: 600; color: var(--el-text-color-primary); }
.fb-host { font-size: 11px; color: var(--el-text-color-placeholder); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.fb-actions { margin-left: auto; display: flex; gap: 8px; }
.fb-status { padding: 0 0 8px; font-size: 12px; color: var(--el-text-color-secondary); flex: none; }
.fb-status.bad { color: var(--el-color-danger); }
.fb-body { height: min(560px, 66vh); display: flex; min-height: 0; }
.fb-list { width: 320px; flex: none; overflow-y: auto; border-right: 1px solid var(--el-border-color-light); padding: 8px; }
.fb-list.alone { width: 100%; border-right: 0; }
.fb-row {
  width: 100%; margin-bottom: 6px; cursor: pointer; text-align: left;
  --el-card-border-color: var(--el-border-color-light);
}
.fb-row:hover, .fb-row.open { --el-card-border-color: var(--el-color-primary); }
.fb-thumb { width: 64px; height: 40px; border-radius: 3px; background: var(--el-fill-color-lighter); object-fit: cover; flex: none; }
.fb-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.fb-row-title { font-size: 12px; color: var(--el-text-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fb-meta { font-size: 11px; color: var(--el-text-color-placeholder); }
.fb-tag { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: var(--el-fill-color-light); color: var(--el-text-color-regular); flex: none; }
.fb-tag[data-status="fixed"] { color: var(--el-color-success); }
.fb-tag[data-status="reviewing"] { color: var(--el-color-warning); }
.fb-tag[data-status="rejected"] { color: var(--el-color-danger); }
.fb-hint { padding: 8px; font-size: 11px; color: var(--el-text-color-placeholder); }
.fb-empty { padding: 24px 12px; font-size: 12px; color: var(--el-text-color-placeholder); line-height: 1.7; }
.fb-detail { flex: 1; overflow-y: auto; padding: 14px; min-width: 0; }
.fd-head { display: flex; align-items: center; gap: 10px; }
.fd-title { font-size: 13px; font-weight: 600; color: var(--el-text-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fd-sub { margin-top: 4px; font-size: 11px; color: var(--el-text-color-placeholder); }
.fd-phrase { margin: 10px 0; font-size: 13px; color: var(--el-text-color-primary); }
.fd-shot { margin: 12px 0; }
.fd-img { max-width: 100%; max-height: 300px; border: 1px solid var(--el-border-color-light); border-radius: 4px; display: block; }
.fd-phrases { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: var(--el-text-color-regular); }
.fd-phrases li { line-height: 1.7; }
.fd-phrases .empty { color: var(--el-text-color-placeholder); }
.fd-answer { color: var(--el-color-warning); margin-left: 6px; }
.fd-timeline { margin: 14px 0 0; padding-left: 20px; font-size: 12px; color: var(--el-text-color-regular); }
.fd-timeline li { line-height: 1.8; }
.fd-timeline time { color: var(--el-text-color-placeholder); margin-left: 8px; font-size: 11px; }
.fd-note { padding: 16px 0; font-size: 12px; color: var(--el-text-color-placeholder); }
.fd-foot-note { margin-top: 12px; font-size: 11px; color: var(--el-text-color-placeholder); }
.fd-foot-note a { color: var(--el-color-primary); }
</style>
