/**
 * Lock-Pay — chiffrement au repos du `device_secret` (Node, pour le seed).
 *
 * MIROIR de `supabase/functions/_shared/lockPaySecret.ts` (frontière Node vs Deno : pas d'import
 * croisé). Même schéma AES-256-GCM / WebCrypto, même format `base64(iv(12) || ciphertext+tag)`,
 * pour qu'un secret chiffré par le seed soit déchiffrable par l'Edge Function.
 *
 * Test croisé anti-dérive : tests/lock-pay-secret.test.ts.
 */
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const subtle = globalThis.crypto.subtle;

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function deriveKey(passphrase) {
  if (!passphrase) throw new Error('LOCK_PAY_SECRET_KEY manquante');
  const material = await subtle.digest('SHA-256', encoder.encode(passphrase));
  return subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptDeviceSecret(plaintext, passphrase) {
  const key = await deriveKey(passphrase);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext)),
  );
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return toBase64(packed);
}

export async function decryptDeviceSecret(stored, passphrase) {
  const key = await deriveKey(passphrase);
  const packed = fromBase64(stored);
  const iv = packed.slice(0, IV_BYTES);
  const cipher = packed.slice(IV_BYTES);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return decoder.decode(plain);
}
