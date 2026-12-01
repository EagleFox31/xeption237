/**
 * Lock-Pay — logique FCM PURE (aucun réseau, aucun import Deno/Vite).
 *
 * Étape 1 du plan « soft lock renforcé » (cf. docs/engineering/plan-verrou-renforce-sequence.md).
 * Ce module ne contient QUE :
 *   1. le contrat des data-messages FCM (type → charge), que l'app Android reproduit à l'identique ;
 *   2. la preuve d'enregistrement device→backend du jeton FCM (HMAC du device_secret, domaine séparé) ;
 *   3. le mapping data-message → action, miroir serveur du code Android (donc testable sans appareil).
 *
 * Il n'ouvre AUCUN socket : l'envoi réel (OAuth + HTTP v1) vit dans `lockPayFcmTransport.ts`, pour
 * garder cette logique testable en pur et respecter la frontière « core / adaptateur » (RAIDER E).
 *
 * ⚠️ Un data-message FCM n'est PAS une notification visible : c'est une charge silencieuse remise au
 * service de l'app, jamais affichée à l'écran. Le code de déblocage y voyage donc dans le canal
 * silencieux (TLS), consommé par programme et validé HORS LIGNE par `LockController` — jamais montré.
 * C'est le même code que l'opérateur dicterait par SMS/appel : parité de canal, zéro nouveau secret,
 * et le HMAC hors ligne reste la source de vérité (FCM n'est qu'un transport, jamais une dépendance dure).
 */

import { signContextHex, timingSafeEqualStrings } from './lockPayCode.ts';

/** Types d'action poussés à l'appareil. Contrat partagé avec `LockPayMessagingService.kt`. */
export type DeviceActionType = 'unlock' | 'lock' | 'config' | 'ping-version';

/** Charge d'un data-message FCM : FCM n'accepte QUE des valeurs chaîne dans `data`. */
export type FcmDataPayload = Record<string, string>;

export interface UnlockPushParams {
  /** Code de déblocage hors ligne (sortie de `generateUnlockCode`) — jamais journalisé. */
  code: string;
  durationDays: number;
  coveredUntilDay: number;
  /** Date lisible de fin de couverture (YYYY-MM-DD), pour l'UI de l'app. */
  expiresOn: string;
}

export interface ConfigPushParams {
  digits: number;
  durations: readonly number[];
}

/**
 * Horodatage d'émission (ms epoch) ajouté à chaque message : FCM peut redélivrer un message, l'app
 * déduplique sur (type + issued_at). Injectable pour les tests.
 */
function stamp(nowMs: number): string {
  return String(nowMs);
}

/** Déverrouillage poussé : transporte le code hors ligne dans le canal data silencieux. */
export function buildUnlockMessage(params: UnlockPushParams, nowMs: number = Date.now()): FcmDataPayload {
  if (!params.code) throw new Error('code requis');
  return {
    type: 'unlock',
    code: params.code,
    duration_days: String(params.durationDays),
    covered_until_day: String(params.coveredUntilDay),
    expires_on: params.expiresOn,
    issued_at: stamp(nowMs),
  };
}

/** Verrouillage poussé : demande à l'app de réappliquer l'état verrouillé maintenant. */
export function buildLockMessage(nowMs: number = Date.now()): FcmDataPayload {
  return { type: 'lock', issued_at: stamp(nowMs) };
}

/** Config poussée : met à jour digits / durées autorisées côté app sans ré-enrôlement. */
export function buildConfigMessage(params: ConfigPushParams, nowMs: number = Date.now()): FcmDataPayload {
  if (!Number.isInteger(params.digits) || params.digits < 6 || params.digits > 8) {
    throw new Error('digits doit être un entier entre 6 et 8');
  }
  const durations = params.durations.filter((d) => Number.isInteger(d) && d > 0);
  if (durations.length === 0) throw new Error('durations requis');
  return {
    type: 'config',
    digits: String(params.digits),
    durations: durations.join(','),
    issued_at: stamp(nowMs),
  };
}

/** Heartbeat : demande à l'app d'annoncer sa version (prépare l'étape 3 « update in-app »). */
export function buildPingVersionMessage(nowMs: number = Date.now()): FcmDataPayload {
  return { type: 'ping-version', issued_at: stamp(nowMs) };
}

