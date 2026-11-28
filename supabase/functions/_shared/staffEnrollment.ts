/**
 * Enrôlement OTP de l'app Android staff : règles pures, sans réseau ni base.
 *
 * Un vendeur s'identifie par nom + numéro ; un code à 6 chiffres envoyé sur
 * WhatsApp prouve qu'il possède la ligne. Les Edge Functions `staff-enroll-*`
 * orchestrent les effets (base, notify, auth) autour de ces fonctions.
 *
 * Compatible Deno (Edge Functions) et Node (Vitest) : Web Crypto uniquement.
 */

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Délai minimal entre deux envois au même staff (l'app affiche « renvoyer » après ce délai). */
export const OTP_RESEND_COOLDOWN_MS = 60_000;
/** Les lignes expirées depuis plus longtemps sont purgées à chaque demande. */
export const OTP_PURGE_AFTER_MS = 24 * 60 * 60_000;
/**
 * Durée minimale de réponse de `staff-enroll-start` : un numéro inconnu répond
 * aussi lentement qu'un numéro connu (envoi WhatsApp), pour ne rien révéler.
 */
export const START_MIN_RESPONSE_MS = 900;

export const NOTIFY_PROJECT = 'xeption';
export const DEFAULT_NOTIFY_DIRECT_URL =
  'https://trigenys-notify-staging-api.lawrynnjennifer.workers.dev/v1/dispatch/xeption/whatsapp-direct';

/** Réponse unique de `staff-enroll-start`, que le staff existe ou non (anti-énumération). */
export const ENROLL_START_ACCEPTED = Object.freeze({ status: 'sent_if_known' as const });

const CAMEROON_PREFIX = '+237';
/** Mobile (6…) ou fixe (2…), 9 chiffres après l'indicatif. */
const CAMEROON_NATIONAL_RE = /^[26]\d{8}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME_LENGTH = 120;
const MAX_APP_VERSION_LENGTH = 32;
const PLATFORMS = ['android', 'ios', 'web'] as const;
export type AppPlatform = (typeof PLATFORMS)[number];

/** Numéro camerounais saisi librement → E.164 (`+2376XXXXXXXX`), sinon `null`. */
export const normalizeCameroonPhone = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/[\s.\-()/]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 12 && digits.startsWith('237')) digits = digits.slice(3);
  return CAMEROON_NATIONAL_RE.test(digits) ? `${CAMEROON_PREFIX}${digits}` : null;
};

/** Nom comparable : minuscules, sans accents ni ponctuation, espaces réduits. */
export const normalizePersonName = (raw: unknown): string => {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
};

const MIN_NAME_TOKEN_LENGTH = 2;

/**
 * Le nom saisi correspond au nom du staff si chacun de ses mots (≥ 2 lettres)
 * figure dans le nom enregistré, dans n'importe quel ordre. « Paul » ou
 * « Mbarga Paul » valident « Paul Mbarga » ; « Pierre » non. Le vrai facteur de
 * preuve reste l'OTP : le nom évite seulement d'envoyer un code au hasard.
 */
export const personNameMatches = (input: unknown, staffName: unknown): boolean => {
  const wanted = normalizePersonName(input).split(' ').filter((t) => t.length >= MIN_NAME_TOKEN_LENGTH);
  if (wanted.length === 0) return false;
  const known = new Set(normalizePersonName(staffName).split(' '));
  return wanted.every((token) => known.has(token));
};

/** Source d'entiers 32 bits uniformes, injectable pour les tests. */
type RandomUint32 = () => number;
const defaultRandomUint32: RandomUint32 = () => crypto.getRandomValues(new Uint32Array(1))[0];

const OTP_MODULUS = 10 ** OTP_LENGTH;
/** Plus grand multiple de 10^6 sous 2^32 : rejeter au-delà évite le biais du modulo. */
const OTP_REJECTION_LIMIT = Math.floor(0x1_0000_0000 / OTP_MODULUS) * OTP_MODULUS;

/** Code à 6 chiffres uniformément tiré (zéros de tête conservés). */
export const generateOtpCode = (randomUint32: RandomUint32 = defaultRandomUint32): string => {
  for (;;) {
    const value = randomUint32();
    if (value < OTP_REJECTION_LIMIT) return String(value % OTP_MODULUS).padStart(OTP_LENGTH, '0');
  }
};

