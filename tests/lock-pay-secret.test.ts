import { describe, expect, it } from 'vitest';
import {
  decryptDeviceSecret as decDeno,
  encryptDeviceSecret as encDeno,
} from '../supabase/functions/_shared/lockPaySecret';
import {
  decryptDeviceSecret as decNode,
  encryptDeviceSecret as encNode,
} from '../scripts/lib/lockPaySecret.mjs';

const PASS = 'clé-application-fictive-pour-les-tests';
const SECRET = 'device-secret-fictif-abcDEF123';

describe('chiffrement device_secret (AES-256-GCM)', () => {
  it('fait un aller-retour chiffrer/déchiffrer (Deno)', async () => {
    const enc = await encDeno(SECRET, PASS);
    expect(enc).not.toContain(SECRET); // jamais en clair
    expect(await decDeno(enc, PASS)).toBe(SECRET);
  });

  it('produit un chiffré différent à chaque appel (IV aléatoire)', async () => {
    expect(await encDeno(SECRET, PASS)).not.toBe(await encDeno(SECRET, PASS));
  });

  it('échoue au déchiffrement avec une mauvaise clé', async () => {
    const enc = await encDeno(SECRET, PASS);
    await expect(decDeno(enc, 'mauvaise-clé')).rejects.toBeTruthy();
  });

  it('refuse une passphrase vide', async () => {
    await expect(encDeno(SECRET, '')).rejects.toThrow();
  });

  // Test croisé anti-dérive : le miroir Node (seed) et le module Deno (Edge) sont compatibles.
  it('Node chiffre → Deno déchiffre', async () => {
    const enc = await encNode(SECRET, PASS);
    expect(await decDeno(enc, PASS)).toBe(SECRET);
  });

  it('Deno chiffre → Node déchiffre', async () => {
    const enc = await encDeno(SECRET, PASS);
    expect(await decNode(enc, PASS)).toBe(SECRET);
  });
});
