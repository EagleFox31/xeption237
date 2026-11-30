import { useCallback, useSyncExternalStore } from 'react';
import { createLocaleStore, type LocaleStore, type StaffLocale } from '../utils/staffI18n';
import { translateStaff, type StaffMessageKey } from '../utils/staffMessages';
import type { MessageParams } from '../utils/staffI18n';

const safeLocalStorage = (): Storage | null => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // WebView en mode restreint
  }
};

const syncDocumentLang = (locale: StaffLocale) => {
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
};

let store: LocaleStore | null = null;

/** Magasin unique créé au premier usage (lit le choix mémorisé ou la langue du téléphone). */
const getStore = (): LocaleStore => {
  if (!store) {
    const languages = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
    store = createLocaleStore(safeLocalStorage(), languages, syncDocumentLang);
  }
  return store;
};

/** Tests : repart d'un magasin neuf (après avoir changé localStorage / navigator). */
export const resetStaffLocaleStoreForTests = () => {
  store = null;
};

/** Langue de l'app staff, partagée entre tous les écrans ; `t` traduit et interpole. */
export function useStaffLocale() {
  const s = getStore();
  const locale = useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
  const t = useCallback(
    (key: StaffMessageKey, params?: MessageParams) => translateStaff(locale, key, params),
    [locale],
  );
  return { locale, setLocale: s.setLocale, t };
}
