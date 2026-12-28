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

// Each feature owns a directory. Load only the requested language, with the
// French fallback embedded so a cold launch never displays raw keys.
type Catalogue = Record<string, unknown>;
const featureName = (path: string) => path.split('/').at(-2)!;
const defaultFeatures = import.meta.glob<Catalogue>('../locales/*/fr.json', {
  import: 'default',
  eager: true
});
const features = import.meta.glob<Catalogue>(
  ['../locales/*/*.json', '!../locales/*/fr.json'],
  { import: 'default' }
);
const resources: Resource = {
  fr: {
    translation: {
      ...fr,
      ...Object.fromEntries(
        Object.entries(defaultFeatures).map(([path, data]) => [
          featureName(path),
          data
        ])
      )
    }
  }
};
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
    const modules = Object.entries(features)
      .filter(([path]) => path.endsWith('/' + language + '.json'))
      .map(async ([path, read]) => [featureName(path), await read()] as const);
    const [result, additional] = await Promise.all([
      load(),
      Promise.all(modules)
    ]);
    i18n.addResourceBundle(language, 'translation', {
      ...result.default,
      ...Object.fromEntries(additional)
    });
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
    i18n.language && isSupportedLanguage(i18n.language)
      ? i18n.language
      : DEFAULT_LANGUAGE
  );
}

export { i18n };
