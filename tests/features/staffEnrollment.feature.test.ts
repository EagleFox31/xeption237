import { describe, expect, it } from 'vitest';
import {
  TUTORIAL_SLIDES,
  enrollmentReducer,
  initialEnrollmentState,
  isEnrolled,
  markEnrolled,
  clearEnrolled,
  shouldShowEnrollment,
  type EnrollmentAction,
  type EnrollmentState,
} from '../../utils/staffEnrollment';

/**
 * Fonctionnalité : enrôlement de l'app Android staff.
 * Données factices uniquement.
 */
const FAKE_PHONE = '+237690000001';
const STORE = { id: '00000000-0000-4000-8000-0000000000aa', code: 'A', name: 'Boutique A', city: null };

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
};

const play = (actions: EnrollmentAction[], from: EnrollmentState = initialEnrollmentState) =>
  actions.reduce(enrollmentReducer, from);

describe('Fonctionnalité : premier lancement de l’app staff', () => {
  it('Scénario : un vendeur s’enrôle de bout en bout', () => {
    // Given l'app native installée, jamais enrôlée, sans session
    const storage = memoryStorage();
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: false })).toBe(true);

    // When il passe le splash, reçoit un code, le valide
    const afterCode = play([
      { type: 'SPLASH_DONE' },
      { type: 'CODE_SENT', phone: FAKE_PHONE, at: 0 },
      { type: 'CODE_VERIFIED', staffName: 'Paul', storeId: STORE.id, stores: [STORE] },
    ]);
    // Then la session existe mais l'enrôlement garde la main jusqu'à la boutique et au tuto
    expect(afterCode.step).toBe('store');
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: true })).toBe(true);

    // When il confirme sa boutique et parcourt le tuto
    const done = play(
      [{ type: 'STORE_CONFIRMED' }, ...TUTORIAL_SLIDES.map(() => ({ type: 'TUTORIAL_NEXT' }) as const)],
      afterCode,
    );
    expect(done.step).toBe('done');
    markEnrolled(storage);

    // Then l'ERP s'affiche
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: true })).toBe(false);
  });

  it('Scénario : relance de l’app avec la session mémorisée', () => {
    // Given un appareil enrôlé avec une session valide
    const storage = memoryStorage();
    markEnrolled(storage);
    // Then aucun écran d'enrôlement
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: true })).toBe(false);
  });

  it('Scénario : session expirée ou déconnexion', () => {
    // Given un appareil enrôlé sans session
    const storage = memoryStorage();
    markEnrolled(storage);
    // Then on redemande un code WhatsApp (pas de mot de passe)
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: false })).toBe(true);
  });

  it('Scénario : la direction retire l’appareil', () => {
    // Given un appareil enrôlé dont le heartbeat répond « inconnu »
    const storage = memoryStorage();
    markEnrolled(storage);
    clearEnrolled(storage);
    // Then l'enrôlement reprend même avec une session
    expect(shouldShowEnrollment({ isNative: true, enrolled: isEnrolled(storage), hasSession: true })).toBe(true);
  });

  it('Scénario : dans un navigateur, rien ne change', () => {
    expect(shouldShowEnrollment({ isNative: false, enrolled: false, hasSession: false })).toBe(false);
  });
});