// ── Preuve d'enregistrement du jeton FCM (device → backend) ───────────────────
//
// FCM introduit le PREMIER appel device→backend du cycle de vie (en phase 0 le téléphone ne parle
// jamais au backend). Il faut donc authentifier l'appareil. On réutilise le `device_secret` existant
// (zéro nouveau secret) : l'appareil signe un contexte avec sa clé HMAC, le backend recalcule après
// déchiffrement. Le `day` borne la fenêtre de rejeu d'une preuve capturée à ~1 jour.
//
// ⚠️ Séparation de domaine : préfixe `LOCKPAY-FCMREG1|` DISTINCT de `LOCKPAY1|` (codes de déblocage),
// pour qu'une preuve d'enregistrement ne puisse jamais être réinterprétée en code, ni l'inverse.

export const FCM_REGISTRATION_PREFIX = 'LOCKPAY-FCMREG1';

/** Contexte canonique signé pour enregistrer un jeton FCM. Miroir exact côté Android. */
export function fcmRegistrationContext(deviceId: string, fcmToken: string, day: number): string {
  if (!deviceId) throw new Error('deviceId requis');
  if (!fcmToken) throw new Error('fcmToken requis');
  if (!Number.isInteger(day)) throw new Error('day doit être un entier');
  return `${FCM_REGISTRATION_PREFIX}|${deviceId}|${fcmToken}|${day}`;
}

/** Preuve HMAC (hex) calculée par l'APPAREIL (ou les tests) pour s'enregistrer. */
export function signFcmRegistration(
  deviceSecret: string,
  deviceId: string,
  fcmToken: string,
  day: number,
): Promise<string> {
  return signContextHex(deviceSecret, fcmRegistrationContext(deviceId, fcmToken, day));
}

export interface VerifyRegistrationParams {
  deviceId: string;
  fcmToken: string;
  day: number;
  proof: string;
  deviceSecret: string;
  /** Jour courant (défaut : maintenant). Injectable pour les tests. */
  nowDay?: number;
  /** Tolérance d'horloge en jours (défaut 1 : hier/aujourd'hui/demain acceptés). */
  slackDays?: number;
}

export type RegistrationRefusal = 'stale_day' | 'bad_proof';

export interface RegistrationVerdict {
  valid: boolean;
  reason?: RegistrationRefusal;
}

/** Vérifie côté backend la preuve de possession du device_secret pour enregistrer le jeton FCM. */
export async function verifyFcmRegistration(params: VerifyRegistrationParams): Promise<RegistrationVerdict> {
  const { deviceId, fcmToken, day, proof, deviceSecret } = params;
  const { nowDay = Math.floor(Date.now() / 86_400_000), slackDays = 1 } = params;
  if (!Number.isInteger(day) || Math.abs(day - nowDay) > slackDays) {
    return { valid: false, reason: 'stale_day' };
  }
  const expected = await signFcmRegistration(deviceSecret, deviceId, fcmToken, day);
  return timingSafeEqualStrings(expected, proof)
    ? { valid: true }
    : { valid: false, reason: 'bad_proof' };
}

// ── Mapping data-message → action (miroir serveur du mapping Android, donc testable) ──────────────

export interface ParsedUnlockAction {
  type: 'unlock';
  code: string;
  durationDays: number;
  coveredUntilDay: number;
  expiresOn: string;
}
export interface ParsedLockAction { type: 'lock'; }
export interface ParsedConfigAction { type: 'config'; digits: number; durations: number[]; }
export interface ParsedPingVersionAction { type: 'ping-version'; }

export type ParsedDeviceAction =
  | ParsedUnlockAction
  | ParsedLockAction
  | ParsedConfigAction
  | ParsedPingVersionAction;

/**
 * Transforme une charge data FCM reçue en action typée, comme le fera `LockPayMessagingService.kt`.
 * Renvoie `null` pour un message inconnu / malformé (l'app l'ignore sans crash). Pure et exhaustive :
 * elle documente et verrouille le contrat des deux côtés.
 */
export function parseDeviceAction(data: FcmDataPayload | null | undefined): ParsedDeviceAction | null {
  if (!data || typeof data.type !== 'string') return null;
  switch (data.type as DeviceActionType) {
    case 'unlock': {
      const code = (data.code ?? '').trim();
      const durationDays = Number(data.duration_days);
      const coveredUntilDay = Number(data.covered_until_day);
      if (!code || !Number.isInteger(durationDays) || durationDays <= 0 || !Number.isInteger(coveredUntilDay)) {
        return null;
      }
      return { type: 'unlock', code, durationDays, coveredUntilDay, expiresOn: (data.expires_on ?? '').trim() };
    }
    case 'lock':
      return { type: 'lock' };
    case 'config': {
      const digits = Number(data.digits);
      const durations = (data.durations ?? '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (!Number.isInteger(digits) || digits < 6 || digits > 8 || durations.length === 0) return null;
      return { type: 'config', digits, durations };
    }
    case 'ping-version':
      return { type: 'ping-version' };
    default:
      return null;
  }
}
