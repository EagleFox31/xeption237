/**
 * Lock-Pay — cœur du code de déblocage hors ligne (HMAC time-based).
 *
 * Mécanisme (cf. docs faisabilité §3) : un code court dérivé d'un secret partagé par
 * appareil (`device_secret`) et d'une période cible. Le serveur (ou le bot) génère le code ;
 * l'app Android recalcule la MÊME fonction localement et valide SANS réseau.
 *
 * Frontière d'exécution : ce module n'utilise QUE la WebCrypto standard (`globalThis.crypto`),
 * donc il tourne à l'identique côté Deno (Edge Function) et côté app Android/JS, et il est
 * testable directement en Node (Vitest). Aucun import Deno/Vite ici — ne pas en ajouter.
 *
 * Unité de période : index de jour UTC = floor(epoch_ms / 86_400_000). Les deux côtés le
 * calculent depuis l'horloge locale, aucun réseau requis.
 *
 * Anti-rejeu : l'app mémorise la dernière période couverte validée (`lastCoveredUntilDay`)
 * et refuse tout code dont la couverture n'est pas STRICTEMENT postérieure (pas de rejeu, pas
 * de recul). Expiration : passé `coveredUntilDay`, l'app se re-bloque toute seule.
 */

/** Longueur par défaut du code saisi (6 à 8 chiffres acceptés ; défaut 8 pour l'entropie). */
export const DEFAULT_CODE_DIGITS = 8;

/** Durées de déblocage proposées par défaut (jours) — le serveur peut en imposer d'autres. */
export const DEFAULT_ALLOWED_DURATIONS = [7, 14, 30] as const;

const MS_PER_DAY = 86_400_000;

export interface UnlockCodeParams {
  /** Identifiant de l'appareil (lie le code à un seul appareil). */
  deviceId: string;
  /** Fin de couverture, en index de jour UTC (période cible). */
  coveredUntilDay: number;
  /** Durée de déblocage en jours (liée dans le HMAC pour éviter toute réinterprétation). */
  durationDays: number;
}

/** Index de jour UTC pour un instant donné (défaut : maintenant). Injectable pour les tests. */
export function dayIndex(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / MS_PER_DAY);
}

/** La couverture est-elle encore active à `nowDay` ? (re-blocage automatique au-delà). */
export function isCoverageActive(coveredUntilDay: number, nowDay: number = dayIndex()): boolean {
  return nowDay <= coveredUntilDay;
}

/**
 * Période de couverture d'un nouveau code, côté serveur. Garantit la monotonie :
 * la couverture est toujours strictement postérieure à la dernière émise (sinon l'app la
 * refuserait en anti-rejeu) et au jour courant. `previousCoveredUntilDay` = max des codes déjà
 * émis pour l'appareil (-1 si aucun).
 */
export function nextCoveredUntilDay(
  durationDays: number,
  nowDay: number = dayIndex(),
  previousCoveredUntilDay = -1,
): number {
  if (!Number.isInteger(durationDays) || durationDays <= 0) {
    throw new Error('durationDays doit être un entier > 0');
  }
  const base = Math.max(nowDay, previousCoveredUntilDay);
  return base + durationDays;
}

const encoder = new TextEncoder();

/** Message canonique signé. Versionné pour pouvoir faire évoluer le format sans ambiguïté. */
function canonicalMessage({ deviceId, coveredUntilDay, durationDays }: UnlockCodeParams): string {
  if (!deviceId) throw new Error('deviceId requis');
  if (!Number.isInteger(coveredUntilDay)) throw new Error('coveredUntilDay doit être un entier');
  if (!Number.isInteger(durationDays) || durationDays <= 0) throw new Error('durationDays doit être un entier > 0');
  return `LOCKPAY1|${deviceId}|${coveredUntilDay}|${durationDays}`;
}

function assertDigits(digits: number): void {
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) {
    throw new Error('digits doit être un entier entre 6 et 8');
  }
}

async function hmacSha256(keyUtf8: string, messageUtf8: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(keyUtf8),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(messageUtf8));
  return new Uint8Array(sig);
}

/** Troncature dynamique façon RFC 4226 (HOTP) → N chiffres décimaux, zéro-paddés. */
function dynamicTruncate(hmac: Uint8Array, digits: number): string {
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const modulo = binary % 10 ** digits;
  return modulo.toString().padStart(digits, '0');
}

