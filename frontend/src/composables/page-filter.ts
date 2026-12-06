/* 图页过滤的纯函数（usePagePanel 的过滤逻辑抽出，便于测试）。
 * 不依赖引擎与 Pinia —— 只吃行数据。 */

import type { PageRow } from '../stores/types';

/** 过滤行：序号（1 起始的人类序号）或名字的子串（"07" 或 "power" 落到那张图）。 */
export function filterPageRows(rows: PageRow[], needle: string): PageRow[] {
  const n = needle.trim().toLowerCase();
  if (!n) return rows;
  return rows.filter((r) => `${r.index + 1}`.includes(n) || r.name.toLowerCase().includes(n));
}
