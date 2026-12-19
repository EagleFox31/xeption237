/**
 * Lock-Pay — client de dispatch Telegram interactif via Trigenys Notify (V1), modèle B.
 *
 * ENRICHISSEMENT DU SERVICE TRANSVERSAL (RAIDER reuse-first) : plutôt que de coder un envoi
 * `api.telegram.org` direct dans le produit, on relaie la notif Direction (2 boutons) par Notify,
 * qui émet avec le token du bot Xeption — les `callback_query` reviennent donc au bot émetteur
 * (`telegram-bot-entry`), dont le routage des callbacks reste INCHANGÉ.
 *
 * ⚠️ PRÉPARATION SEULEMENT. Rien ici n'est actif par défaut : l'appelant (`lockpay_announce`) ne
 * bascule sur ce chemin que si le flag `LOCK_PAY_NOTIFY_DISPATCH` est vrai ET que `NOTIFY_BASE_URL`
 * + `XEPTION_NOTIFY_INGEST_KEY` (credential producteur Xeption EXISTANT, réutilisé — reuse-first) sont
 * configurés. Tant que le cutover n'est pas validé (Anjl), le chemin direct (`LOCK_PAY_DIRECTION_CHAT_ID`)
 * reste le défaut.
 *
 * Frontières : ce module ne connaît ni le token bot ni l'identité Telegram — c'est Notify qui émet.
 * L'appelant n'envoie JAMAIS token/identité/URL/reply_markup : seulement texte + boutons + destinataire.
 *
 * Partie PURE (testable, sans réseau) en haut ; I/O (resolver destinataires, POST + outbox) en bas.
 */

import type { createClient } from "npm:@supabase/supabase-js@2";

type Supabase = ReturnType<typeof createClient>;

// ── Contrat V1 (constantes) ──────────────────────────────────────────────────
export const NOTIFY_DISPATCH_VERSION = 1 as const;
export const NOTIFY_DISPATCH_PROJECT = "xeption" as const;
export const NOTIFY_DISPATCH_PATH = "/v1/dispatch/xeption/telegram" as const;

// Échéance du dispatch : bornée à ≤ 24 h par le contrat. 6 h suffit pour une action Direction.
export const DISPATCH_EXPIRY_MS = 6 * 60 * 60 * 1000;
// Texte borné (le contrat exige un texte plain borné ; Telegram plafonne ~4096, on reste court).
export const DISPATCH_TEXT_MAX = 900;

// Quotas appliqués par Notify (ledger D1, PR #79) : 60/h par projet + 10/h par destinataire. Un rejet
// quota local = HTTP 429 + `Retry-After: 60`, DISTINCT du 429 Telegram. Côté source : throttle du
// fanout pour rester sous le quota projet + backoff. Les replays (même id) sont hors quota.
export const MAX_DISPATCH_RETRY = 3;        // retries sur 429 confirmé uniquement
export const FANOUT_THROTTLE_MS = 350;      // throttle entre destinataires (fanout)
export const BACKOFF_429_BASE_MS = 500;     // backoff exponentiel de base sur 429 (style Telegram)
// Plafond du respect de `Retry-After` EN REQUÊTE : l'annonce ne doit jamais bloquer longtemps. Au-delà,
// on arrête les retries en requête (ligne outbox laissée en `retry` pour une réconciliation ultérieure)
// plutôt que de dormir 60 s dans l'Edge Function.
export const RETRY_AFTER_CAP_MS = 2000;

// Rang LockPay Direction = ≥ 2 (miroir de ROLE_RANK de telegram-bot-entry ; unifier au cutover).
export const RANK_DIRECTION = 2;
const ROLE_RANK: Record<string, number> = {
  vendeur: 0, editor: 0,
  responsable: 1, manager: 1, manager_vente: 1,
  direction: 2, admin: 2,
  super_admin: 3,
};

// Callbacks : format réel Xeption, UUID complet jamais tronqué (`nav:lpb_attach:<uuid36>` = 51 o ≤ 64).
export const attachCallbackData = (deviceId: string): string => `nav:lpb_attach:${deviceId}`;
export const rejectCallbackData = (deviceId: string): string => `nav:lpb_reject:${deviceId}`;

