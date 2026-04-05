import i18n, { type Resource } from "i18next";
import { initReactI18next } from "react-i18next";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGE_CODES, isSupportedLanguage, getLanguageDirection } from "@/data/languages";
import type { SupportedLanguage } from "@/data/languages";
import ar from "@/locales/ar.json";
import de from "@/locales/de.json";
import en from "@/locales/en.json";
import es from "@/locales/es.json";
import fr from "@/locales/fr.json";
import id from "@/locales/id.json";
import it from "@/locales/it.json";
import ptBR from "@/locales/pt-BR.json";
import tr from "@/locales/tr.json";
import zhHans from "@/locales/zh-Hans.json";

const resources: Resource = {
  fr: { translation: fr },
  en: { translation: en },
  es: { translation: es },
  "pt-BR": { translation: ptBR },
  de: { translation: de },
  it: { translation: it },
  id: { translation: id },
  "zh-Hans": { translation: zhHans },
  ar: { translation: ar },
  tr: { translation: tr }
};

const ensureDocumentLanguage = (language: SupportedLanguage) => {
  if (typeof document === "undefined") {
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
    keySeparator: ".",
    nsSeparator: ":",
    react: { useSuspense: false }
  });
}

i18n.on("languageChanged", (language) => {
  if (isSupportedLanguage(language)) {
    ensureDocumentLanguage(language);
  }
});

if (typeof window !== "undefined") {
  ensureDocumentLanguage((i18n.language && isSupportedLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE));
}

export { i18n };
