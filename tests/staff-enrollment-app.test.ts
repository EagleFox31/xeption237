import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ERROR_MESSAGE,
  DEVICE_ID_KEY,
  ENROLLED_KEY,
  RESEND_COOLDOWN_MS,
  TUTORIAL_SLIDES,
  clearEnrolled,
  defaultStoreSelection,
  enrollmentErrorMessage,
  enrollmentReducer,
  formatCameroonPhone,
  getOrCreateDeviceId,
  initialEnrollmentState,
  isCompleteOtp,
  isEnrolled,
  markEnrolled,
  normalizeCameroonPhone,
  sanitizeOtpInput,
  secondsUntilResend,
  shouldShowEnrollment,
  type EnrollmentState,
  type EnrollStore,
} from '../utils/staffEnrollment';
import { normalizeCameroonPhone as serverNormalize } from '../supabase/functions/_shared/staffEnrollment';

// Données factices uniquement.
const FAKE_PHONE = '+237690000001';
const STORE_A: EnrollStore = { id: '00000000-0000-4000-8000-0000000000aa', code: 'A', name: 'Boutique A', city: null };
const STORE_B: EnrollStore = { id: '00000000-0000-4000-8000-0000000000bb', code: 'B', name: 'Boutique B', city: null };

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
};

describe('numéro (copie front)', () => {
  it.each(['690000001', '+237 6 90 00 00 01', '00237690000001', '222000001', '12345', '+33690000001', 'abc'])(
    'même verdict que le serveur pour %s',
    (raw) => {
      expect(normalizeCameroonPhone(raw)).toBe(serverNormalize(raw));
    },
  );

  it('formate pour l’affichage', () => {
    expect(formatCameroonPhone(FAKE_PHONE)).toBe('+237 6 90 00 00 01');
    expect(formatCameroonPhone('inconnu')).toBe('inconnu');
  });
});

describe('saisie du code', () => {
  it('garde 6 chiffres max', () => {
    expect(sanitizeOtpInput('Code : 12 34-56 78')).toBe('123456');
    expect(isCompleteOtp('123456')).toBe(true);
    expect(isCompleteOtp('12345')).toBe(false);
    expect(isCompleteOtp('12345a')).toBe(false);
  });

  it('compte à rebours du renvoi', () => {
    expect(secondsUntilResend(null, 0)).toBe(0);
    expect(secondsUntilResend(1000, 1000)).toBe(RESEND_COOLDOWN_MS / 1000);
    expect(secondsUntilResend(1000, 1000 + RESEND_COOLDOWN_MS - 1)).toBe(1);
    expect(secondsUntilResend(1000, 1000 + RESEND_COOLDOWN_MS + 5000)).toBe(0);
  });
});

describe('identifiant d’appareil et drapeau enrôlé', () => {
  it('crée une fois puis réutilise', () => {
    const storage = memoryStorage();
    const makeId = vi.fn(() => '3f2a9c1e-0000-4000-8000-00000000beef');
    const first = getOrCreateDeviceId(storage, makeId);
    expect(getOrCreateDeviceId(storage, makeId)).toBe(first);
    expect(makeId).toHaveBeenCalledTimes(1);
    expect(storage.map.get(DEVICE_ID_KEY)).toBe(first);
  });

  it('remplace une valeur corrompue', () => {
    const storage = memoryStorage();
    storage.setItem(DEVICE_ID_KEY, "x'; drop");
    expect(getOrCreateDeviceId(storage, () => 'abcd1234-ok')).toBe('abcd1234-ok');
  });

  it('marque et efface l’enrôlement', () => {
    const storage = memoryStorage();
    expect(isEnrolled(storage)).toBe(false);
    markEnrolled(storage);
    expect(storage.map.get(ENROLLED_KEY)).toBe('1');
    expect(isEnrolled(storage)).toBe(true);
    clearEnrolled(storage);
    expect(isEnrolled(storage)).toBe(false);
  });
});