export const isOtpCodeFormat = (raw: unknown): raw is string =>
  typeof raw === 'string' && new RegExp(`^\\d{${OTP_LENGTH}}$`).test(raw);

const encoder = new TextEncoder();
const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

export const sha256Hex = async (value: string): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

export const hmacSha256Hex = async (key: string, value: string): Promise<string> => {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(value)));
};

/** Le hash lie le code au staff : un code ne vaut que pour la ligne de son destinataire. */
export const hashOtpCode = (hmacKey: string, staffId: string, code: string): Promise<string> =>
  hmacSha256Hex(hmacKey, `staff-enroll-otp:v1:${staffId}:${code}`);

/** Comparaison en temps constant de deux chaînes hexadécimales. */
export const timingSafeEqualHex = (a: string, b: string): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/** Clé de quota par téléphone : jamais le numéro en clair dans la table des quotas. */
export const phoneRateLimitKey = (hmacKey: string, e164: string): Promise<string> =>
  hmacSha256Hex(hmacKey, `staff-enroll-phone:v1:${e164}`);

export type OtpRow = {
  expires_at: string;
  attempts: number;
  consumed_at: string | null;
};

export type OtpVerdict = 'ok' | 'invalid' | 'expired' | 'consumed' | 'too_many_attempts' | 'missing';

/**
 * Verdict d'une tentative. `attempts` est la valeur AVANT cette tentative ; la
 * fonction appelante l'incrémente en base quel que soit le verdict, sauf `missing`.
 */
export const evaluateOtpAttempt = (
  row: OtpRow | null,
  codeMatches: boolean,
  now: Date = new Date(),
): OtpVerdict => {
  if (!row) return 'missing';
  if (row.consumed_at) return 'consumed';
  if (Date.parse(row.expires_at) <= now.getTime()) return 'expired';
  if (row.attempts >= OTP_MAX_ATTEMPTS) return 'too_many_attempts';
  return codeMatches ? 'ok' : 'invalid';
};

/** Un nouvel envoi est permis si le dernier code date d'au moins le délai de renvoi. */
export const canResendOtp = (lastCreatedAt: string | null | undefined, now: Date = new Date()): boolean => {
  if (!lastCreatedAt) return true;
  const last = Date.parse(lastCreatedAt);
  return !Number.isFinite(last) || now.getTime() - last >= OTP_RESEND_COOLDOWN_MS;
};

/** Message WhatsApp : titre en gras, aucun emoji, aucun nom ni lien. */
export const buildOtpMessage = (code: string, ttlMs: number = OTP_TTL_MS): string =>
  [
    '*Xeption Staff : code de connexion*',
    '',
    `Votre code : *${code}*`,
    `Il expire dans ${Math.round(ttlMs / 60_000)} minutes.`,
    "Ne le communiquez à personne, même à un collègue. Si vous n'avez rien demandé, ignorez ce message.",
  ].join('\n');

export type WhatsappDirectEvent = {
  version: 1;
  project: string;
  id: string;
  occurredAt: string;
  expiresAt: string;
  recipient: string;
  message: { text: string };
};

/**
 * Événement `whatsapp-direct` de Trigenys Notify. L'id dérive de `dedupeKey`
 * (ligne OTP, écart de boutique…) : un renvoi du même événement est dédoublonné côté notify.
 */
export const buildWhatsappDirectEvent = async (input: {
  dedupeKey: string;
  recipient: string;
  text: string;
  now: Date;
  expiresAt: Date;
}): Promise<WhatsappDirectEvent> => ({
  version: 1,
  project: NOTIFY_PROJECT,
  id: await sha256Hex(input.dedupeKey),
  occurredAt: input.now.toISOString(),
  expiresAt: input.expiresAt.toISOString(),
  recipient: input.recipient,
  message: { text: input.text },
});

/** Rôles qui reçoivent les alertes de l'app staff (même liste que `is_direction_staff()`). */
export const DIRECTION_ROLES: readonly string[] = ['direction', 'super_admin'];
/** Durée de validité de l'alerte d'écart de boutique côté notify. */
export const STORE_MISMATCH_ALERT_TTL_MS = 24 * 60 * 60_000;

/**
 * Alerte la direction seulement si la boutique déclarée diffère de `staff.store_id`
 * ET qu'elle change par rapport à la dernière déclaration de cet appareil
 * (un réenrôlement identique ne renvoie rien).
 */
