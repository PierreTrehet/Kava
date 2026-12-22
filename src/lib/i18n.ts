import i18n, { type Resource } from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGE_CODES,
  isSupportedLanguage,
  getLanguageDirection
} from '@/data/languages';
import type { SupportedLanguage } from '@/data/languages';
import fr from '@/locales/fr.json';

const resources: Resource = { fr: { translation: fr } };
const translations = import.meta.glob<{ default: Record<string, unknown> }>([
  '../locales/*.json',
  '!../locales/fr.json'
]);
let requestedLanguage = DEFAULT_LANGUAGE;

export async function setAppLanguage(language: SupportedLanguage) {
  requestedLanguage = language;
  if (!i18n.hasResourceBundle(language, 'translation')) {
    const load = translations['../locales/' + language + '.json'];
    if (!load) return;
    const result = await load();
    i18n.addResourceBundle(language, 'translation', result.default);
  }
  if (requestedLanguage === language && i18n.language !== language) {
    await i18n.changeLanguage(language);
  }
}

const ensureDocumentLanguage = (language: SupportedLanguage) => {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.lang = language;
  document.documentElement.dir = getLanguageDirection(language);
};

if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources,
    lng: DEFAULT_LANGUAGE,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: SUPPORTED_LANGUAGE_CODES,
    interpolation: { escapeValue: false },
    returnNull: false,
    keySeparator: '.',
    nsSeparator: ':',
    react: { useSuspense: false }
  });
}

i18n.on('languageChanged', (language) => {
  if (isSupportedLanguage(language)) {
    ensureDocumentLanguage(language);
  }
});

if (typeof window !== 'undefined') {
  ensureDocumentLanguage(
    i18n.language && isSupportedLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE
  );
}

export { i18n };