describe('shouldShowEnrollment', () => {
  it.each([
    [{ isNative: false, enrolled: false, hasSession: false }, false],
    [{ isNative: true, enrolled: false, hasSession: false }, true],
    [{ isNative: true, enrolled: false, hasSession: true }, true],
    [{ isNative: true, enrolled: true, hasSession: false }, true],
    [{ isNative: true, enrolled: true, hasSession: true }, false],
  ])('%o → %s', (input, expected) => {
    expect(shouldShowEnrollment(input)).toBe(expected);
  });
});

describe('enrollmentReducer', () => {
  const run = (actions: Parameters<typeof enrollmentReducer>[1][], from: EnrollmentState = initialEnrollmentState) =>
    actions.reduce(enrollmentReducer, from);

  it('parcours complet', () => {
    const verified = run([
      { type: 'SPLASH_DONE' },
      { type: 'CODE_SENT', phone: FAKE_PHONE, at: 5 },
      { type: 'CODE_VERIFIED', staffName: 'Paul', storeId: STORE_A.id, stores: [STORE_A] },
    ]);
    expect(verified).toMatchObject({ step: 'store', phone: FAKE_PHONE, staffName: 'Paul', currentStoreId: STORE_A.id });
    const tuto = run([{ type: 'STORE_CONFIRMED' }], verified);
    expect(tuto.step).toBe('tutorial');
    const end = run(
      Array.from({ length: TUTORIAL_SLIDES.length }, () => ({ type: 'TUTORIAL_NEXT' }) as const),
      tuto,
    );
    expect(end.step).toBe('done');
  });

  it('ignore les actions hors étape', () => {
    expect(enrollmentReducer(initialEnrollmentState, { type: 'STORE_CONFIRMED' })).toBe(initialEnrollmentState);
    expect(
      enrollmentReducer(initialEnrollmentState, { type: 'CODE_VERIFIED', staffName: 'x', storeId: null, stores: [] }),
    ).toBe(initialEnrollmentState);
  });

  it('renvoi du code et changement de numéro', () => {
    const otp = run([{ type: 'SPLASH_DONE' }, { type: 'CODE_SENT', phone: FAKE_PHONE, at: 1 }]);
    expect(run([{ type: 'CODE_SENT', phone: FAKE_PHONE, at: 99 }], otp).codeSentAt).toBe(99);
    expect(run([{ type: 'CHANGE_NUMBER' }], otp)).toMatchObject({ step: 'identity', codeSentAt: null });
  });

  it('tuto : précédent borné, passer termine', () => {
    const tuto: EnrollmentState = { ...initialEnrollmentState, step: 'tutorial', tutorialIndex: 0 };
    expect(run([{ type: 'TUTORIAL_PREV' }], tuto).tutorialIndex).toBe(0);
    expect(run([{ type: 'TUTORIAL_NEXT' }, { type: 'TUTORIAL_PREV' }], tuto).tutorialIndex).toBe(0);
    expect(run([{ type: 'TUTORIAL_SKIP' }], tuto).step).toBe('done');
  });
});

describe('defaultStoreSelection', () => {
  it('boutique du staff si active, sinon la seule, sinon rien', () => {
    expect(defaultStoreSelection(STORE_B.id, [STORE_A, STORE_B])).toBe(STORE_B.id);
    expect(defaultStoreSelection('autre', [STORE_A])).toBe(STORE_A.id);
    expect(defaultStoreSelection(null, [STORE_A, STORE_B])).toBeNull();
    expect(defaultStoreSelection(null, [])).toBeNull();
  });
});

describe('messages d’erreur', () => {
  it('codes connus traduits, inconnus génériques', () => {
    expect(enrollmentErrorMessage('invalid_or_expired')).toContain('Code incorrect');
    expect(enrollmentErrorMessage('quelque_chose')).toBe(DEFAULT_ERROR_MESSAGE);
    expect(enrollmentErrorMessage(null)).toBe(DEFAULT_ERROR_MESSAGE);
  });

  it('tuto : 4 écrans, sans emoji', () => {
    expect(TUTORIAL_SLIDES).toHaveLength(4);
    for (const s of TUTORIAL_SLIDES) expect(/\p{Extended_Pictographic}/u.test(s.title + s.body)).toBe(false);
  });
});
