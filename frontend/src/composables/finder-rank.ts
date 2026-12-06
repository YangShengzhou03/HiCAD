/* 查找排序的纯函数（useFinder 的候选逻辑抽出，便于测试）。 */

import type { Entity, TextEntity } from '@shared/core';
import { finderScore } from '../core/finder';

/** 查询的候选：包含查询的文字实体，按 finderScore 降序，最多 limit 个。 */
export function rankTexts(entities: Entity[], visible: (e: Entity) => boolean, q: string, limit = 12): TextEntity[] {
  return entities
    .filter((e) => e.type === 'text' && visible(e) && String((e as TextEntity).text || '').toLowerCase().includes(q))
    .sort((a, b) => finderScore(b as TextEntity, q, entities, visible) - finderScore(a as TextEntity, q, entities, visible))
    .slice(0, limit) as TextEntity[];
}
