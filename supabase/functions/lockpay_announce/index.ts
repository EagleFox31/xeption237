/**
 * Lock-Pay — Edge Function `lockpay_announce` (flux « appairage-push »).
 *
 * Le téléphone, pendant son onboarding, scanne le QR d'appairage `LOCKPAY-PAIR1|{pairCode}` affiché
 * par le bot, puis appelle CETTE fonction UNE fois pour ANNONCER son identité. L'annonce lie l'appareil
 * à la session d'appairage ouverte par le vendeur (via le `pairCode`), notifie le staff et pré-remplit
 * le brouillon d'enrôlement. AUCUN secret n'est renvoyé ici (le secret ne sort qu'au provisioning).
 *
 * Auth : endpoint ANON (`--no-verify-jwt`). L'autorisation repose entièrement sur le `pairCode`
 * (secret court à forte entropie, USAGE UNIQUE + TTL) ; côté serveur on utilise la clé service_role.
 *
 * Idempotence / anti-abus : la transition pending → announced est GARDÉE (update conditionnel sur
 * status='pending'), donc une 2ᵉ annonce (ou une course) échoue proprement (`already_announced`).
 *
 * Frontière d'exécution : import de la logique PURE `lockPayEnroll.ts` uniquement (pas d'`utils/`).
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { isLikelyUuid, isValidPairCode } from "../_shared/lockPayEnroll.ts";
import {
  APP_MAX_LEN,
  installSecretOk,
  isBlockedIp,
  isRateLimited,
  isValidClaimSecret,
  MODEL_MAX_LEN,
  planAnnounce,
  RATE_LIMIT_WINDOW_MS,
  RELEASE_MAX_LEN,
  shortDeviceId,
  truncateOrNull,
  type ExistingEnrollRequest,
} from "../_shared/lockPayEnrollmentRequest.ts";
import { dispatchAnnounceToNotify } from "../_shared/lockPayNotifyDispatch.ts";
import { assertAbuseGuard, rateLimitJsonResponse } from "../_shared/rateLimit.ts";

const env = (name: string): string | undefined => globalThis.Deno?.env.get(name);

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface AnnounceBody {
  pairCode?: string;
  deviceId?: string;
  model?: string;
  android?: string;
  app?: string;
  claimSecret?: string;
}

/** Notifie le staff que l'appareil a été appairé, avec un bouton pour saisir les échéances. */
async function notifyStaff(
  token: string,
  chatId: string,
  model: string,
): Promise<void> {
  // Le bouton route vers `nav:lpe_begin` : le bot charge le brouillon pré-rempli et demande la réf client.
  const body = {
    chat_id: chatId,
    text:
      `<b>Appareil appairé</b>\nModèle : ${escapeHtml(model)}\n\n` +
      `Le téléphone a installé Lock-Pay et attend son provisioning. ` +
      `Appuyez ci-dessous pour saisir le dossier et les échéances.`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "Configurer les échéances", callback_data: "nav:lpe_begin" }]] },
  };
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    // Best-effort : l'annonce reste valide même si la notif échoue (le staff peut rouvrir l'enrôlement).
    console.error("[lock_pay] notifyStaff sendMessage failed", res.status);
  }
}

function escapeHtml(v: string): string {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Notifie la Direction qu'un appareil s'est annoncé SANS appairage (modèle B) et attend son rattachement.
 * Boutons : rattacher (→ dossier + Confirm) ou ignorer. Jamais de secret ni de PII dans le message.
 */
async function notifyDirection(
  token: string | undefined,
  chatId: string | undefined,
  deviceId: string,
  model: string | null,
  androidRelease: string | null,
): Promise<void> {
  if (!token || !chatId) {
    // Best-effort : l'annonce reste valide même sans notif (la Direction peut lister la file).
    console.error("[lock_pay] direction notif skipped (missing token/chat)");
    return;
  }
  const text =
    `<b>Nouvel appareil non rattaché</b>\n` +
    `Modèle : ${escapeHtml(model || "inconnu")}\n` +
    `Android : ${escapeHtml(androidRelease || "?")}\n` +
    `Id : <code>${escapeHtml(shortDeviceId(deviceId))}</code>\n\n` +
    `Un téléphone a installé Lock-Pay et attend son rattachement (dossier + échéances).`;
  const reply_markup = {
    inline_keyboard: [[
      { text: "Rattacher / échéancier", callback_data: `nav:lpb_attach:${deviceId}` },
      { text: "Ignorer", callback_data: `nav:lpb_reject:${deviceId}` },
    ]],
  };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", reply_markup }),
    });
    if (!res.ok) console.error("[lock_pay] notifyDirection sendMessage failed", res.status);
  } catch (e) {
    console.error("[lock_pay] notifyDirection threw", (e as Error)?.message);
  }
}

