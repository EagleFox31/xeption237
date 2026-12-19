import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALLOWED_DURATIONS,
  dayIndex,
  findValidUnlockCode,
  generateUnlockCode,
  isCoverageActive,
  nextCoveredUntilDay,
  validateUnlockCode,
} from '../supabase/functions/_shared/lockPayCode';

// Données fictives — aucun secret réel, aucun appareil réel.
const DEVICE_ID = '11111111-2222-3333-4444-555555555555';
const DEVICE_SECRET = 'fixture-secret-ne-pas-utiliser-en-prod';
const NOW_DAY = 20_420; // index de jour arbitraire et stable pour les tests

describe('génération de code', () => {
  it('produit un code de la longueur demandée (6 à 8 chiffres)', async () => {
    for (const digits of [6, 7, 8]) {
      const code = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay: NOW_DAY + 7, durationDays: 7 }, digits);
      expect(code).toMatch(new RegExp(`^\\d{${digits}}$`));
    }
  });

  it('est déterministe : mêmes entrées → même code', async () => {
    const params = { deviceId: DEVICE_ID, coveredUntilDay: NOW_DAY + 14, durationDays: 14 };
    const a = await generateUnlockCode(DEVICE_SECRET, params);
    const b = await generateUnlockCode(DEVICE_SECRET, params);
    expect(a).toBe(b);
  });

  it('change avec la période, la durée, le secret et l’appareil', async () => {
    const base = { deviceId: DEVICE_ID, coveredUntilDay: NOW_DAY + 7, durationDays: 7 };
    const ref = await generateUnlockCode(DEVICE_SECRET, base);
    expect(await generateUnlockCode(DEVICE_SECRET, { ...base, coveredUntilDay: NOW_DAY + 8 })).not.toBe(ref);
    expect(await generateUnlockCode(DEVICE_SECRET, { ...base, durationDays: 14 })).not.toBe(ref);
    expect(await generateUnlockCode('autre-secret', base)).not.toBe(ref);
    expect(await generateUnlockCode(DEVICE_SECRET, { ...base, deviceId: 'autre-device' })).not.toBe(ref);
  });

  it('rejette les paramètres invalides', async () => {
    await expect(generateUnlockCode('', { deviceId: DEVICE_ID, coveredUntilDay: 1, durationDays: 7 })).rejects.toThrow();
    await expect(generateUnlockCode(DEVICE_SECRET, { deviceId: '', coveredUntilDay: 1, durationDays: 7 })).rejects.toThrow();
    await expect(generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay: 1, durationDays: 0 })).rejects.toThrow();
    await expect(generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay: 1, durationDays: 7 }, 5)).rejects.toThrow();
    await expect(generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay: 1, durationDays: 7 }, 9)).rejects.toThrow();
  });
});

describe('validation exacte', () => {
  it('valide le bon code et refuse un code erroné', async () => {
    const params = { deviceId: DEVICE_ID, coveredUntilDay: NOW_DAY + 7, durationDays: 7 };
    const code = await generateUnlockCode(DEVICE_SECRET, params);
    expect(await validateUnlockCode(DEVICE_SECRET, code, params)).toBe(true);
    expect(await validateUnlockCode(DEVICE_SECRET, '00000000', params)).toBe(false);
    expect(await validateUnlockCode(DEVICE_SECRET, ` ${code} `, params)).toBe(true); // tolère les espaces
  });
});

describe('période de couverture serveur (monotonie)', () => {
  it('démarre depuis aujourd’hui pour un appareil neuf', () => {
    expect(nextCoveredUntilDay(7, NOW_DAY, -1)).toBe(NOW_DAY + 7);
  });

  it('prolonge depuis la dernière couverture si elle est future', () => {
    const prev = NOW_DAY + 5;
    expect(nextCoveredUntilDay(7, NOW_DAY, prev)).toBe(prev + 7); // empilement, toujours > prev
  });

  it('repart d’aujourd’hui si la dernière couverture est déjà passée', () => {
    const prev = NOW_DAY - 10;
    expect(nextCoveredUntilDay(30, NOW_DAY, prev)).toBe(NOW_DAY + 30);
  });
});

describe('validation hors ligne (recherche + anti-rejeu + expiration)', () => {
  it('retrouve la période couverte sans la connaître à l’avance', async () => {
    const coveredUntilDay = NOW_DAY + 7;
    const code = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay, durationDays: 7 });
    const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, code, { nowDay: NOW_DAY, lastCoveredUntilDay: -1 });
    expect(res.valid).toBe(true);
    expect(res.coveredUntilDay).toBe(coveredUntilDay);
    expect(res.durationDays).toBe(7);
  });

  it('refuse un code dont la couverture n’est pas postérieure à la dernière validée (anti-rejeu)', async () => {
    const coveredUntilDay = NOW_DAY + 7;
    const code = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay, durationDays: 7 });
    // L'app a déjà validé jusqu'à NOW_DAY + 7 : rejouer le même code est refusé.
    const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, code, { nowDay: NOW_DAY, lastCoveredUntilDay: coveredUntilDay });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('replayed');
  });

  it('accepte une nouvelle couverture plus lointaine après une validée', async () => {
    const first = NOW_DAY + 7;
    const second = NOW_DAY + 14;
    const code2 = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay: second, durationDays: 7 });
    const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, code2, { nowDay: NOW_DAY, lastCoveredUntilDay: first });
    expect(res.valid).toBe(true);
    expect(res.coveredUntilDay).toBe(second);
  });

  it('refuse un code dont la seule correspondance est déjà expirée', async () => {
    // Code émis pour une couverture passée, saisi trop tard.
    const coveredUntilDay = NOW_DAY - 3;
    const code = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay, durationDays: 7 });
    const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, code, { nowDay: NOW_DAY, lastCoveredUntilDay: -1 });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('expired');
  });

  it('refuse un code inconnu (no_match)', async () => {
    const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, '12345678', { nowDay: NOW_DAY, lastCoveredUntilDay: -1 });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('no_match');
  });

  it('couvre les durées autorisées par défaut', async () => {
    for (const durationDays of DEFAULT_ALLOWED_DURATIONS) {
      const coveredUntilDay = NOW_DAY + durationDays;
      const code = await generateUnlockCode(DEVICE_SECRET, { deviceId: DEVICE_ID, coveredUntilDay, durationDays });
      const res = await findValidUnlockCode(DEVICE_ID, DEVICE_SECRET, code, { nowDay: NOW_DAY, lastCoveredUntilDay: -1 });
      expect(res.valid).toBe(true);
      expect(res.durationDays).toBe(durationDays);
    }
  });
});

describe('utilitaires de période', () => {
  it('isCoverageActive se re-bloque après la période', () => {
    expect(isCoverageActive(NOW_DAY + 1, NOW_DAY)).toBe(true);
    expect(isCoverageActive(NOW_DAY, NOW_DAY)).toBe(true);
    expect(isCoverageActive(NOW_DAY - 1, NOW_DAY)).toBe(false);
  });

  it('dayIndex est un entier croissant avec le temps', () => {
    expect(dayIndex(0)).toBe(0);
    expect(dayIndex(86_400_000)).toBe(1);
    expect(dayIndex(86_400_000 * 100 + 5)).toBe(100);
  });
});
