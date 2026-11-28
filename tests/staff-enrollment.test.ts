import { describe, expect, it, vi } from 'vitest';
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  ENROLL_START_ACCEPTED,
  DIRECTION_ROLES,
  buildStoreMismatchMessage,
  shouldAlertStoreMismatch,
  storeMismatchDedupeKey,
  buildOtpMessage,
  buildWhatsappDirectEvent,
  canResendOtp,
  evaluateOtpAttempt,
  generateOtpCode,
  hashOtpCode,
  isAuthUserBanned,
  isOtpCodeFormat,
  isValidDeviceId,
  normalizeCameroonPhone,
  normalizePersonName,
  padResponseTime,
  parseCompleteBody,
  parseStartBody,
  parseVerifyBody,
  personNameMatches,
  phoneRateLimitKey,
  timingSafeEqualHex,
} from '../supabase/functions/_shared/staffEnrollment';

// Données factices uniquement (numéros de test, noms inventés).
const FAKE_PHONE = '+237690000001';
const FAKE_STAFF_ID = '00000000-0000-4000-8000-000000000001';
const FAKE_STORE_ID = '00000000-0000-4000-8000-0000000000aa';
const KEY = 'test-hmac-key-not-a-secret';
const NOW = new Date('2026-11-28T10:00:00Z');

describe('normalizeCameroonPhone', () => {
  it.each([
    ['690000001', FAKE_PHONE],
    ['6 90 00 00 01', FAKE_PHONE],
    ['+237 690-000-001', FAKE_PHONE],
    ['237690000001', FAKE_PHONE],
    ['00237690000001', FAKE_PHONE],
    ['(+237) 690.000.001', FAKE_PHONE],
    ['222000001', '+237222000001'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeCameroonPhone(raw)).toBe(expected);
  });

  it.each(['', '12345', '590000001', '+33690000001', '6900000012', 'abc690000001', null, 42])(
    'rejette %s',
    (raw) => {
      expect(normalizeCameroonPhone(raw)).toBeNull();
    },
  );
});

describe('noms', () => {
  it('normalise accents, casse et espaces', () => {
    expect(normalizePersonName('  Éloïse   NGONO-Abé ')).toBe('eloise ngono abe');
    expect(normalizePersonName(undefined)).toBe('');
  });

  it('accepte un sous-ensemble des mots dans n’importe quel ordre', () => {
    expect(personNameMatches('Paul', 'Paul Testeur')).toBe(true);
    expect(personNameMatches('testeur paul', 'Paul Testeur')).toBe(true);
    expect(personNameMatches('PAUL TÉSTEUR', 'Paul Testeur')).toBe(true);
  });

  it('refuse un autre nom, un nom vide ou trop court', () => {
    expect(personNameMatches('Pierre', 'Paul Testeur')).toBe(false);
    expect(personNameMatches('Paul Pierre', 'Paul Testeur')).toBe(false);
    expect(personNameMatches('', 'Paul Testeur')).toBe(false);
    expect(personNameMatches('P', 'Paul Testeur')).toBe(false);
    expect(personNameMatches('Pa', 'Paul Testeur')).toBe(false);
  });
});

describe('generateOtpCode', () => {
  it('produit 6 chiffres et garde les zéros de tête', () => {
    expect(generateOtpCode(() => 42)).toBe('000042');
    for (let i = 0; i < 50; i += 1) expect(isOtpCodeFormat(generateOtpCode())).toBe(true);
  });

  it('rejette les tirages au-delà de la limite pour éviter le biais du modulo', () => {
    const values = [0xffffffff, 123456];
    const fill = vi.fn(() => values.shift() as number);
    expect(generateOtpCode(fill)).toBe('123456');
    expect(fill).toHaveBeenCalledTimes(2);
  });
});

describe('hash et comparaison', () => {
  it('lie le code au staff et à la clé', async () => {
    const h = await hashOtpCode(KEY, FAKE_STAFF_ID, '123456');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashOtpCode(KEY, FAKE_STAFF_ID, '123456')).toBe(h);
    expect(await hashOtpCode(KEY, FAKE_STAFF_ID, '123457')).not.toBe(h);
    expect(await hashOtpCode(KEY, '00000000-0000-4000-8000-000000000002', '123456')).not.toBe(h);
    expect(await hashOtpCode('other-key', FAKE_STAFF_ID, '123456')).not.toBe(h);
  });

  it('compare en temps constant', () => {
    expect(timingSafeEqualHex('abcd', 'abcd')).toBe(true);
    expect(timingSafeEqualHex('abcd', 'abce')).toBe(false);
    expect(timingSafeEqualHex('abcd', 'abc')).toBe(false);
  });

  it('la clé de quota ne contient jamais le numéro', async () => {
    const k = await phoneRateLimitKey(KEY, FAKE_PHONE);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).not.toContain('690000001');
  });
});

