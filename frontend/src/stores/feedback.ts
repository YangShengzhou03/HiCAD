/* 截图反馈的发布值（src/web/feedback.ts 的状态面）：
 * 列表/详情/批注是组件要渲染的镜像；截图栅格、命中读取与提交编排留在
 * composables/useFeedback.ts。契约与 /api/feedback* 逐字对应。 */

import { defineStore } from 'pinia';
import type { Pt } from '@shared/core';
import { i18n } from '../i18n';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

/** 一张截图的像素（RGBA，与原始帧一致；feedback.ts 逐字）。 */
export interface FbRaster { width: number; height: number; data: Uint8ClampedArray }

/** 功能各端共用的矩形类型（CSS px）。 */
export interface ScreenRect { x: number; y: number; w: number; h: number }

/** 正在批注的那张截图的原始数据（栅格只留在 composable，store 拿展示面）。 */
export interface FbCapture { id: string; raster: FbRaster; dpr: number; cssWidth: number }

export interface FeedbackListItem {
  id: string; title: string; status: string; createdAt: number; updatedAt: number;
  thumb: string; spots: number; remote?: string;
}

export interface FeedbackDetailSpot { text: string; answer?: string; box: ScreenRect; shot?: ScreenRect & { capture?: string } }

export interface FeedbackDetail {
  id: string; title: string; doc: string; user: string; createdAt: number; updatedAt: number;
  status: string; phrase: string; screen: Record<string, unknown> | null;
  spots: FeedbackDetailSpot[];
  shots: Array<{ file: string; w: number; h: number; rect: ScreenRect }>;
  thumb: string;
  entries: Array<{ at: number; by: string; status: string; note: string }>;
  statusText?: Record<string, string>;
  remote?: string;
  error?: string;
}

/** 批注中的一处：锚点（页面 CSS px）、写的话、指向说明与手画箭头。 */
export interface FeedbackSpot {
  text: string;
  anchor: Pt;
  answer: string;
  captureId: string;
  arrow: { from: Pt; to: Pt } | null;
}

/** 正在批注的那张截图（dataUrl 展示，原始栅格留在 composable）。 */
export interface FeedbackShotView {
  id: string;
  dataUrl: string;
  /** 页面 CSS 宽（截图按它显示，marks 用它换算）。 */
  cssWidth: number;
  dpr: number;
  rasterW: number;
  rasterH: number;
}

export const useFeedbackStore = defineStore('feedback', {
  state: () => ({
    /** 反馈模块是否已安装（HiCADFeedback 已挂上 window）。 */
    installed: false,
    /** 报告列表对话框可见。 */
    listOpen: false,
    /** 批注对话框可见。 */
    shotOpen: false,
    /** 列表行。 */
    items: [] as FeedbackListItem[],
    /** 服务端下发的状态文案（已提交/处理中/已解决/不处理）。 */
    statusTexts: {} as Record<string, string>,
    /** 列表对话框的一行状态。 */
    statusLine: '',
    statusBad: false,
    /** 反馈保存在哪（宿主服务的地址或本机目录）。 */
    hostLabel: '',
    /** 打开的详情（openItemId 对应）；null = 未打开/读取中。 */
    detail: null as FeedbackDetail | null,
    detailNote: '',
    openItemId: '',
    /** 正在批注的截图。 */
    shot: null as FeedbackShotView | null,
    /** 已放置的批注。 */
    spots: [] as FeedbackSpot[],
    /** 下一次点击是给第几个批注画箭头（-1 = 放置新批注）。 */
    pendingArrowFor: -1,
    /** 批注对话框的一行状态。 */
    shotStatus: '',
    shotStatusBad: false,
    /** 提交/截图进行中（按钮禁用与再入保护）。 */
    busy: false
  }),
  getters: {
    /** 服务端状态 → 文案（未知状态原样显示）。 */
    statusLabel(state): (status: string) => string {
      const table = state.statusTexts || {};
      return (status: string) => table[status] || (STATUS_TEXT[status] ? t(STATUS_TEXT[status]) : '') || status;
    }
  }
});

/* 与 feedback.ts 逐字一致的状态文案（服务端没有下发时的兜底）。 */
const STATUS_TEXT: Record<string, string> = { submitted: 'feedback.statusSubmitted', reviewing: 'feedback.statusReviewing', fixed: 'feedback.statusFixed', rejected: 'feedback.statusRejected' };
