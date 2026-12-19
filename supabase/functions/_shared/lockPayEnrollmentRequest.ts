/**
 * Lock-Pay — logique PURE de la file d'enrôlement modèle B (1 scan = QR d'install app).
 *
 * Aucune dépendance Deno/npm/Supabase ici : seulement du TS standard → identique Deno/Node/vitest,
 * testable sans réseau. Les I/O (lecture/écriture `enrollment_request`, notif Telegram) vivent dans
 * les edge functions ; ce module ne fait que DÉCIDER quoi faire à partir de l'état courant.
 *
 * Invariant : rien ici n'engage de verrou, de secret HMAC ni de tranche. Le `claim_secret` traité ici
 * est un simple jeton de PROPRIÉTÉ DE SESSION DE FILE (anti-usurpation du deviceId en attente), distinct
 * du `device_secret` (clé HMAC, toujours mintée serveur au Confirm Direction).
 */

// TTL de la file : l'appareil attend la Direction (bien plus long que les 30 min d'un pairing modèle A).
export const ENROLL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000; // ~24 h

// Troncatures des infos appareil (jamais un secret) — mêmes bornes que le contrat d'annonce modèle A.
export const MODEL_MAX_LEN = 120;
export const RELEASE_MAX_LEN = 40;
export const APP_MAX_LEN = 40;

// Bornes du jeton de session (haute entropie généré on-device). Assez large pour un base64/hex de 16+ o.
export const CLAIM_SECRET_MIN_LEN = 16;
export const CLAIM_SECRET_MAX_LEN = 512;

// (c) socle anti-spam : plafond de CRÉATIONS de lignes (= notifs Direction) par IP et par fenêtre.
// Ne s'applique qu'aux nouveaux deviceId ; une re-annonce d'un deviceId existant n'est jamais plafonnée.
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 h
export const RATE_LIMIT_MAX_NEW_PER_IP = 20;

export type EnrollRequestStatus = "announced" | "ready" | "consumed" | "expired" | "rejected";

/** Coupe une chaîne à `max` caractères ; `undefined`/vide → `null` (colonne nullable). */
export function truncateOrNull(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** Jeton de session : chaîne non vide de longueur plausible (ni PII, ni secret HMAC). */
export function isValidClaimSecret(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= CLAIM_SECRET_MIN_LEN &&
    value.length <= CLAIM_SECRET_MAX_LEN
  );
}

/**
 * (b) filtre bon marché : secret d'install embarqué dans le build, vérifié AVANT toute écriture/notif.
 * `expected` vide/absent → fonctionnalité désactivée (on laisse passer). Défense en profondeur, pas une auth
 * (extractible de l'APK) — à assumer comme tel.
 */
export function installSecretOk(expected: string | undefined | null, provided: string | undefined | null): boolean {
  const exp = (expected ?? "").trim();
  if (!exp) return true; // non configuré → filtre inactif
  return (provided ?? "").trim() === exp;
}

/**
 * Anti-usurpation du polling/ack (modèle B) : le `claim_secret` posé à l'annonce doit correspondre
 * à chaque requête `provision_status`. Frontière DISTINCTE du secret d'install (b) : le claim_secret
 * ne signe rien (ce n'est pas la clé HMAC), il garde seulement l'accès à la session d'enrôlement.
 * `stored` vide/absent → session legacy sans jeton : on laisse passer (rien à usurper encore).
 */
export function claimSecretMatches(
  stored: string | undefined | null,
  provided: string | undefined | null,
): boolean {
  const s = (stored ?? "").trim();
  if (!s) return true; // aucun jeton enregistré → pas d'anti-usurpation possible
  return (provided ?? "").trim() === s;
}

/** Vrai si une CRÉATION supplémentaire dépasse le plafond par IP (socle (c)). */
export function isRateLimited(recentNewCountForIp: number, max = RATE_LIMIT_MAX_NEW_PER_IP): boolean {
  return recentNewCountForIp >= max;
}

/**
 * Liste de blocage par IP (config `LOCK_PAY_BLOCKED_IPS`, adresses séparées par des virgules).
 * Liste vide/absente → rien de bloqué. Frein contre une source de spam connue, pas une authentification.
 */
export function isBlockedIp(blockedList: string | undefined | null, ip: string | undefined | null): boolean {
  const target = (ip ?? "").trim();
  if (!target) return false;
  return (blockedList ?? "").split(",").some((entry) => entry.trim() === target);
}

/** Id court pour la notif Direction (lisibilité ; jamais de PII). */
export function shortDeviceId(deviceId: string): string {
  return deviceId.slice(0, 8);
}

export interface ExistingEnrollRequest {
  status: EnrollRequestStatus;
  claimSecret: string | null;
  announceCount: number;
  expiresAtMs: number;
}

export interface AnnounceInput {
  claimSecret: string | null;
}

/**
 * Décision pure d'une annonce modèle B, à partir de la ligne existante (ou `null`) et de l'instant.
 *
 * - `claim_mismatch` : la ligne existe, un `claim_secret` y est enregistré et l'entrant diffère →
 *   409 (un autre installeur ne peut pas écraser un deviceId en attente).
 * - `insert`  : aucune ligne → créer `announced` + notifier la Direction.
 * - `refresh` : ligne `announced` non expirée → bump compteur + `last_announce_at`, NE PAS re-notifier.
 * - `reopen`  : ligne `expired`/`rejected` (ou `announced` dont le TTL est dépassé) → ré-ouvrir + re-notifier.
 * - `already_provisioned` : ligne `ready`/`consumed` → l'app doit poller `provision_status`, pas re-annoncer.
 */
export type AnnounceDecision =
  | { kind: "claim_mismatch" }
  | { kind: "insert"; expiresAtMs: number }
  | { kind: "refresh"; nextAnnounceCount: number }
  | { kind: "reopen"; nextAnnounceCount: number; expiresAtMs: number }
  | { kind: "already_provisioned"; status: EnrollRequestStatus };

export function planAnnounce(
  existing: ExistingEnrollRequest | null,
  input: AnnounceInput,
  nowMs: number,
): AnnounceDecision {
  if (!existing) {
    return { kind: "insert", expiresAtMs: nowMs + ENROLL_REQUEST_TTL_MS };
  }

  // Anti-usurpation : si un jeton est enregistré, l'entrant doit matcher — quel que soit le statut.
  if (existing.claimSecret && input.claimSecret !== existing.claimSecret) {
    return { kind: "claim_mismatch" };
  }

  // Un `announced` dont le TTL est dépassé est effectivement expiré (le balayage peut n'avoir pas tourné).
  const effectiveStatus: EnrollRequestStatus =
    existing.status === "announced" && nowMs >= existing.expiresAtMs ? "expired" : existing.status;

  switch (effectiveStatus) {
    case "announced":
      return { kind: "refresh", nextAnnounceCount: existing.announceCount + 1 };
    case "expired":
    case "rejected":
      return {
        kind: "reopen",
        nextAnnounceCount: existing.announceCount + 1,
        expiresAtMs: nowMs + ENROLL_REQUEST_TTL_MS,
      };
    case "ready":
    case "consumed":
      return { kind: "already_provisioned", status: effectiveStatus };
  }
}
