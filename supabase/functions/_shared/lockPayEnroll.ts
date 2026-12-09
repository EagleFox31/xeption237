/**
 * Lock-Pay — logique PURE de l'enrôlement d'un appareil (répartition d'échéancier, payload PROV1,
 * validation des saisies opérateur).
 *
 * Frontière d'exécution : ce module n'utilise AUCUN import distant (pas de `npm:`, pas d'`https:`,
 * pas de type Deno), uniquement du TypeScript standard. Il tourne donc à l'identique côté Edge
 * Function (`enroll_device`), côté bot (`telegramLockPayEnroll.ts`) et en Node (Vitest). Ne pas y
 * ajouter d'import avec effet de bord réseau/plateforme — sinon on casse la testabilité croisée.
 *
 * Parité de provisioning : la répartition et le format de payload reproduisent EXACTEMENT le script
 * hors-bande `scripts/provision-lock-pay-device.mjs` (mêmes arrondis, même format PROV1), pour que
 * l'app scanne un payload cohérent quelle que soit la source.
 */

import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "./lockPayCode.ts";

export const PROV_PAYLOAD_PREFIX = "LOCKPAY-PROV1";
export const DEFAULT_CURRENCY = "XAF";

/** Préfixe du QR d'identité AFFICHÉ par le téléphone neuf (écran « Étape 1 »), sans aucun secret. */
export const DEVID_PAYLOAD_PREFIX = "LOCKPAY-DEVID1";

/** Préfixe du QR d'appairage AFFICHÉ par le bot (flux push), sans aucun secret : `LOCKPAY-PAIR1|{pairCode}`. */
export const PAIR_PAYLOAD_PREFIX = "LOCKPAY-PAIR1";

/**
 * Alphabet du pairCode : [0-9A-Z] privé des caractères ambigus (I, O, 0, 1). Exactement 32 symboles
 * → 5 bits chacun, et 256 % 32 === 0 donc le tirage par `getRandomValues % 32` est NON biaisé.
 */
const PAIR_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** Longueur du pairCode : 12 symboles × 5 bits = 60 bits d'entropie (secret court anti-devinette). */
export const PAIR_CODE_LENGTH = 12;

/**
 * Génère un pairCode aléatoire cryptographique (12 chars, alphabet non ambigu, ~60 bits).
 * Pur : s'appuie sur `globalThis.crypto.getRandomValues` (présent en Deno et Node ≥ 18, donc Vitest).
 * Le code sert de secret d'autorisation de l'endpoint anon `lockpay_announce` (usage unique + TTL).
 */
export function generatePairCode(length: number = PAIR_CODE_LENGTH): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += PAIR_CODE_ALPHABET[bytes[i] % PAIR_CODE_ALPHABET.length];
  }
  return out;
}

/** Valide la forme d'un pairCode reçu (longueur + alphabet). Rejette tout le reste (anti-injection). */
export function isValidPairCode(value: unknown): boolean {
  const v = String(value ?? "").trim();
  if (v.length !== PAIR_CODE_LENGTH) return false;
  for (const ch of v) {
    if (!PAIR_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export interface DeviceIdentity {
  /** UUID stable généré et persisté par le téléphone. Devient la clé de l'appareil (device.id). */
  deviceId: string;
  /** Modèle lisible, ex. « Samsung SM-A125F » (déjà assaini côté app : aucun `|`). */
  model: string;
  /** Version Android, ex. « 13 » (libre, informatif). */
  androidRelease: string;
  /** Version de l'app, ex. « 0.1.0 » (libre, informatif). */
  appVersion: string;
}

/**
 * Valide un UUID (8-4-4-4-12 hex). Le `deviceId` DOIT en être un : la colonne `lock_pay.device.id`
 * est de type `uuid`, un insert avec un id non-UUID serait rejeté par Postgres à l'exécution.
 */
export function isLikelyUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? "").trim());
}

/**
 * Parse le QR d'identité `LOCKPAY-DEVID1|{deviceId}|{model}|{androidRelease}|{appVersion}`.
 * Réplique le parseur de référence de l'app (DeviceIdentity.kt) : split sur `|`, préfixe exact,
 * 5 champs. En plus, on exige un `deviceId` au format UUID (contrainte DB : device.id est `uuid`).
 * Renvoie null si le payload n'est pas un identity valide (l'opérateur bascule alors en saisie manuelle).
 *
 * CONTRAINTE CRITIQUE : le `deviceId` ici est repris VERBATIM par le backend — comme clé
 * d'enregistrement de l'appareil ET comme deviceId signé dans le HMAC des codes de déblocage.
 * Ne jamais en forger un autre, sinon aucun code ne débloquera l'appareil.
 */
export function parseDeviceIdentity(text: string): DeviceIdentity | null {
  const parts = String(text ?? "").trim().split("|");
  if (parts.length !== 5) return null;
  if (parts[0] !== DEVID_PAYLOAD_PREFIX) return null;
  const deviceId = parts[1].trim();
  const model = parts[2].trim();
  const androidRelease = parts[3].trim();
  const appVersion = parts[4].trim();
  if (!isLikelyUuid(deviceId)) return null;
  if (model.length < 2) return null;
  return { deviceId, model, androidRelease, appVersion };
}

/** Nombres de tranches proposés par le bot (boutons). 1 = paiement comptant tracé. */
export const INSTALLMENT_COUNT_CHOICES = [1, 2, 3, 4, 6] as const;

const MS_PER_DAY = 86_400_000;
export const INSTALLMENT_STEP_DAYS = 30; // une échéance tous les 30 jours
const ROUND_TO_XAF = 500; // arrondi des tranches intermédiaires