/**
 * Notifie la Direction de l'annonce modèle B, en choisissant le canal.
 *
 * ⚠️ PRÉPARATION DU CUTOVER. Par DÉFAUT le chemin DIRECT (`notifyDirection` via api.telegram.org +
 * `LOCK_PAY_DIRECTION_CHAT_ID`) reste actif. Le nouveau circuit Notify (boutons relayés, callbacks
 * revenant au bot émetteur) ne s'active QUE si `LOCK_PAY_NOTIFY_DISPATCH` est vrai ET que
 * `NOTIFY_BASE_URL` + `XEPTION_NOTIFY_INGEST_KEY` sont posés. Tant que le flag est faux (défaut), le
 * nouveau code n'est jamais appelé. Les deux chemins sont exclusifs (pas de double envoi).
 */
async function announceDirection(
  supabase: ReturnType<typeof createClient>,
  botToken: string | undefined,
  directionChatId: string | undefined,
  deviceId: string,
  model: string | null,
  androidRelease: string | null,
  announceCount: number,
): Promise<void> {
  const dispatchOn = (env("LOCK_PAY_NOTIFY_DISPATCH") ?? "").toLowerCase() === "true";
  const baseUrl = env("NOTIFY_BASE_URL");
  const ingestKey = env("XEPTION_NOTIFY_INGEST_KEY");
  if (dispatchOn && baseUrl && ingestKey) {
    await dispatchAnnounceToNotify({
      supabase,
      baseUrl,
      ingestKey,
      deviceId,
      announceCount,
      model,
      androidRelease,
    });
    return;
  }
  // Défaut (cutover non activé) : envoi direct inchangé.
  await notifyDirection(botToken, directionChatId, deviceId, model, androidRelease);
}

/**
 * Modèle B : l'app s'auto-enrôle (deviceId stable + claim_secret) et s'annonce SANS pairCode.
 * Aucune ligne `device` n'est créée ici — on met l'appareil dans `enrollment_request` et on notifie la
 * Direction. Anti-spam : (b) secret d'install embarqué vérifié AVANT toute écriture, (c) socle = jeton
 * `claim_secret` anti-usurpation + plafond de CRÉATIONS par IP. La décision est PURE (`planAnnounce`).
 */
