/**
 * Lock-Pay — chiffrement au repos du `device_secret` (Deno / Edge Function).
 *
 * Le `device_secret` est le cœur de la sécurité du déblocage : il n'est jamais stocké en clair
 * en base ni journalisé. On le chiffre côté application (AES-256-GCM, WebCrypto) avec une clé
 * d'application `LOCK_PAY_SECRET_KEY` qui vit UNIQUEMENT dans l'environnement (secret Edge
 * Function / env ops), jamais en base. Ainsi une fuite de la base seule ne révèle aucun secret.
 *
 * Format stocké (colonne `device.device_secret_encrypted`, type text) :
 *   base64( iv(12 octets) || ciphertext+tag )
 *
 * ⚠️ Miroir Node : `scripts/lib/lockPaySecret.mjs` implémente le MÊME schéma pour le seed.
 * Tout changement ici doit être répercuté là-bas (test croisé : tests/lock-pay-secret.test.ts).
 */

const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  // btoa est disponible en Deno et en Node 16+.
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Dérive une clé AES-256 depuis la passphrase (SHA-256 de la passphrase UTF-8). */
async function deriveKey(passphrase: string): Promise<CryptoKey> {
  if (!passphrase) throw new Error('LOCK_PAY_SECRET_KEY manquante');
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(passphrase));
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Chiffre un secret en clair → chaîne base64 stockable. */
export async function encryptDeviceSecret(plaintext: string, passphrase: string): Promise<string> {
  const key = await deriveKey(passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext)),
  );
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return toBase64(packed);
}

/** Déchiffre la chaîne base64 stockée → secret en clair (à ne jamais journaliser). */
export async function decryptDeviceSecret(stored: string, passphrase: string): Promise<string> {
  const key = await deriveKey(passphrase);
  const packed = fromBase64(stored);
  const iv = packed.slice(0, IV_BYTES);
  const cipher = packed.slice(IV_BYTES);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return decoder.decode(plain);
}
