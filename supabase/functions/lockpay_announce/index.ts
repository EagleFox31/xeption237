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

globalThis.Deno?.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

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

  // ── Pré-remplir le brouillon d'enrôlement du staff (étape réf client) ───────
  // Clé = telegram_user_id du staff. Le bot reprendra ce brouillon au tap du bouton.
  const staffTelegramId = String(pairing.staff_telegram_id);
  const { error: draftErr } = await supabase
    .schema("lock_pay")
    .from("enroll_draft")
    .upsert(
      {
        telegram_user_id: staffTelegramId,
        step: "customer_ref",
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
