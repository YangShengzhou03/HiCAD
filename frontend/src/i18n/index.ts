/* i18n 装配：vue-i18n（legacy 模式之外的 Composition API 模式）。
 * 语言记在 localStorage（hicad.lang），默认 zh-CN；后续要加语言时只需加一个
 * locale 文件并在 LANGS 里登记。 */

import { createI18n } from 'vue-i18n';
import zhCN from './zh-CN';
import en from './en';

export type AppLang = 'zh-CN' | 'en';
export const LANGS: Array<{ value: AppLang; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' }
];

const KEY = 'hicad.lang';

export function readLang(): AppLang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch { /* 隐私模式忽略 */ }
  return 'zh-CN';
}

export function saveLang(lang: AppLang): void {
  try { localStorage.setItem(KEY, lang); } catch { /* ignore */ }
}

const i18n = createI18n({
  legacy: false,
  locale: readLang(),
  fallbackLocale: 'zh-CN',
  messages: { 'zh-CN': zhCN, en }
});

export { i18n };
export default i18n;
