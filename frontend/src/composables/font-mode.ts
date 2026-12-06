/* 字体方案的纯判定（useFonts 的 syncFontPublish 抽出，便于测试）。 */

import type { FontChoice } from '../api/client';

/** 下拉框要不要承认这个值（auto/creo/已知候选/字体文件名）。 */
export function isKnownFontMode(wanted: string, stroke: FontChoice[], outline: FontChoice[]): boolean {
  return wanted === 'auto'
    || wanted === 'creo'
    || stroke.some((f) => f.file === wanted)
    || outline.some((f) => f.file === wanted)
    || /\.(ttf|otf|ttc|shx)$/i.test(wanted);
}
