import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CURRENCY,
  DEVID_PAYLOAD_PREFIX,
  INSTALLMENT_COUNT_CHOICES,
  PROV_PAYLOAD_PREFIX,
  buildProvPayload,
  isLikelyUuid,
  parseAmountXaf,
  parseDeviceIdentity,
  parseInstallmentCount,
  splitInstallments,
  validateImei,
  validateModel,
  validateName,
  PAIR_CODE_LENGTH,
  generatePairCode,
  isValidPairCode,
} from '../supabase/functions/_shared/lockPayEnroll';

// Données fictives — aucun secret réel, aucun appareil réel, aucun IMEI réel.
const SOLD_AT = new Date('2026-01-10T08:00:00.000Z');
const DEVICE_ID = '11111111-2222-3333-4444-555555555555';
const DEVICE_SECRET = 'fixture-base64url-secret-ne-pas-utiliser';

describe('splitInstallments — répartition d\'échéancier', () => {
  it('la somme des tranches = total exactement (pas de perte ni dépassement)', () => {
    for (const total of [135_000, 100_000, 99_999, 250_000, 60_000]) {
      for (const n of INSTALLMENT_COUNT_CHOICES) {
        const rows = splitInstallments(total, n, SOLD_AT);
        const sum = rows.reduce((acc, r) => acc + r.amount_due_xaf, 0);
        expect(sum).toBe(total);
      }
    }
  });

  it('produit exactement n tranches', () => {
    for (const n of INSTALLMENT_COUNT_CHOICES) {
      expect(splitInstallments(120_000, n, SOLD_AT)).toHaveLength(n);
    }
  });

  it('arrondit les tranches intermédiaires à 500 ; la dernière absorbe le reste', () => {
    const rows = splitInstallments(100_000, 3, SOLD_AT); // 33333.33 → 33500 arrondi
    const part = rows[0].amount_due_xaf;
    expect(part % 500).toBe(0);
    expect(rows[0].amount_due_xaf).toBe(part);
    expect(rows[1].amount_due_xaf).toBe(part);
    // dernière = total - part*(n-1)
    expect(rows[2].amount_due_xaf).toBe(100_000 - part * 2);
  });

  it('échéances espacées de 30 jours, la 1ʳᵉ à +30 j de la vente', () => {
    const rows = splitInstallments(90_000, 3, SOLD_AT);
    expect(rows[0].due_date).toBe('2026-02-09'); // +30 j
    expect(rows[1].due_date).toBe('2026-03-11'); // +60 j
    expect(rows[2].due_date).toBe('2026-04-10'); // +90 j
  });

  it('cas comptant (n=1) : une seule tranche = total à +30 j', () => {
    const rows = splitInstallments(75_000, 1, SOLD_AT);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_due_xaf).toBe(75_000);
    expect(rows[0].due_date).toBe('2026-02-09');
  });

  it('rejette un total ou un nombre de tranches invalide', () => {
    expect(() => splitInstallments(0, 3, SOLD_AT)).toThrow();
    expect(() => splitInstallments(-100, 3, SOLD_AT)).toThrow();
    expect(() => splitInstallments(100_000, 0, SOLD_AT)).toThrow();
    expect(() => splitInstallments(100_000, 2.5, SOLD_AT)).toThrow();
  });

  it('ne mute pas la date de vente injectée', () => {
    const snapshot = SOLD_AT.getTime();
    splitInstallments(100_000, 6, SOLD_AT);
    expect(SOLD_AT.getTime()).toBe(snapshot);
  });
});

describe('buildProvPayload — format PROV1 scanné par l\'app', () => {
  it('forme à 5 champs sans montant', () => {
    const payload = buildProvPayload({
      deviceId: DEVICE_ID,
      deviceSecret: DEVICE_SECRET,
      digits: 8,
      durations: [7, 14, 30],
    });
    const parts = payload.split('|');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe(PROV_PAYLOAD_PREFIX);
    expect(parts[1]).toBe(DEVICE_ID);
    expect(parts[2]).toBe(DEVICE_SECRET);
    expect(parts[3]).toBe('8');
    expect(parts[4]).toBe('7,14,30');
  });

  it('forme à 7 champs avec montant + devise par défaut', () => {
    const payload = buildProvPayload({
      deviceId: DEVICE_ID,
      deviceSecret: DEVICE_SECRET,
      digits: 8,
      durations: [7, 14, 30],
      amount: 135_000,
    });
    const parts = payload.split('|');
    expect(parts).toHaveLength(7);
    expect(parts[5]).toBe('135000');
    expect(parts[6]).toBe(DEFAULT_CURRENCY);
  });

  it('un montant nul/absent/négatif retombe sur la forme 5 champs (rétro-compat)', () => {
    for (const amount of [undefined, null, 0, -1]) {
      const payload = buildProvPayload({
        deviceId: DEVICE_ID,
        deviceSecret: DEVICE_SECRET,
        amount: amount as number | null | undefined,
      });
      expect(payload.split('|')).toHaveLength(5);
    }
  });

  it('arrondit le montant à l\'entier', () => {
    const payload = buildProvPayload({
      deviceId: DEVICE_ID,
      deviceSecret: DEVICE_SECRET,
      amount: 135_000.7,
    });
    expect(payload.split('|')[5]).toBe('135001');
  });
});