async function handleAnnounceModelB(
  supabase: ReturnType<typeof createClient>,
  body: AnnounceBody,
  req: Request,
  botToken: string | undefined,
  directionChatId: string | undefined,
): Promise<Response> {
  // IP premier saut : liste de blocage (avant tout traitement) puis plafond anti-spam — jamais journalisée.
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  const announceIp = fwd.split(",")[0]?.trim().slice(0, 64) || null;
  if (isBlockedIp(env("LOCK_PAY_BLOCKED_IPS"), announceIp)) return json({ error: "forbidden" }, 403);

  const deviceId = String(body.deviceId ?? "").trim();
  if (!isLikelyUuid(deviceId)) return json({ error: "device_id_invalid" }, 400);

  // (b) filtre bon marché : secret d'install embarqué, vérifié AVANT toute écriture/notif.
  const installHeader = req.headers.get("x-lockpay-install-secret");
  if (!installSecretOk(env("LOCK_PAY_INSTALL_SECRET"), installHeader)) {
    return json({ error: "install_secret_invalid" }, 403);
  }

  // Jeton de session on-device (anti-usurpation du deviceId en attente) — obligatoire en modèle B.
  const claimSecret = typeof body.claimSecret === "string" ? body.claimSecret : "";
  if (!isValidClaimSecret(claimSecret)) return json({ error: "claim_secret_invalid" }, 400);

  // Identité informative (jamais un secret). `|` retiré du modèle par défense en profondeur.
  const model = truncateOrNull(String(body.model ?? "").replace(/\|/g, " "), MODEL_MAX_LEN);
  const androidRelease = truncateOrNull(body.android, RELEASE_MAX_LEN);
  const appVersion = truncateOrNull(body.app, APP_MAX_LEN);


  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  // ── Charger la ligne de file existante (clé = deviceId) ─────────────────────
  const { data: row, error: loadErr } = await supabase
    .schema("lock_pay")
    .from("enrollment_request")
    .select("status, claim_secret, announce_count, expires_at")
    .eq("device_id", deviceId)
    .maybeSingle();
  if (loadErr) {
    console.error("[lock_pay] enrollment_request load failed", loadErr.message);
    return json({ error: "server_error" }, 500);
  }

  const existing: ExistingEnrollRequest | null = row
    ? {
      status: row.status,
      claimSecret: (row.claim_secret as string | null) ?? null,
      announceCount: Number(row.announce_count ?? 1),
      expiresAtMs: new Date(row.expires_at as string).getTime(),
    }
    : null;
  const dbStatus = row?.status as string | undefined;

  const decision = planAnnounce(existing, { claimSecret }, now);

  if (decision.kind === "claim_mismatch") return json({ error: "claim_mismatch" }, 409);
  if (decision.kind === "already_provisioned") return json({ ok: true, status: decision.status }, 200);

  if (decision.kind === "refresh") {
    // Re-annonce d'un deviceId déjà en file : on bump le compteur, PAS de re-notif (dédup).
    const { error } = await supabase
      .schema("lock_pay")
      .from("enrollment_request")
      .update({ last_announce_at: nowIso, announce_count: decision.nextAnnounceCount })
      .eq("device_id", deviceId)
      .eq("status", dbStatus!);
    if (error) {
      console.error("[lock_pay] enrollment_request refresh failed", error.message);
      return json({ error: "server_error" }, 500);
    }
    return json({ ok: true }, 200);
  }

  if (decision.kind === "reopen") {
    // Ligne expirée/rejetée ré-ouverte par SON propriétaire (claim_secret déjà matché) → re-notif OK.
    const { error } = await supabase
      .schema("lock_pay")
      .from("enrollment_request")
      .update({
        status: "announced",
        last_announce_at: nowIso,
        announce_count: decision.nextAnnounceCount,
        expires_at: new Date(decision.expiresAtMs).toISOString(),
        claim_secret: existing?.claimSecret ?? claimSecret,
        config: null,
        ready_at: null,
        consumed_at: null,
        model,
        android_release: androidRelease,
        app_version: appVersion,
        announce_ip: announceIp,
      })
      .eq("device_id", deviceId)
      .eq("status", dbStatus!);
    if (error) {
      console.error("[lock_pay] enrollment_request reopen failed", error.message);
      return json({ error: "server_error" }, 500);
    }
    await announceDirection(supabase, botToken, directionChatId, deviceId, model, androidRelease, decision.nextAnnounceCount);
    return json({ ok: true }, 200);
  }

  // decision.kind === "insert" — nouvelle ligne, plafonnée par IP (socle anti-spam (c)).
  if (announceIp) {
    const windowStart = new Date(now - RATE_LIMIT_WINDOW_MS).toISOString();
    const { count, error: cntErr } = await supabase
      .schema("lock_pay")
      .from("enrollment_request")
      .select("device_id", { count: "exact", head: true })
      .eq("announce_ip", announceIp)
      .gte("first_announce_at", windowStart);
    if (cntErr) {
      console.error("[lock_pay] enrollment_request rate count failed", cntErr.message);
    } else if (isRateLimited(count ?? 0)) {
      return json({ error: "rate_limited" }, 429);
    }
  }

  const { error: insErr } = await supabase
    .schema("lock_pay")
    .from("enrollment_request")
    .insert({
      device_id: deviceId,
      status: "announced",
      model,
      android_release: androidRelease,
      app_version: appVersion,
      claim_secret: claimSecret,
      announce_ip: announceIp,
      announce_count: 1,
      first_announce_at: nowIso,
      last_announce_at: nowIso,
      expires_at: new Date(decision.expiresAtMs).toISOString(),
    });
  if (insErr) {
    // Course possible (2 annonces concurrentes, violation de PK) : l'app re-poll/re-annonce → idempotent.
    console.error("[lock_pay] enrollment_request insert failed", insErr.message);
    return json({ error: "server_error" }, 500);
  }

  await announceDirection(supabase, botToken, directionChatId, deviceId, model, androidRelease, 1);
  return json({ ok: true }, 200);
}