export interface DispatchButton {
  text: string;
  callback_data: string;
}
export interface DispatchPayload {
  version: typeof NOTIFY_DISPATCH_VERSION;
  project: typeof NOTIFY_DISPATCH_PROJECT;
  id: string;
  occurredAt: string;
  expiresAt: string;
  recipient: string;
  message: { text: string; buttons: DispatchButton[][] };
}

/**
 * Clé d'événement stable par (deviceId, announceCount). Un `reopen` incrémente announceCount →
 * nouvelle clé → nouvel `id` → re-notif légitime. Un `refresh` (compteur non pertinent ici car il
 * ne notifie pas) ne produit pas de nouvel événement.
 */
export function dispatchEventKey(deviceId: string, announceCount: number): string {
  return `lpb_announce:${deviceId}:${announceCount}`;
}

/** SHA-256 hex (Web Crypto — identique Deno / Node 20+ / vitest). */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `id` du contrat : SHA-256 stable par (événement source ET destinataire). */
export function dispatchId(eventKey: string, recipient: string): Promise<string> {
  return sha256Hex(`${eventKey}|${recipient}`);
}

/** Texte Direction, plain et borné (jamais de PII ; id court pour lisibilité). */
export function buildDispatchText(
  deviceId: string,
  model: string | null,
  androidRelease: string | null,
): string {
  const shortId = deviceId.slice(0, 8);
  const lines = [
    "Lock-Pay — nouvel appareil en attente d'enrôlement",
    `Appareil : ${shortId}`,
    model ? `Modèle : ${model}` : null,
    androidRelease ? `Android : ${androidRelease}` : null,
    "Rattachez un dossier + échéancier, ou ignorez.",
  ].filter((l): l is string => typeof l === "string");
  const text = lines.join("\n");
  return text.length > DISPATCH_TEXT_MAX ? text.slice(0, DISPATCH_TEXT_MAX) : text;
}

export interface BuildPayloadInput {
  id: string;
  occurredAtMs: number;
  expiresAtMs: number;
  recipient: string;
  text: string;
  deviceId: string;
}

/** Construit le payload V1 (une requête par destinataire). Pas de token/identité/URL ici. */
export function buildDispatchPayload(input: BuildPayloadInput): DispatchPayload {
  return {
    version: NOTIFY_DISPATCH_VERSION,
    project: NOTIFY_DISPATCH_PROJECT,
    id: input.id,
    occurredAt: new Date(input.occurredAtMs).toISOString(),
    expiresAt: new Date(input.expiresAtMs).toISOString(),
    recipient: input.recipient,
    message: {
      text: input.text,
      buttons: [[
        { text: "Rattacher / échéancier", callback_data: attachCallbackData(input.deviceId) },
        { text: "Ignorer", callback_data: rejectCallbackData(input.deviceId) },
      ]],
    },
  };
}

export type DispatchOutcome = "accepted" | "retry" | "drop";

/**
 * Classification conservatrice (contrat) : 2xx = accepté (202 = acceptation Bot API, pas action
 * utilisateur) ; 429 confirmé = retry ; tout le reste (erreur réseau, ack incertain, autre refus)
 * = drop, PAS de resend aveugle.
 */
export function classifyDispatchResult(httpStatus: number | null): DispatchOutcome {
  if (httpStatus === null) return "drop"; // erreur réseau / ack incertain
  if (httpStatus >= 200 && httpStatus < 300) return "accepted";
  if (httpStatus === 429) return "retry";
  return "drop";
}

/**
 * Parse l'en-tête `Retry-After` en millisecondes. Le contrat notify l'exprime en SECONDES entières
 * (`Retry-After: 60`). La forme « date HTTP » n'est pas utilisée ici → `null` (on retombe sur le
 * backoff exponentiel). `null` / vide / non numérique → `null`.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined): number | null {
  if (headerValue == null) return null;
  const trimmed = headerValue.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  return Number(trimmed) * 1000;
}

export interface RetryDecision {
  retry: boolean;
  backoffMs: number;
}

/**
 * Décision de retry : seulement sur 429 et sous le plafond.
 * - Sans `Retry-After` (429 Telegram) → backoff exponentiel côté source.
 * - Avec `Retry-After` (429 quota notify) → on le respecte, mais BORNÉ à RETRY_AFTER_CAP_MS ; au-delà
 *   on arrête les retries en requête (la fenêtre glissante d'1 h ne se libère pas en quelques ms, et
 *   l'annonce ne doit pas bloquer) → outcome « retry » persisté pour une réconciliation ultérieure.
 */