/** Comparaison à temps constant (évite les attaques temporelles sur la saisie). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Génère le code (serveur / bot). Ne jamais journaliser la valeur retournée. */
export async function generateUnlockCode(
  deviceSecret: string,
  params: UnlockCodeParams,
  digits: number = DEFAULT_CODE_DIGITS,
): Promise<string> {
  if (!deviceSecret) throw new Error('deviceSecret requis');
  assertDigits(digits);
  const hmac = await hmacSha256(deviceSecret, canonicalMessage(params));
  return dynamicTruncate(hmac, digits);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/**
 * Signature générique d'un message de contexte → HMAC-SHA256 en hex minuscule (64 caractères).
 *
 * Réutilise la MÊME primitive HMAC et le MÊME `device_secret` que le code de déblocage, mais SANS
 * troncature : une preuve d'authentification (ex. enregistrement d'un jeton FCM device→backend)
 * n'est pas un code à saisir, elle a besoin de toute l'entropie. **Séparation de domaine
 * obligatoire** : le `context` doit porter un préfixe distinct de `LOCKPAY1|` (préfixe des codes
 * de déblocage) pour qu'une preuve ne puisse jamais être rejouée comme un code et inversement.
 * Tourne à l'identique Deno/Android/Node (WebCrypto pur). Ne jamais journaliser la valeur.
 */
export async function signContextHex(secret: string, context: string): Promise<string> {
  if (!secret) throw new Error('secret requis');
  if (!context) throw new Error('context requis');
  return bytesToHex(await hmacSha256(secret, context));
}

/** Comparaison à temps constant de deux chaînes (hex / codes). Exportée pour les vérificateurs. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqual((a ?? '').trim(), (b ?? '').trim());
}

/** Valide un code pour des paramètres connus exacts (sans recherche). */
export async function validateUnlockCode(
  deviceSecret: string,
  submittedCode: string,
  params: UnlockCodeParams,
  digits: number = DEFAULT_CODE_DIGITS,
): Promise<boolean> {
  const expected = await generateUnlockCode(deviceSecret, params, digits);
  return timingSafeEqual(expected, (submittedCode ?? '').trim());
}

export interface OfflineValidationOptions {
  /** Index de jour courant (défaut : maintenant). Injectable pour les tests. */
  nowDay?: number;
  /** Dernière période couverte déjà validée (anti-rejeu). -1 = appareil neuf. */
  lastCoveredUntilDay?: number;
  /** Durées autorisées à tester. */
  allowedDurations?: readonly number[];
  /** Marge de recherche au-delà de la plus longue durée (tolère un code émis en avance). */
  slackDays?: number;
  digits?: number;
}

export type OfflineRefusalReason = 'no_match' | 'replayed' | 'expired';

export interface OfflineValidationResult {
  valid: boolean;
  coveredUntilDay?: number;
  durationDays?: number;
  /** Raison du refus (diagnostic hors ligne, jamais le code en clair). */
  reason?: OfflineRefusalReason;
}

/**
 * Validation hors ligne telle que l'app Android la fera : sans connaître la période exacte
 * choisie par le serveur, on recherche la (coveredUntilDay, durationDays) qui reproduit le
 * code, dans une fenêtre bornée, en appliquant l'anti-rejeu et l'expiration.
 *
 * - Anti-rejeu : on n'accepte qu'une couverture STRICTEMENT postérieure à `lastCoveredUntilDay`.
 * - Expiration : on ne cherche pas en dessous de `nowDay` (une couverture passée ne débloque pas).
 * Un code valide mais déjà consommé (couverture ≤ dernière validée) est refusé `replayed` ;
 * un code dont la seule correspondance serait expirée est refusé `expired`.
 */
export async function findValidUnlockCode(
  deviceId: string,
  deviceSecret: string,
  submittedCode: string,
  options: OfflineValidationOptions = {},
): Promise<OfflineValidationResult> {
  const {
    nowDay = dayIndex(),
    lastCoveredUntilDay = -1,
    allowedDurations = DEFAULT_ALLOWED_DURATIONS,
    slackDays = 2,
    digits = DEFAULT_CODE_DIGITS,
  } = options;

  const code = (submittedCode ?? '').trim();
  if (!deviceId) throw new Error('deviceId requis');
  const maxDuration = Math.max(...allowedDurations);
  const upperBound = nowDay + maxDuration + slackDays;

  // Fenêtre bornée autour de `nowDay` : assez large pour reconnaître un code légitime, un rejeu
  // (couverture ≤ dernière validée) ou une couverture juste expirée, sans balayer tout l'axe du
  // temps. Un code hors de cette fenêtre est un « no_match ».
  const scanLowerBound = nowDay - maxDuration - slackDays;
  let replayHit = false;
  let expiredHit = false;

  for (const durationDays of allowedDurations) {
    for (let coveredUntilDay = scanLowerBound; coveredUntilDay <= upperBound; coveredUntilDay++) {
      const expected = await generateUnlockCode(deviceSecret, { deviceId, coveredUntilDay, durationDays }, digits);
      if (!timingSafeEqual(expected, code)) continue;
      if (coveredUntilDay <= lastCoveredUntilDay) {
        replayHit = true;
        continue;
      }
      if (coveredUntilDay < nowDay) {
        expiredHit = true;
        continue;
      }
      return { valid: true, coveredUntilDay, durationDays };
    }
  }

  if (replayHit) return { valid: false, reason: 'replayed' };
  if (expiredHit) return { valid: false, reason: 'expired' };
  return { valid: false, reason: 'no_match' };
}
