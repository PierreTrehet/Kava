export type SupportedLanguage =
  'fr' | 'en' | 'es' | 'pt-BR' | 'de' | 'it' | 'id' | 'zh-Hans' | 'ar' | 'tr';

export type LanguageDefinition = {
  code: SupportedLanguage;
  /** Translation key to display the language name in the current UI language. */
  labelKey: string;
};

export const LANGUAGE_DEFINITIONS: LanguageDefinition[] = [
  { code: 'fr', labelKey: 'languages.fr' },
  { code: 'en', labelKey: 'languages.en' },
  { code: 'es', labelKey: 'languages.es' },
  { code: 'pt-BR', labelKey: 'languages.ptBR' },
  { code: 'de', labelKey: 'languages.de' },
  { code: 'it', labelKey: 'languages.it' },
  { code: 'id', labelKey: 'languages.id' },
  { code: 'zh-Hans', labelKey: 'languages.zhHans' },
  { code: 'ar', labelKey: 'languages.ar' },
  { code: 'tr', labelKey: 'languages.tr' }
];

export const DEFAULT_LANGUAGE: SupportedLanguage = 'fr';

const RTL_LANGUAGES = new Set<SupportedLanguage>(['ar']);

export const isSupportedLanguage = (
  value: string | null | undefined
): value is SupportedLanguage => {
  if (!value) {
    return false;
  }
  return LANGUAGE_DEFINITIONS.some((definition) => definition.code === value);
};

export const getLanguageDirection = (
  language: SupportedLanguage
): 'ltr' | 'rtl' => (RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr');

export const SUPPORTED_LANGUAGE_CODES = LANGUAGE_DEFINITIONS.map(
  (definition) => definition.code
);

export function normalizeLanguage(value?: string | null): SupportedLanguage {
  if (isSupportedLanguage(value)) return value;
  const code = value?.trim().toLowerCase().split(/[-_]/)[0];
  if (code === 'pt') return 'pt-BR';
  if (code === 'zh') return 'zh-Hans';
  return isSupportedLanguage(code) ? code : DEFAULT_LANGUAGE;
}
