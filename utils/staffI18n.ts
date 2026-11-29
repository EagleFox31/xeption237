/**
 * i18n minimale de l'app staff (FR/EN), sans dépendance.
 *
 * Langue au premier lancement = celle du téléphone (`navigator.languages`, ex. `en-CM`),
 * puis le choix explicite (bouton FR/EN) est mémorisé et prime. Le dictionnaire
 * vit dans `staffMessages.ts` ; ici seulement la logique pure et testable.
 */

/** Sous-ensemble de `Storage` (injecté pour les tests). */
export type LocaleStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const STAFF_LOCALES = ['fr', 'en'] as const;
export type StaffLocale = (typeof STAFF_LOCALES)[number];
export const DEFAULT_STAFF_LOCALE: StaffLocale = 'fr';
export const STAFF_LOCALE_KEY = 'xeption.staffApp.locale.v1';

export const isStaffLocale = (value: unknown): value is StaffLocale =>
  typeof value === 'string' && (STAFF_LOCALES as readonly string[]).includes(value);

/** Première langue du téléphone qu'on sait servir (`en-CM` → `en`), sinon le français. */
export const detectStaffLocale = (languages: readonly string[] | null | undefined): StaffLocale => {
  for (const tag of languages ?? []) {
    const primary = tag.toLowerCase().split(/[-_]/)[0];
    if (isStaffLocale(primary)) return primary;
  }
  return DEFAULT_STAFF_LOCALE;
};

/** Choix mémorisé s'il est valide, sinon détection. */
export const resolveStaffLocale = (
  storage: Pick<LocaleStorage, 'getItem'> | null,
  languages: readonly string[] | null | undefined,
): StaffLocale => {
  const stored = storage?.getItem(STAFF_LOCALE_KEY);
  return isStaffLocale(stored) ? stored : detectStaffLocale(languages);
};

export type MessageParams = Record<string, string | number>;

/** `Bonjour {name}` + `{ name: 'Awa' }` → `Bonjour Awa`. Une clé absente reste visible (bug repérable). */
export const interpolate = (template: string, params?: MessageParams): string =>
  params ? template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match)) : template;

/**
 * Magasin de langue partagé (un seul état pour tous les écrans, sans provider React).
 * Compatible `useSyncExternalStore` : `getSnapshot` renvoie une valeur stable.
 */
export const createLocaleStore = (
  storage: LocaleStorage | null,
  languages: readonly string[] | null | undefined,
  onChange?: (locale: StaffLocale) => void,
) => {
  let locale = resolveStaffLocale(storage, languages);
  const listeners = new Set<() => void>();
  return {
    getSnapshot: (): StaffLocale => locale,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setLocale: (next: StaffLocale) => {
      if (next === locale) return;
      locale = next;
      try {
        storage?.setItem(STAFF_LOCALE_KEY, next);
      } catch {
        // Stockage plein ou bloqué : le choix vaut pour la session, sans plus.
      }
      onChange?.(next);
      listeners.forEach((listener) => listener());
    },
  };
};

export type LocaleStore = ReturnType<typeof createLocaleStore>;
