/** Host-side languages with built-in copy; other client locales fall back to English. */
export type HeliosLanguage = 'zh' | 'en'
export type LanguageSetting = 'auto' | HeliosLanguage

/** Pick the host copy for the resolved language. */
export function pick(language: HeliosLanguage, zh: string, en: string): string {
  return language === 'en' ? en : zh
}
