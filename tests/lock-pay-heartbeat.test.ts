import { describe, expect, it } from 'vitest';
import {
  HEARTBEAT_PREFIX,
  heartbeatContext,
  signHeartbeat,
  verifyHeartbeat,
} from '../supabase/functions/_shared/lockPayHeartbeat';
import { signContextHex } from '../supabase/functions/_shared/lockPayCode';

// Données fictives — aucun secret réel, aucun appareil réel.
const DEVICE_ID = '11111111-2222-3333-4444-555555555555';
const DEVICE_SECRET = 'fixture-secret-ne-pas-utiliser-en-prod';
const INSTALLED_VERSION = 3;
const NOW_MS = 1_765_000_000_000; // horodatage stable
const NOW_DAY = Math.floor(NOW_MS / 86_400_000);

// ── Contrat du contexte signé ─────────────────────────────────────────────────

describe('heartbeatContext', () => {
  it('produit le format canonique LOCKPAY-HB1|{deviceId}|{version}|{day}', () => {
    expect(heartbeatContext('dev-abc', 2, 20000)).toBe('LOCKPAY-HB1|dev-abc|2|20000');
    expect(HEARTBEAT_PREFIX).toBe('LOCKPAY-HB1');
  });

  it('rejette un deviceId vide', () => {
    expect(() => heartbeatContext('', 2, 20000)).toThrow();
  });

  it('rejette une version non entière ou négative', () => {
    expect(() => heartbeatContext('dev-abc', 1.5, 20000)).toThrow();
    expect(() => heartbeatContext('dev-abc', -1, 20000)).toThrow();
  });

  it('rejette un day non entier', () => {
    expect(() => heartbeatContext('dev-abc', 2, 1.5)).toThrow();
  });
});

// ── Vecteur HMAC croisé avec le serveur (parité byte-for-byte avec Android) ─────
// Généré hors-ligne :
//   printf '%s' "LOCKPAY-HB1|dev-abc|2|20000" | openssl dgst -sha256 -hmac "test-secret-123" -r
// Le miroir Kotlin (LockPayFcm.signContextHex) DOIT reproduire cette valeur exacte.

describe('vecteur de parité serveur ↔ Android', () => {
  const CTX = 'LOCKPAY-HB1|dev-abc|2|20000';
  const SECRET = 'test-secret-123';
  const EXPECTED_HEX = '7c61871f27f8687d921c72434a1c474bb7d5564407c564c7155cf39626156283';

  it('signContextHex reproduit le vecteur openssl', async () => {
    expect(await signContextHex(SECRET, CTX)).toBe(EXPECTED_HEX);
  });

  it('signHeartbeat reproduit le même vecteur via le builder de contexte', async () => {
    expect(await signHeartbeat(SECRET, 'dev-abc', 2, 20000)).toBe(EXPECTED_HEX);
  });
});

// ── Vérification serveur ────────────────────────────────────────────────────────

describe('verifyHeartbeat', () => {
  it('accepte une preuve valide (round-trip sign → verify)', async () => {
    const proof = await signHeartbeat(DEVICE_SECRET, DEVICE_ID, INSTALLED_VERSION, NOW_DAY);
    const verdict = await verifyHeartbeat({
      deviceId: DEVICE_ID,
      installedVersionCode: INSTALLED_VERSION,
      day: NOW_DAY,
      proof,
      deviceSecret: DEVICE_SECRET,
      nowDay: NOW_DAY,
    });
    expect(verdict).toEqual({ valid: true });
  });

  it('rejette un mauvais secret (bad_proof)', async () => {
    const proof = await signHeartbeat('mauvais-secret', DEVICE_ID, INSTALLED_VERSION, NOW_DAY);
    const verdict = await verifyHeartbeat({
      deviceId: DEVICE_ID,
      installedVersionCode: INSTALLED_VERSION,
      day: NOW_DAY,
      proof,
      deviceSecret: DEVICE_SECRET,
      nowDay: NOW_DAY,
    });
    expect(verdict).toEqual({ valid: false, reason: 'bad_proof' });
  });

  it('rejette un deviceId différent (bad_proof)', async () => {
    const proof = await signHeartbeat(DEVICE_SECRET, 'autre-device', INSTALLED_VERSION, NOW_DAY);
    const verdict = await verifyHeartbeat({
      deviceId: DEVICE_ID,
      installedVersionCode: INSTALLED_VERSION,
      day: NOW_DAY,
      proof,
      deviceSecret: DEVICE_SECRET,
      nowDay: NOW_DAY,
    });
    expect(verdict).toEqual({ valid: false, reason: 'bad_proof' });
  });

  it('rejette une version signée différente de la version annoncée (bad_proof)', async () => {
    const proof = await signHeartbeat(DEVICE_SECRET, DEVICE_ID, INSTALLED_VERSION + 1, NOW_DAY);
    const verdict = await verifyHeartbeat({
      deviceId: DEVICE_ID,
      installedVersionCode: INSTALLED_VERSION,
      day: NOW_DAY,
      proof,
      deviceSecret: DEVICE_SECRET,
      nowDay: NOW_DAY,
    });
    expect(verdict).toEqual({ valid: false, reason: 'bad_proof' });
  });

  it('rejette un jour périmé hors fenêtre ±1 (stale_day)', async () => {
    const staleDay = NOW_DAY - 5;
    const proof = await signHeartbeat(DEVICE_SECRET, DEVICE_ID, INSTALLED_VERSION, staleDay);
    const verdict = await verifyHeartbeat({
      deviceId: DEVICE_ID,
      installedVersionCode: INSTALLED_VERSION,
      day: staleDay,
      proof,
      deviceSecret: DEVICE_SECRET,
      nowDay: NOW_DAY,
    });
    expect(verdict).toEqual({ valid: false, reason: 'stale_day' });
  });

  it('accepte hier et demain (tolérance ±1 jour)', async () => {
    for (const offset of [-1, 1]) {
      const day = NOW_DAY + offset;
      const proof = await signHeartbeat(DEVICE_SECRET, DEVICE_ID, INSTALLED_VERSION, day);
      const verdict = await verifyHeartbeat({
        deviceId: DEVICE_ID,
        installedVersionCode: INSTALLED_VERSION,
        day,
        proof,
        deviceSecret: DEVICE_SECRET,
        nowDay: NOW_DAY,
      });
      expect(verdict).toEqual({ valid: true });
    }
  });
});