export function retryDecision(
  httpStatus: number | null,
  attempts: number,
  retryAfterMs: number | null = null,
): RetryDecision {
  if (classifyDispatchResult(httpStatus) !== "retry" || attempts >= MAX_DISPATCH_RETRY) {
    return { retry: false, backoffMs: 0 };
  }
  if (retryAfterMs != null) {
    return retryAfterMs <= RETRY_AFTER_CAP_MS
      ? { retry: true, backoffMs: retryAfterMs }
      : { retry: false, backoffMs: 0 };
  }
  return { retry: true, backoffMs: BACKOFF_429_BASE_MS * 2 ** (attempts - 1) };
}

// ── I/O (réseau + Supabase) ───────────────────────────────────────────────────

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Destinataires Direction (rang ≥ RANK_DIRECTION), DM privés = telegram_user_id, dédupliqués.
 * Réplique le pattern `managerTelegramIds`/`staffByAuthUser` de telegram-bot-entry (laissé INCHANGÉ
 * par le contrat) : duplication délibérée et temporaire — à unifier dans un resolver `_shared` au cutover.
 */
export async function resolveDirectionRecipients(supabase: Supabase): Promise<string[]> {
  const { data: links, error } = await supabase
    .from("telegram_staff_links")
    .select("telegram_user_id, auth_user_id")
    .is("revoked_at", null)
    .limit(100);
  if (error || !links) {
    if (error) console.error("[lock_pay] notify dispatch: links load failed", error.message);
    return [];
  }

  const recipients = new Set<string>();
  for (const link of links as { telegram_user_id: unknown; auth_user_id: unknown }[]) {
    const telegramUserId = typeof link.telegram_user_id === "string" ? link.telegram_user_id : null;
    const authUserId = typeof link.auth_user_id === "string" ? link.auth_user_id : null;
    if (!telegramUserId || !authUserId || !/^\d{1,20}$/.test(telegramUserId)) continue;
    if (recipients.has(telegramUserId)) continue;

    const { data: auth, error: authError } = await supabase.auth.admin.getUserById(authUserId);
    const user = auth?.user;
    if (authError || !user?.email) continue;
    if (user.banned_until && Date.parse(user.banned_until) > Date.now()) continue;

    const email = String(user.email).trim().toLowerCase();
    const { data: rows } = await supabase
      .from("staff")
      .select("email, role")
      .ilike("email", email)
      .limit(50);
    const row = (rows ?? []).find(
      (r: { email?: unknown }) =>
        typeof r.email === "string" && r.email.trim().toLowerCase() === email,
    ) as { role?: unknown } | undefined;
    if (!row) continue;
    const rank = ROLE_RANK[String(row.role ?? "").toLowerCase()];
    if (rank === undefined || rank < RANK_DIRECTION) continue;

    recipients.add(telegramUserId);
  }
  return [...recipients];
}

export interface DispatchDeps {
  supabase: Supabase;
  baseUrl: string;
  ingestKey: string;
  deviceId: string;
  announceCount: number;
  model: string | null;
  androidRelease: string | null;
  nowMs?: number;
  /** Injectable pour les tests ; défaut = fetch global. */
  fetchImpl?: typeof fetch;
}

/** Résultat agrégé (jamais de secret ; pour log/observabilité). */
export interface DispatchSummary {
  recipients: number;
  accepted: number;
  dropped: number;
}

/**
 * Fanout Direction via Notify : une requête PAR destinataire, throttle + backoff 429 côté source,
 * outbox durable (`lock_pay.notify_dispatch`) pour l'anti-doublon. Best-effort : n'interrompt jamais
 * l'annonce (toute erreur est capturée et loggée sans secret). `expiresAt` est DÉTERMINISTE (figé à
 * la création de la ligne outbox, rejoué à l'identique sur retry → pas de 409).
 */
