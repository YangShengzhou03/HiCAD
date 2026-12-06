/* 文档的发布值：屏上文件名、图层数组快照、图页列表与页码。
 * Doc 实例本身（entities/layers 的真身）由引擎持有，这里只存标题栏、图层面板与
 * 页码控件要读的镜像 —— 每次 loadEmbedData / showPage 后由 syncDoc() 刷新。 */

import { defineStore } from 'pinia';
import { i18n } from '../i18n';
import type { LayerRow, PageRow } from './types';

const t = (key: string, params?: Record<string, unknown>): string => i18n.global.t(key, params ?? {});

export const useDocStore = defineStore('doc', {
  state: () => ({
    /** 屏上文件的显示名（标题栏；3D/PDF/文本/压缩包回退到打开的名字）。 */
    docName: t('doc.untitled'),
    /** 图纸是否有未保存修改（重建重载据此决定刷新还是提示）。 */
    dirty: false,
    entityCount: 0,
    /** 图层快照（含每层实体数）：图层面板的数据源。 */
    layers: [] as LayerRow[],
    currentLayer: '0',
    /** 图页名列表（分页文档从第一刻起就是完整的）。 */
    pages: [] as PageRow[],
    /** 屏上图页序号（0 基）。 */
    pageIndex: 0,
    /** 分页文档的总页数；0 = 非分页文档。 */
    pagedTotal: 0,
    /** 0 = 没有 PDF 覆盖层页（页按钮只服务分页文档与 PDF）。 */
    docPageCount: 0,
    docPage: 1
  }),
  getters: {
    pageCount(state): number {
      return state.pagedTotal || state.pages.length;
    }
  }
});
