/**
 * i18n initialization and typed translation function
 */

import i18next, { type TOptions } from 'i18next';
import en from './locales/en.json';
import ko from './locales/ko.json';
import type { SupportedLanguage, TranslationKey } from './types.js';
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from './types.js';

/**
 * Detect system language
 * Checks LANG, LC_ALL, LC_MESSAGES environment variables
 */
export function detectLanguage(): SupportedLanguage {
  const envLang = process.env.LANG || process.env.LC_ALL || process.env.LC_MESSAGES || '';

  // Extract language code (e.g., 'en_US.UTF-8' -> 'en')
  const langCode = envLang.split(/[_.-]/)[0]?.toLowerCase();

  // Check if detected language is supported
  const isSupported = SUPPORTED_LANGUAGES.some((lang) => lang.code === langCode);

  return isSupported ? (langCode as SupportedLanguage) : DEFAULT_LANGUAGE;
}

/** Put `values` in the place of the `{{name}}` tokens of a template. */
const fillIn = (template: string, values: Record<string, unknown>): string =>
  template.replace(/\{\{([^{}]+)\}\}/g, (token, name: string) => {
    const key = name.trim();
    return Object.hasOwn(values, key) ? String(values[key] ?? '') : token;
  });

/** The English text of a key, for library callers, who load no translations; else the key. */
function inEnglish(key: string, values: Record<string, unknown> = {}): string {
  const found = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  return typeof found === 'string' ? fillIn(found, values) : key;
}

/**
 * Initialize i18next with resources and configuration
 *
 * @param language - Language to use (defaults to detected system language)
 */
export async function initI18n(language?: SupportedLanguage): Promise<void> {
  const lng = language || detectLanguage();

  // Keep i18next's key and language resolution. Our catalogs use flat {{name}} tokens.
  // Match the original template once: a path containing {{count}} or $& is literal data.
  i18next.use({
    type: 'i18nFormat',
    handleAsObject: true,
    parse(template: unknown, options: TOptions): unknown {
      // With returnObjects, i18next also passes non-string leaves to the parser.
      if (typeof template !== 'string' || options.skipInterpolation) return template;
      const values: Record<string, unknown> =
        options.replace && typeof options.replace === 'object' ? options.replace : options;
      return fillIn(template, values);
    },
  });

  await i18next.init({
    lng,
    fallbackLng: DEFAULT_LANGUAGE,
    defaultNS: 'translation',
    ns: ['translation'],
    resources: {
      en: { translation: en },
      ko: { translation: ko },
    },
    interpolation: {
      escapeValue: false, // Not needed for CLI
    },
    returnNull: false,
    returnEmptyString: false,
  });
}

/**
 * i18n object with t() method for translations
 * Provides the same API as i18next for convenience
 */
export const i18n = {
  /**
   * Typed translation function
   *
   * @param key - Translation key in dot notation (e.g., 'common.success')
   * @param options - Interpolation options
   * @returns Translated string
   *
   * @example
   * ```typescript
   * i18n.t('common.success') // "Success"
   * i18n.t('init.configCreated', { path: './config.json' }) // "Configuration created at ./config.json"
   * ```
   */
  t(key: TranslationKey | string, options?: Record<string, string | number>): string {
    return i18next.isInitialized ? i18next.t(key, options) : inEnglish(key, options);
  },

  /**
   * Change the current language
   *
   * @param language - Language code to switch to
   */
  async changeLanguage(language: SupportedLanguage): Promise<void> {
    await i18next.changeLanguage(language);
  },

  /**
   * Get the current language
   */
  get language(): SupportedLanguage {
    return (i18next.language as SupportedLanguage) || DEFAULT_LANGUAGE;
  },
};

/**
 * Standalone typed translation function (alternative to i18n.t())
 *
 * @param key - Translation key in dot notation (e.g., 'common.success')
 * @param options - Interpolation options
 * @returns Translated string
 *
 * @example
 * ```typescript
 * t('common.success') // "Success"
 * t('init.configCreated', { path: './config.json' }) // "Configuration created at ./config.json"
 * ```
 */
export function t(key: TranslationKey | string, options?: Record<string, string | number>): string {
  return i18next.t(key, options);
}

/**
 * Change the current language
 *
 * @param language - Language code to switch to
 */
export async function changeLanguage(language: SupportedLanguage): Promise<void> {
  await i18next.changeLanguage(language);
}

/**
 * Get the current language
 */
export function getCurrentLanguage(): SupportedLanguage {
  return (i18next.language as SupportedLanguage) || DEFAULT_LANGUAGE;
}

// Re-export types and constants
export type { SupportedLanguage, TranslationKey } from './types.js';
export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from './types.js';

// Export i18next instance for advanced usage
export { i18next };