export interface InstallmentRow {
  /** Date d'échéance au format ISO court (YYYY-MM-DD, UTC). */
  due_date: string;
  /** Montant dû de la tranche, en FCFA (entier). */
  amount_due_xaf: number;
}

/**
 * Répartit `total` FCFA en `n` tranches mensuelles (une tous les 30 j, la 1ʳᵉ à +30 j de `soldAt`).
 * Les tranches intermédiaires sont arrondies à 500 ; la DERNIÈRE absorbe le reste pour que la somme
 * des tranches = `total` exactement (pas de perte ni de dépassement). `soldAt` injecté pour les tests.
 */
export function splitInstallments(total: number, n: number, soldAt: Date): InstallmentRow[] {
  if (!Number.isFinite(total) || total <= 0) throw new Error("total_invalid");
  if (!Number.isInteger(n) || n <= 0) throw new Error("installment_count_invalid");

  const part = Math.round((total / n) / ROUND_TO_XAF) * ROUND_TO_XAF;
  const rows: InstallmentRow[] = [];
  for (let i = 0; i < n; i++) {
    const due = new Date(soldAt);
    due.setUTCDate(due.getUTCDate() + INSTALLMENT_STEP_DAYS * (i + 1));
    const amount = i === n - 1 ? total - part * (n - 1) : part;
    rows.push({ due_date: due.toISOString().slice(0, 10), amount_due_xaf: amount });
  }
  return rows;
}

export interface ProvPayloadInput {
  deviceId: string;
  /** Chaîne base64url du secret (matériel de clé HMAC, utilisé verbatim côté app). */
  deviceSecret: string;
  digits?: number;
  durations?: readonly number[];
  /** Montant total optionnel → forme à 7 champs (rétro-compatible). */
  amount?: number | null;
  currency?: string;
}

/**
 * Construit le payload PROV1 scanné par l'app :
 *   LOCKPAY-PROV1|{deviceId}|{deviceSecret}|{digits}|{durationsCsv}[|{montant}|{devise}]
 * 5 champs (sans montant) ou 7 champs (avec montant+devise). L'app accepte les deux (rétro-compat).
 */
export function buildProvPayload(input: ProvPayloadInput): string {
  const digits = input.digits ?? DEFAULT_CODE_DIGITS;
  const durations = input.durations ?? DEFAULT_ALLOWED_DURATIONS;
  const base = [
    PROV_PAYLOAD_PREFIX,
    input.deviceId,
    input.deviceSecret,
    String(digits),
    durations.join(","),
  ];
  if (input.amount != null && Number.isFinite(input.amount) && input.amount > 0) {
    base.push(String(Math.round(input.amount)), input.currency ?? DEFAULT_CURRENCY);
  }
  return base.join("|");
}

// ── Validation des saisies opérateur (toutes pures) ──────────────────────────

export interface FieldResult {
  ok: boolean;
  value?: string;
  error?: string;
}

/** Nom ou référence client : au moins 2 caractères non vides (snapshot dénormalisé). */
export function validateName(text: string): FieldResult {
  const value = (text ?? "").trim().replace(/\s+/g, " ");
  if (value.length < 2) return { ok: false, error: "too_short" };
  if (value.length > 120) return { ok: false, value: value.slice(0, 120), error: "too_long" };
  return { ok: true, value };
}

/** Modèle d'appareil : au moins 2 caractères. */
export function validateModel(text: string): FieldResult {
  return validateName(text);
}

/**
 * IMEI : 14 à 16 chiffres (tolérance autour de 15), espaces/tirets ignorés. L'opérateur peut passer
 * l'étape en tapant « - » ou « skip » → valeur vide (IMEI facultatif, simple snapshot).
 */
export function validateImei(text: string): FieldResult {
  const raw = (text ?? "").trim();
  if (raw === "-" || raw.toLowerCase() === "skip" || raw.toLowerCase() === "passer") {
    return { ok: true, value: "" };
  }
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 14 || digits.length > 16) return { ok: false, error: "imei_invalid" };
  return { ok: true, value: digits };
}

/**
 * Montant FCFA : accepte « 135000 », « 135 000 », « 135.000 », « 135k », « 1,35m ». Renvoie un
 * entier > 0, ou null si non reconnu. (Parseur local pour garder le module sans dépendance.)
 */
export function parseAmountXaf(text: string): number | null {
  const raw = (text ?? "").trim().toLowerCase().replace(/\s/g, "").replace(/fcfa|xaf|f/g, "");
  if (!raw) return null;
  const mult = raw.endsWith("m") ? 1_000_000 : raw.endsWith("k") ? 1_000 : 1;
  const numPart = mult === 1 ? raw : raw.slice(0, -1);
  // Séparateurs de milliers (point/virgule) ou décimale : on normalise sur un point décimal.
  let normalized = numPart;
  if (mult === 1) {
    // Pas de suffixe : point/virgule = séparateur de milliers → on les retire.
    normalized = numPart.replace(/[.,]/g, "");
  } else {
    // Suffixe k/m : une virgule/point éventuelle est une décimale (ex. 1,35m).
    normalized = numPart.replace(",", ".");
  }
  const n = Number(normalized);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * mult);
}

/** Nombre de tranches : doit faire partie des choix proposés. */
export function parseInstallmentCount(value: unknown): number | null {
  const n = Number(value);
  return (INSTALLMENT_COUNT_CHOICES as readonly number[]).includes(n) ? n : null;
}