export const shouldAlertStoreMismatch = (input: {
  declaredStoreId: string | null;
  staffStoreId: string | null;
  previousDeclaredStoreId: string | null | undefined;
}): boolean =>
  Boolean(input.declaredStoreId) &&
  input.declaredStoreId !== input.staffStoreId &&
  input.declaredStoreId !== input.previousDeclaredStoreId;

/** Clé de dédoublonnage : un même écart (staff, appareil, boutique) n'est envoyé qu'une fois par destinataire. */
export const storeMismatchDedupeKey = (staffId: string, deviceId: string, storeId: string, recipient: string): string =>
  `staff-store-mismatch:${staffId}:${deviceId}:${storeId}:${recipient}`;

/** Message direction : titre en gras, aucun emoji. Le changement n'est PAS appliqué. */
export const buildStoreMismatchMessage = (input: {
  staffName: string;
  declaredStoreName: string;
  expectedStoreName: string | null;
}): string =>
  [
    '*Xeption Staff : boutique différente déclarée*',
    '',
    `${input.staffName} vient d'activer l'app et déclare travailler à : *${input.declaredStoreName}*.`,
    `Boutique enregistrée : ${input.expectedStoreName ?? 'aucune'}.`,
    "Rien n'a été modifié. Si c'est correct, mettez à jour sa fiche staff dans l'ERP.",
  ].join('\n');

export type Parsed<T> = { ok: true; value: T } | { ok: false; code: string };

const asRecord = (body: unknown): Record<string, unknown> | null =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;

export const parseStartBody = (body: unknown): Parsed<{ name: string; phone: string }> => {
  const b = asRecord(body);
  if (!b) return { ok: false, code: 'invalid_body' };
  const phone = normalizeCameroonPhone(b.phone);
  if (!phone) return { ok: false, code: 'invalid_phone' };
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, MAX_NAME_LENGTH) : '';
  if (!normalizePersonName(name)) return { ok: false, code: 'invalid_name' };
  return { ok: true, value: { name, phone } };
};

export const isValidDeviceId = (raw: unknown): raw is string => typeof raw === 'string' && DEVICE_ID_RE.test(raw);

export const parseVerifyBody = (body: unknown): Parsed<{ phone: string; code: string }> => {
  const b = asRecord(body);
  if (!b) return { ok: false, code: 'invalid_body' };
  const phone = normalizeCameroonPhone(b.phone);
  if (!phone) return { ok: false, code: 'invalid_phone' };
  if (!isOtpCodeFormat(b.code)) return { ok: false, code: 'invalid_code' };
  return { ok: true, value: { phone, code: b.code } };
};

export const parseCompleteBody = (
  body: unknown,
): Parsed<{ deviceId: string; storeId: string | null; appVersion: string | null; platform: AppPlatform | null }> => {
  const b = asRecord(body);
  if (!b) return { ok: false, code: 'invalid_body' };
  if (!isValidDeviceId(b.deviceId)) return { ok: false, code: 'invalid_device' };
  let storeId: string | null = null;
  if (b.storeId != null && b.storeId !== '') {
    if (typeof b.storeId !== 'string' || !UUID_RE.test(b.storeId)) return { ok: false, code: 'invalid_store' };
    storeId = b.storeId.toLowerCase();
  }
  const appVersion =
    typeof b.appVersion === 'string' && b.appVersion.trim() ? b.appVersion.trim().slice(0, MAX_APP_VERSION_LENGTH) : null;
  const platform = (PLATFORMS as readonly string[]).includes(b.platform as string) ? (b.platform as AppPlatform) : null;
  return { ok: true, value: { deviceId: b.deviceId, storeId, appVersion, platform } };
};

/** Utilisateur auth désactivé par la direction (`banned_until` dans le futur). */
export const isAuthUserBanned = (bannedUntil: string | null | undefined, now: Date = new Date()): boolean => {
  if (!bannedUntil) return false;
  const until = Date.parse(bannedUntil);
  return Number.isFinite(until) && until > now.getTime();
};

/** Attend que la réponse ait duré au moins `minMs` depuis `startedAt`. */
export const padResponseTime = async (
  startedAt: number,
  minMs: number = START_MIN_RESPONSE_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
): Promise<void> => {
  const remaining = minMs - (now() - startedAt);
  if (remaining > 0) await sleep(remaining);
};