describe('evaluateOtpAttempt', () => {
  const row = (over: Partial<{ expires_at: string; attempts: number; consumed_at: string | null }> = {}) => ({
    expires_at: new Date(NOW.getTime() + OTP_TTL_MS).toISOString(),
    attempts: 0,
    consumed_at: null,
    ...over,
  });

  it('ok si le code correspond et que tout est valide', () => {
    expect(evaluateOtpAttempt(row(), true, NOW)).toBe('ok');
  });
  it('invalid si le code ne correspond pas', () => {
    expect(evaluateOtpAttempt(row(), false, NOW)).toBe('invalid');
  });
  it('missing sans ligne', () => {
    expect(evaluateOtpAttempt(null, true, NOW)).toBe('missing');
  });
  it('consumed prime sur tout', () => {
    expect(evaluateOtpAttempt(row({ consumed_at: NOW.toISOString() }), true, NOW)).toBe('consumed');
  });
  it('expired à l’échéance exacte', () => {
    expect(evaluateOtpAttempt(row({ expires_at: NOW.toISOString() }), true, NOW)).toBe('expired');
  });
  it('too_many_attempts même avec le bon code', () => {
    expect(evaluateOtpAttempt(row({ attempts: OTP_MAX_ATTEMPTS }), true, NOW)).toBe('too_many_attempts');
    expect(evaluateOtpAttempt(row({ attempts: OTP_MAX_ATTEMPTS - 1 }), true, NOW)).toBe('ok');
  });
});

describe('canResendOtp', () => {
  it('bloque avant le délai, autorise après', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(canResendOtp(null, NOW)).toBe(true);
    expect(canResendOtp(at(OTP_RESEND_COOLDOWN_MS - 1), NOW)).toBe(false);
    expect(canResendOtp(at(OTP_RESEND_COOLDOWN_MS), NOW)).toBe(true);
    expect(canResendOtp('pas une date', NOW)).toBe(true);
  });
});

describe('message et événement notify', () => {
  it('message : titre en gras, code, durée, aucun emoji', () => {
    const text = buildOtpMessage('012345');
    expect(text.startsWith('*')).toBe(true);
    expect(text).toContain('*012345*');
    expect(text).toContain('5 minutes');
    expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);
  });

  it('événement v1 avec id sha256 stable par ligne OTP', async () => {
    const input = {
      dedupeKey: 'staff-enroll:otp-1',
      recipient: FAKE_PHONE,
      text: 'x',
      now: NOW,
      expiresAt: new Date(NOW.getTime() + OTP_TTL_MS),
    };
    const ev = await buildWhatsappDirectEvent(input);
    expect(ev).toMatchObject({ version: 1, project: 'xeption', recipient: FAKE_PHONE, message: { text: 'x' } });
    expect(ev.id).toMatch(/^[0-9a-f]{64}$/);
    expect((await buildWhatsappDirectEvent(input)).id).toBe(ev.id);
    expect((await buildWhatsappDirectEvent({ ...input, dedupeKey: 'staff-enroll:otp-2' })).id).not.toBe(ev.id);
    expect(ev.expiresAt).toBe('2026-11-28T10:05:00.000Z');
  });
});

