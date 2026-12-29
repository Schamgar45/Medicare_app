import { useCallback, type ReactNode } from 'react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next, useTranslation } from 'react-i18next';
import en from './locales/en.json';
import fr from './locales/fr.json';

export type Language = 'fr' | 'en';

const LANGUAGE_KEY = 'mh-language';

function storedLanguage(): Language {
  try {
    return localStorage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'fr';
  } catch {
    return 'fr';
  }
}

function normalizeKey(text: string): string {
  return text
    .replace(/\u2019/g, "'")
    .replace(/\u2018/g, "'")
    .replace(/\u201c/g, '"')
    .replace(/\u201d/g, '"');
}

const initialLanguage = storedLanguage();

void i18next.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    fr: { translation: fr },
  },
  lng: initialLanguage,
  fallbackLng: 'fr',
  supportedLngs: ['fr', 'en'],
  load: 'languageOnly',
  defaultNS: 'translation',
  keySeparator: false,
  nsSeparator: false,
  interpolation: { escapeValue: false },
  initAsync: false,
});

document.documentElement.lang = initialLanguage;

i18next.on('languageChanged', (lng) => {
  const language: Language = lng.startsWith('en') ? 'en' : 'fr';
  document.documentElement.lang = language;
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // The preference remains active for the current session.
  }
});

export function t(text: string): string {
  return i18next.t(normalizeKey(text), { defaultValue: text });
}

export const getLanguage = (): Language =>
  i18next.resolvedLanguage?.startsWith('en') ? 'en' : 'fr';

export function LanguageProvider({ children }: { children: ReactNode }) {
  return <I18nextProvider i18n={i18next}>{children}</I18nextProvider>;
}

export function useLanguage() {
  const { i18n } = useTranslation();
  const language = getLanguage();
  const setLanguage = useCallback(
    (next: Language) => {
      void i18n.changeLanguage(next);
    },
    [i18n],
  );
  const toggleLanguage = useCallback(() => {
    void i18n.changeLanguage(language === 'fr' ? 'en' : 'fr');
  }, [i18n, language]);

  return { language, setLanguage, toggleLanguage };
}