describe('validateName / validateModel', () => {
  it('accepte ≥ 2 caractères et normalise les espaces', () => {
    expect(validateName('  Jean   Paul  ')).toEqual({ ok: true, value: 'Jean Paul' });
    expect(validateModel('iPhone 13')).toEqual({ ok: true, value: 'iPhone 13' });
  });

  it('refuse moins de 2 caractères', () => {
    expect(validateName('a').ok).toBe(false);
    expect(validateName('   ').ok).toBe(false);
  });

  it('tronque au-delà de 120 caractères', () => {
    const res = validateName('x'.repeat(200));
    expect(res.ok).toBe(false);
    expect(res.value).toHaveLength(120);
  });
});

describe('validateImei', () => {
  it('accepte 14 à 16 chiffres, ignore espaces et tirets', () => {
    expect(validateImei('35-680605-12345-6')).toEqual({ ok: true, value: '35680605123456' });
    expect(validateImei('356805061234567').ok).toBe(true);
  });

  it('permet de passer l\'étape (facultatif) → valeur vide', () => {
    for (const skip of ['-', 'skip', 'SKIP', 'passer']) {
      expect(validateImei(skip)).toEqual({ ok: true, value: '' });
    }
  });

  it('refuse un IMEI trop court ou trop long', () => {
    expect(validateImei('123').ok).toBe(false);
    expect(validateImei('1'.repeat(20)).ok).toBe(false);
  });

  // Piège: une chaîne VIDE n'est PAS un token de saut ("-"/skip/passer) → validateImei('') est REJETÉ.
  // Le bot stocke draft.imei = "" quand le staff saute l'étape ; l'edge enroll_device DOIT donc
  // garder l'IMEI vide (ne valider que si non vide) au lieu d'appeler validateImei('') directement,
  // sinon tout enrôlement sans IMEI renvoie imei_invalid → « Donnée invalide ».
  it('rejette la chaîne vide (l\'edge doit traiter "" comme « pas d\'IMEI », pas comme une saisie)', () => {
    expect(validateImei('').ok).toBe(false);
  });
});

describe('parseAmountXaf', () => {
  it('parse les formats courants', () => {
    expect(parseAmountXaf('135000')).toBe(135_000);
    expect(parseAmountXaf('135 000')).toBe(135_000);
    expect(parseAmountXaf('135.000')).toBe(135_000);
    expect(parseAmountXaf('135000 FCFA')).toBe(135_000);
    expect(parseAmountXaf('135k')).toBe(135_000);
    expect(parseAmountXaf('1,35m')).toBe(1_350_000);
    expect(parseAmountXaf('2m')).toBe(2_000_000);
  });

  it('renvoie null pour une saisie non reconnue', () => {
    expect(parseAmountXaf('')).toBeNull();
    expect(parseAmountXaf('abc')).toBeNull();
    expect(parseAmountXaf('0')).toBeNull();
  });
});

describe('isLikelyUuid', () => {
  it('accepte un UUID 8-4-4-4-12 (quelle que soit la casse)', () => {
    expect(isLikelyUuid('11111111-2222-3333-4444-555555555555')).toBe(true);
    expect(isLikelyUuid('3F2A9C7B-1D4E-4A6B-8C9D-0E1F2A3B4C5D')).toBe(true);
    expect(isLikelyUuid('  11111111-2222-3333-4444-555555555555  ')).toBe(true);
  });

  it('refuse tout ce qui n\'est pas un UUID', () => {
    expect(isLikelyUuid('not-a-uuid')).toBe(false);
    expect(isLikelyUuid('11111111222233334444555555555555')).toBe(false); // sans tirets
    expect(isLikelyUuid('11111111-2222-3333-4444-5555555555')).toBe(false); // trop court
    expect(isLikelyUuid('11111111-2222-3333-4444-55555555555g')).toBe(false); // hex invalide
    expect(isLikelyUuid('')).toBe(false);
  });
});

