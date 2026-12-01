/**
 * Lock-Pay — logique du heartbeat de mise à jour in-app PURE (aucun réseau, aucun import Deno/Vite).
 *
 * Étape 3 du plan « soft lock renforcé ». L'appareil annonce périodiquement sa version installée au
 * backend et prouve son identité en signant un contexte avec son `device_secret` (même mécanisme que
 * l'enregistrement du jeton FCM — zéro nouveau secret). Le backend recalcule la preuve après
 * déchiffrement et, si elle concorde (fenêtre ±1 jour anti-rejeu), répond la cible de mise à jour
 * éventuelle (`target_version_code`, `download_url`).
 *
 * La mise à jour in-app est un ACCÉLÉRATEUR, jamais une dépendance dure : si le heartbeat échoue ou
 * n'est pas branché, le verrou/déverrouillage hors ligne (code HMAC) reste la source de vérité. La
 * DÉCISION de mettre à jour est prise côté app (cœur pur `UpdatePolicy` : monotone, URL https
 * obligatoire, cible null = déjà à jour) — le backend ne fait qu'annoncer la cible publiée.
 *
 * ⚠️ Séparation de domaine : préfixe `LOCKPAY-HB1|` DISTINCT de `LOCKPAY1|` (codes de déblocage) et de
 * `LOCKPAY-FCMREG1|` (enregistrement du jeton). Une preuve de heartbeat ne peut jamais être
 * réinterprétée en code de déblocage ni en preuve d'enregistrement, ni l'inverse.
 *
 * Miroir Kotlin : `core/.../LockPayFcm.kt` (`HEARTBEAT_PREFIX`, `heartbeatContext`). Parité vérifiée
 * par vecteur HMAC openssl croisé (voir tests/lock-pay-heartbeat.test.ts).
 */

import { signContextHex, timingSafeEqualStrings } from './lockPayCode.ts';

/** Préfixe du contexte signé du heartbeat. DISTINCT des codes et de l'enregistrement du jeton. */
export const HEARTBEAT_PREFIX = 'LOCKPAY-HB1';

/**
 * Contexte canonique signé du heartbeat : `LOCKPAY-HB1|{deviceId}|{installedVersionCode}|{day}`.
 * Miroir EXACT côté Android (`LockPayFcm.heartbeatContext`). `day` = index de jour UTC
 * (`dayIndex`), le backend tolère `day ± 1`.
 */
export function heartbeatContext(deviceId: string, installedVersionCode: number, day: number): string {
  if (!deviceId) throw new Error('deviceId requis');
  if (!Number.isInteger(installedVersionCode) || installedVersionCode < 0) {
    throw new Error('installedVersionCode doit être un entier >= 0');
  }
  if (!Number.isInteger(day)) throw new Error('day doit être un entier');
  return `${HEARTBEAT_PREFIX}|${deviceId}|${installedVersionCode}|${day}`;
}

/** Preuve HMAC (hex) calculée par l'APPAREIL (ou les tests) pour annoncer sa version. */
export function signHeartbeat(
  deviceSecret: string,
  deviceId: string,
  installedVersionCode: number,
  day: number,
): Promise<string> {
  return signContextHex(deviceSecret, heartbeatContext(deviceId, installedVersionCode, day));
}

export interface VerifyHeartbeatParams {
  deviceId: string;
  installedVersionCode: number;
  day: number;
  proof: string;
  deviceSecret: string;
  /** Jour courant (défaut : maintenant). Injectable pour les tests. */
  nowDay?: number;
  /** Tolérance d'horloge en jours (défaut 1 : hier/aujourd'hui/demain acceptés). */
  slackDays?: number;
}

export type HeartbeatRefusal = 'stale_day' | 'bad_proof';

export interface HeartbeatVerdict {
  valid: boolean;
  reason?: HeartbeatRefusal;
}

/** Vérifie côté backend la preuve de possession du device_secret pour un heartbeat. */
export async function verifyHeartbeat(params: VerifyHeartbeatParams): Promise<HeartbeatVerdict> {
  const { deviceId, installedVersionCode, day, proof, deviceSecret } = params;
  const { nowDay = Math.floor(Date.now() / 86_400_000), slackDays = 1 } = params;
  if (!Number.isInteger(day) || Math.abs(day - nowDay) > slackDays) {
    return { valid: false, reason: 'stale_day' };
  }
  if (!Number.isInteger(installedVersionCode) || installedVersionCode < 0) {
    return { valid: false, reason: 'bad_proof' };
  }
  const expected = await signHeartbeat(deviceSecret, deviceId, installedVersionCode, day);
  return timingSafeEqualStrings(expected, proof)
    ? { valid: true }
    : { valid: false, reason: 'bad_proof' };
}