describe('anti-énumération', () => {
  it('une seule réponse, figée', () => {
    expect(ENROLL_START_ACCEPTED).toEqual({ status: 'sent_if_known' });
    expect(Object.isFrozen(ENROLL_START_ACCEPTED)).toBe(true);
  });

  it('padResponseTime attend le reliquat seulement', async () => {
    const sleep = vi.fn(async () => {});
    await padResponseTime(1000, 900, sleep, () => 1200);
    expect(sleep).toHaveBeenCalledWith(700);
    sleep.mockClear();
    await padResponseTime(1000, 900, sleep, () => 2000);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('parsers de corps', () => {
  it('start', () => {
    expect(parseStartBody({ name: ' Paul ', phone: '690000001' })).toEqual({
      ok: true,
      value: { name: 'Paul', phone: FAKE_PHONE },
    });
    expect(parseStartBody(null)).toEqual({ ok: false, code: 'invalid_body' });
    expect(parseStartBody({ name: 'Paul', phone: '1' })).toEqual({ ok: false, code: 'invalid_phone' });
    expect(parseStartBody({ name: '  ', phone: '690000001' })).toEqual({ ok: false, code: 'invalid_name' });
  });

  it('verify', () => {
    expect(parseVerifyBody({ phone: FAKE_PHONE, code: '000123' })).toEqual({
      ok: true,
      value: { phone: FAKE_PHONE, code: '000123' },
    });
    expect(parseVerifyBody({ phone: FAKE_PHONE, code: '12345' })).toEqual({ ok: false, code: 'invalid_code' });
    expect(parseVerifyBody({ phone: FAKE_PHONE, code: 123456 })).toEqual({ ok: false, code: 'invalid_code' });
  });

  it('complete', () => {
    const deviceId = '3f2a9c1e-0000-4000-8000-00000000beef';
    expect(
      parseCompleteBody({ deviceId, storeId: FAKE_STORE_ID.toUpperCase(), appVersion: ' 1.0.0 ', platform: 'android' }),
    ).toEqual({ ok: true, value: { deviceId, storeId: FAKE_STORE_ID, appVersion: '1.0.0', platform: 'android' } });
    expect(parseCompleteBody({ deviceId, platform: 'symbian' })).toEqual({
      ok: true,
      value: { deviceId, storeId: null, appVersion: null, platform: null },
    });
    expect(parseCompleteBody({ deviceId: 'short' })).toEqual({ ok: false, code: 'invalid_device' });
    expect(parseCompleteBody({ deviceId, storeId: 'boutique-1' })).toEqual({ ok: false, code: 'invalid_store' });
  });

  it('deviceId : 8 à 64 caractères sûrs', () => {
    expect(isValidDeviceId('abcd1234')).toBe(true);
    expect(isValidDeviceId('a'.repeat(65))).toBe(false);
    expect(isValidDeviceId("abcd1234'; drop")).toBe(false);
  });
});

describe('isAuthUserBanned', () => {
  it('banni seulement si la date est future', () => {
    expect(isAuthUserBanned(null, NOW)).toBe(false);
    expect(isAuthUserBanned('2026-11-27T00:00:00Z', NOW)).toBe(false);
    expect(isAuthUserBanned('2126-01-01T00:00:00Z', NOW)).toBe(true);
  });
});

describe('écart de boutique : alerte direction', () => {
  const OTHER_STORE_ID = '00000000-0000-4000-8000-0000000000bb';

  it("alerte quand la boutique déclarée diffère de celle en base, la première fois", () => {
    expect(
      shouldAlertStoreMismatch({ declaredStoreId: OTHER_STORE_ID, staffStoreId: FAKE_STORE_ID, previousDeclaredStoreId: null }),
    ).toBe(true);
  });

  it("n'alerte pas si la boutique correspond, si rien n'est déclaré, ou si l'écart a déjà été signalé", () => {
    expect(
      shouldAlertStoreMismatch({ declaredStoreId: FAKE_STORE_ID, staffStoreId: FAKE_STORE_ID, previousDeclaredStoreId: null }),
    ).toBe(false);
    expect(shouldAlertStoreMismatch({ declaredStoreId: null, staffStoreId: FAKE_STORE_ID, previousDeclaredStoreId: null })).toBe(
      false,
    );
    expect(
      shouldAlertStoreMismatch({
        declaredStoreId: OTHER_STORE_ID,
        staffStoreId: FAKE_STORE_ID,
        previousDeclaredStoreId: OTHER_STORE_ID,
      }),
    ).toBe(false);
  });

  it('alerte un staff sans boutique enregistrée qui en déclare une', () => {
    expect(
      shouldAlertStoreMismatch({ declaredStoreId: OTHER_STORE_ID, staffStoreId: null, previousDeclaredStoreId: undefined }),
    ).toBe(true);
  });

  it('message : titre en gras, sans emoji, dit que rien n\'est modifié', () => {
    const text = buildStoreMismatchMessage({
      staffName: 'Vendeur Test',
      declaredStoreName: 'Boutique B',
      expectedStoreName: null,
    });
    expect(text.startsWith('*Xeption Staff : boutique différente déclarée*')).toBe(true);
    expect(text).toContain('*Boutique B*');
    expect(text).toContain('Boutique enregistrée : aucune.');
    expect(text).toContain("Rien n'a été modifié");
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('clé de dédoublonnage distincte par destinataire et par boutique', () => {
    const a = storeMismatchDedupeKey(FAKE_STAFF_ID, 'device-0001', OTHER_STORE_ID, '+237690000002');
    expect(storeMismatchDedupeKey(FAKE_STAFF_ID, 'device-0001', OTHER_STORE_ID, '+237690000002')).toBe(a);
    expect(storeMismatchDedupeKey(FAKE_STAFF_ID, 'device-0001', OTHER_STORE_ID, '+237690000003')).not.toBe(a);
    expect(storeMismatchDedupeKey(FAKE_STAFF_ID, 'device-0001', FAKE_STORE_ID, '+237690000002')).not.toBe(a);
  });

  it('rôles direction alignés sur is_direction_staff()', () => {
    expect([...DIRECTION_ROLES].sort()).toEqual(['direction', 'super_admin']);
  });
});