export async function dispatchAnnounceToNotify(deps: DispatchDeps): Promise<DispatchSummary> {
  const now = deps.nowMs ?? Date.now();
  const doFetch = deps.fetchImpl ?? fetch;
  const summary: DispatchSummary = { recipients: 0, accepted: 0, dropped: 0 };

  const recipients = await resolveDirectionRecipients(deps.supabase);
  summary.recipients = recipients.length;
  const eventKey = dispatchEventKey(deps.deviceId, deps.announceCount);
  const text = buildDispatchText(deps.deviceId, deps.model, deps.androidRelease);
  const endpoint = deps.baseUrl.replace(/\/+$/, "") + NOTIFY_DISPATCH_PATH;

  for (let i = 0; i < recipients.length; i++) {
    const recipient = recipients[i];
    if (i > 0) await sleep(FANOUT_THROTTLE_MS);
    try {
      const id = await dispatchId(eventKey, recipient);
      // Échéance figée à la création de la ligne (rejouée telle quelle sur retry).
      const expiresAtMs = now + DISPATCH_EXPIRY_MS;
      await upsertOutbox(deps.supabase, { id, deviceId: deps.deviceId, recipient, eventKey, occurredAtMs: now, expiresAtMs });

      const payload = buildDispatchPayload({ id, occurredAtMs: now, expiresAtMs, recipient, text, deviceId: deps.deviceId });
      const { status, providerMessageId, attempts } = await postWithBackoff(doFetch, endpoint, deps.ingestKey, payload);

      const outcome = classifyDispatchResult(status);
      await markOutbox(deps.supabase, id, outcome, attempts, providerMessageId);
      if (outcome === "accepted") summary.accepted++;
      else summary.dropped++;
    } catch (error) {
      summary.dropped++;
      console.error("[lock_pay] notify dispatch failed for a recipient", (error as Error)?.message ?? "unknown");
    }
  }
  return summary;
}

interface PostResult {
  status: number | null;
  providerMessageId: string | null;
  attempts: number;
}

/** POST avec retry 429 borné + backoff. Ne renvoie jamais de corps (anti-fuite). */
async function postWithBackoff(
  doFetch: typeof fetch,
  endpoint: string,
  ingestKey: string,
  payload: DispatchPayload,
): Promise<PostResult> {
  let attempts = 0;
  let status: number | null = null;
  let providerMessageId: string | null = null;

  while (attempts < MAX_DISPATCH_RETRY) {
    attempts++;
    let retryAfterMs: number | null = null;
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-notify-auth": ingestKey },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      status = res.status;
      if (status === 429) retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      try {
        const body = (await res.json()) as { providerMessageId?: unknown; messageId?: unknown };
        const pid = body?.providerMessageId ?? body?.messageId;
        providerMessageId = pid === undefined || pid === null ? null : String(pid);
      } catch {
        providerMessageId = null;
      }
    } catch {
      status = null; // erreur réseau / timeout → ack incertain
    }
    const decision = retryDecision(status, attempts, retryAfterMs);
    if (!decision.retry) break;
    await sleep(decision.backoffMs);
  }
  return { status, providerMessageId, attempts };
}

interface OutboxRow {
  id: string;
  deviceId: string;
  recipient: string;
  eventKey: string;
  occurredAtMs: number;
  expiresAtMs: number;
}

/** Crée/retrouve la ligne outbox (idempotent sur la PK = id). N'écrase pas une échéance déjà posée. */
async function upsertOutbox(supabase: Supabase, row: OutboxRow): Promise<void> {
  const { error } = await supabase
    .schema("lock_pay")
    .from("notify_dispatch")
    .upsert(
      {
        id: row.id,
        device_id: row.deviceId,
        recipient: row.recipient,
        event_key: row.eventKey,
        status: "pending",
        occurred_at: new Date(row.occurredAtMs).toISOString(),
        expires_at: new Date(row.expiresAtMs).toISOString(),
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (error) console.error("[lock_pay] notify outbox upsert failed", error.message);
}

async function markOutbox(
  supabase: Supabase,
  id: string,
  outcome: DispatchOutcome,
  attempts: number,
  providerMessageId: string | null,
): Promise<void> {
  const { error } = await supabase
    .schema("lock_pay")
    .from("notify_dispatch")
    .update({
      status: outcome,
      attempts,
      provider_message_id: providerMessageId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) console.error("[lock_pay] notify outbox mark failed", error.message);
}