globalThis.Deno?.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const guard = await assertAbuseGuard(req, "lockpay_announce");
  if (!guard.allowed) return rateLimitJsonResponse(guard, corsHeaders);

  const supabaseUrl = env("SUPABASE_URL");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const botToken = env("TELEGRAM_BOT_TOKEN");
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "server_misconfigured" }, 500);

  let body: AnnounceBody;
  try {
    body = (await req.json()) as AnnounceBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  // ── Aiguillage A/B ──────────────────────────────────────────────────────────
  // Modèle A (appairage-push) = pairCode présent → chemin ci-dessous, INCHANGÉ.
  // Modèle B (1 scan = QR d'install) = pas de pairCode → file d'enrôlement `enrollment_request`.
  const hasPairCode = typeof body.pairCode === "string" && body.pairCode.trim().length > 0;
  if (!hasPairCode) {
    const supabaseB = createClient(supabaseUrl, serviceRoleKey);
    return await handleAnnounceModelB(
      supabaseB,
      body,
      req,
      botToken,
      env("LOCK_PAY_DIRECTION_CHAT_ID"),
    );
  }

  const pairCode = String(body.pairCode ?? "").trim();
  if (!isValidPairCode(pairCode)) return json({ error: "pair_code_invalid" }, 400);

  const deviceId = String(body.deviceId ?? "").trim();
  if (!isLikelyUuid(deviceId)) return json({ error: "device_id_invalid" }, 400);

  // Identité informative (jamais un secret). `model` : on retire tout `|` par sécurité (défense en profondeur).
  const model = String(body.model ?? "").replace(/\|/g, " ").trim().slice(0, 120);
  const androidRelease = String(body.android ?? "").trim().slice(0, 40);
  const appVersion = String(body.app ?? "").trim().slice(0, 40);

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // ── Charger la session d'appairage ─────────────────────────────────────────
  const { data: pairing, error: loadErr } = await supabase
    .schema("lock_pay")
    .from("pairing")
    .select("id, staff_telegram_id, status, expires_at")
    .eq("pair_code", pairCode)
    .maybeSingle();
  if (loadErr) {
    console.error("[lock_pay] pairing load failed", loadErr.message);
    return json({ error: "server_error" }, 500);
  }
  if (!pairing) return json({ error: "pair_not_found" }, 404);

  const now = Date.now();
  const expired = new Date(pairing.expires_at as string).getTime() <= now;
  if (expired) {
    // Marquer expirée (idempotent) si pas déjà dans un état terminal, puis refuser.
    if (pairing.status !== "expired" && pairing.status !== "consumed") {
      await supabase.schema("lock_pay").from("pairing")
        .update({ status: "expired" }).eq("id", pairing.id).eq("status", pairing.status);
    }
    return json({ error: "pair_expired" }, 409);
  }
  if (pairing.status !== "pending") return json({ error: "already_announced" }, 409);

  // ── Transition GARDÉE pending → announced (usage unique, anti-course) ───────
  const { data: updated, error: updErr } = await supabase
    .schema("lock_pay")
    .from("pairing")
    .update({
      status: "announced",
      device_id: deviceId,
      model: model || null,
      android_release: androidRelease || null,
      app_version: appVersion || null,
      announced_at: new Date(now).toISOString(),
    })
    .eq("id", pairing.id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (updErr) {
    console.error("[lock_pay] pairing announce update failed", updErr.message);
    return json({ error: "server_error" }, 500);
  }
  // 0 ligne = une autre annonce a gagné la course entre le SELECT et l'UPDATE.
  if (!updated) return json({ error: "already_announced" }, 409);

  // ── Pré-remplir le brouillon d'enrôlement du staff (étape « nom du client ») ─
  // Clé = telegram_user_id du staff. Le bot reprendra ce brouillon au tap du bouton.
  // La référence client n'est plus saisie : la base la génère (LPE-####, migration 20261208_001).
  const staffTelegramId = String(pairing.staff_telegram_id);
  const { error: draftErr } = await supabase
    .schema("lock_pay")
    .from("enroll_draft")
    .upsert(
      {
        telegram_user_id: staffTelegramId,
        step: "customer_name",
        draft: {
          device_id: deviceId,
          model: model || undefined,
          android_release: androidRelease || undefined,
          app_version: appVersion || undefined,
          pair_code: pairCode,
        },
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: "telegram_user_id" },
    );
  if (draftErr) {
    // Non bloquant pour le téléphone (il passe en polling) ; le staff pourra relancer l'enrôlement.
    console.error("[lock_pay] enroll_draft seed failed", draftErr.message);
  }

  // ── Notifier le staff (best-effort) ────────────────────────────────────────
  if (botToken) {
    try {
      await notifyStaff(botToken, staffTelegramId, model || "appareil");
    } catch (e) {
      console.error("[lock_pay] notifyStaff threw", (e as Error)?.message);
    }
  }

  return json({ ok: true }, 200);
});
