import { describe, expect, it, vi } from 'vitest';
import {
  STAFF_LOCALE_KEY,
  createLocaleStore,
  detectStaffLocale,
  interpolate,
  resolveStaffLocale,
} from '../utils/staffI18n';
import { STAFF_MESSAGES, translateStaff } from '../utils/staffMessages';
import { TUTORIAL_SLIDES, enrollmentErrorMessage, tutorialSlides } from '../utils/staffEnrollment';
import { onboardingMedia } from '../utils/staffOnboardingVideo';

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
  };
};

describe('detectStaffLocale', () => {
  it('Given un téléphone en anglais (Cameroun), Then l’app démarre en anglais', () => {
    expect(detectStaffLocale(['en-CM', 'fr-CM'])).toBe('en');
  });
  it('prend la première langue servie et ignore les autres', () => {
    expect(detectStaffLocale(['de-DE', 'fr_CM', 'en'])).toBe('fr');
  });
  it('retombe sur le français sans langue connue', () => {
    expect(detectStaffLocale(['de-DE'])).toBe('fr');
    expect(detectStaffLocale([])).toBe('fr');
    expect(detectStaffLocale(undefined)).toBe('fr');
  });
});

describe('resolveStaffLocale', () => {
  it('le choix mémorisé prime sur la langue du téléphone', () => {
    expect(resolveStaffLocale(memoryStorage({ [STAFF_LOCALE_KEY]: 'fr' }), ['en-US'])).toBe('fr');
  });
  it('ignore une valeur mémorisée invalide', () => {
    expect(resolveStaffLocale(memoryStorage({ [STAFF_LOCALE_KEY]: 'xx' }), ['en-US'])).toBe('en');
    expect(resolveStaffLocale(null, ['en-US'])).toBe('en');
  });
});

describe('createLocaleStore', () => {
  it('Given l’employé appuie sur EN, Then le choix est mémorisé et les écrans sont prévenus', () => {
    const storage = memoryStorage();
    const onChange = vi.fn();
    const store = createLocaleStore(storage, ['fr-CM'], onChange);
    const listener = vi.fn();
    store.subscribe(listener);
    store.setLocale('en');
    expect(store.getSnapshot()).toBe('en');
    expect(storage.setItem).toHaveBeenCalledWith(STAFF_LOCALE_KEY, 'en');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('en');
  });
  it('ne réécrit rien quand la langue ne change pas (idempotent)', () => {
    const storage = memoryStorage();
    const store = createLocaleStore(storage, ['fr-CM']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.setLocale('fr');
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });
  it('survit à un stockage qui refuse l’écriture', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const store = createLocaleStore(storage, ['fr']);
    expect(() => store.setLocale('en')).not.toThrow();
    expect(store.getSnapshot()).toBe('en');
  });
  it('désabonnement', () => {
    const store = createLocaleStore(null, ['fr']);
    const listener = vi.fn();
    store.subscribe(listener)();
    store.setLocale('en');
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('dictionnaire', () => {
  it('interpole les paramètres et laisse visible une clé manquante', () => {
    expect(interpolate('Bonjour {name}', { name: 'Awa' })).toBe('Bonjour Awa');
    expect(interpolate('Dans {seconds} s', {})).toBe('Dans {seconds} s');
    expect(translateStaff('en', 'otp.resendIn', { seconds: 42 })).toBe('Resend the code in 42 s');
  });
  it('aucun texte anglais vide ni recopié du français par oubli', () => {
    const sameOnPurpose = new Set(['store.submit']);
    for (const [key, value] of Object.entries(STAFF_MESSAGES.en)) {
      expect(value.trim(), key).not.toBe('');
      if (!sameOnPurpose.has(key)) expect(value, key).not.toBe(STAFF_MESSAGES.fr[key as keyof typeof STAFF_MESSAGES.fr]);
    }
  });
  it('les deux langues ont les mêmes paramètres {…}', () => {
    const params = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const key of Object.keys(STAFF_MESSAGES.fr) as (keyof typeof STAFF_MESSAGES.fr)[]) {
      expect(params(STAFF_MESSAGES.en[key]), key).toBe(params(STAFF_MESSAGES.fr[key]));
    }
  });
});

describe('tuto, erreurs et vidéo par langue', () => {
  it('les écrans du tuto ont les mêmes ids dans les deux langues (le reducer compte sur leur nombre)', () => {
    expect(tutorialSlides('en').map((s) => s.id)).toEqual(TUTORIAL_SLIDES.map((s) => s.id));
    expect(tutorialSlides()).toBe(TUTORIAL_SLIDES);
    expect(tutorialSlides('en')[0].title).toBe('Welcome to Xeption Staff');
  });
  it('les erreurs serveur sont traduites, français par défaut', () => {
    expect(enrollmentErrorMessage('rate_limited')).toMatch(/^Trop de tentatives/);
    expect(enrollmentErrorMessage('rate_limited', 'en')).toMatch(/^Too many attempts/);
    expect(enrollmentErrorMessage('inconnu', 'en')).toMatch(/^Cannot connect/);
  });
  it('une vidéo par langue, le français par défaut', () => {
    expect(onboardingMedia().video).toBe('media/staff-onboarding.mp4');
    expect(onboardingMedia('en')).toEqual({
      video: 'media/staff-onboarding-en.mp4',
      poster: 'media/staff-onboarding-poster-en.jpg',
    });
  });
});