describe('parseDeviceIdentity — QR LOCKPAY-DEVID1 affiché par le téléphone', () => {
  it('parse les 5 champs et renvoie le deviceId VERBATIM', () => {
    const text = `${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|Samsung SM-A125F|13|0.1.0`;
    expect(parseDeviceIdentity(text)).toEqual({
      deviceId: DEVICE_ID,
      model: 'Samsung SM-A125F',
      androidRelease: '13',
      appVersion: '0.1.0',
    });
  });

  it('tolère les espaces de bord et les retours en fin de payload', () => {
    const text = `  ${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|iPhone 13|16|2.0.3\n`;
    expect(parseDeviceIdentity(text)?.deviceId).toBe(DEVICE_ID);
    expect(parseDeviceIdentity(text)?.model).toBe('iPhone 13');
  });

  it('rejette un préfixe erroné, un mauvais nombre de champs ou un deviceId non-UUID', () => {
    expect(parseDeviceIdentity(`LOCKPAY-PROV1|${DEVICE_ID}|m|13|1.0`)).toBeNull(); // mauvais préfixe
    expect(parseDeviceIdentity(`${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|m|13`)).toBeNull(); // 4 champs
    expect(parseDeviceIdentity(`${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|m|13|1.0|extra`)).toBeNull(); // 6 champs
    expect(parseDeviceIdentity(`${DEVID_PAYLOAD_PREFIX}|not-a-uuid|Samsung A15|13|1.0`)).toBeNull();
    expect(parseDeviceIdentity('')).toBeNull();
  });

  it('rejette un modèle vide ou trop court (< 2 caractères)', () => {
    expect(parseDeviceIdentity(`${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}||13|1.0`)).toBeNull();
    expect(parseDeviceIdentity(`${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|A|13|1.0`)).toBeNull();
  });
});

describe('parseInstallmentCount', () => {
  it('accepte uniquement les choix proposés', () => {
    for (const n of INSTALLMENT_COUNT_CHOICES) {
      expect(parseInstallmentCount(n)).toBe(n);
      expect(parseInstallmentCount(String(n))).toBe(n);
    }
  });

  it('rejette tout le reste', () => {
    for (const bad of [0, 5, 7, 12, 'x', null, undefined]) {
      expect(parseInstallmentCount(bad)).toBeNull();
    }
  });
});

describe('generatePairCode / isValidPairCode — flux appairage-push', () => {
  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

  it('génère un code de la bonne longueur, dans l\'alphabet non ambigu', () => {
    for (let i = 0; i < 100; i++) {
      const code = generatePairCode();
      expect(code.length).toBe(PAIR_CODE_LENGTH);
      for (const ch of code) expect(ALPHABET).toContain(ch);
      // Jamais de caractère ambigu (I, O, 0, 1).
      expect(/[IO01]/.test(code)).toBe(false);
    }
  });

  it('un code généré est toujours accepté par isValidPairCode', () => {
    for (let i = 0; i < 50; i++) {
      expect(isValidPairCode(generatePairCode())).toBe(true);
    }
  });

  it('rejette longueur, caractères ambigus/hors alphabet, casse basse et non-string', () => {
    expect(isValidPairCode('23456789ABCD')).toBe(true);
    expect(isValidPairCode('23456789ABC')).toBe(false); // trop court (11)
    expect(isValidPairCode('23456789ABCDE')).toBe(false); // trop long (13)
    expect(isValidPairCode('23456789ABC0')).toBe(false); // 0 ambigu
    expect(isValidPairCode('23456789ABCI')).toBe(false); // I ambigu
    expect(isValidPairCode('23456789abcd')).toBe(false); // minuscules
    expect(isValidPairCode('23456789ABC-')).toBe(false); // symbole
    expect(isValidPairCode(null)).toBe(false);
    expect(isValidPairCode(undefined)).toBe(false);
    expect(isValidPairCode(123456789012)).toBe(false);
  });

  it('entropie : 1000 tirages sans collision (indicatif)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(generatePairCode());
    expect(seen.size).toBe(1000);
  });
});
