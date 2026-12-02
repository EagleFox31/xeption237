/**
 * Lock-Pay — Edge Function `lockpay_provision_status` (flux « appairage-push »).
 *
 * Après son annonce (`lockpay_announce`), le téléphone POLLe CETTE fonction (~toutes les 3 s) jusqu'à
 * récupérer son provisioning. Tant que le staff n'a pas confirmé, le statut reste `announced`. Quand
 * le staff confirme l'enrôlement (edge `enroll_device`), le bot écrit le payload PROV1 sur la session
 * (`status='ready'`, `config=...`). Le téléphone lit alors `config`, se provisionne, puis ACQUITTE
 * (`ack:true`) → la session passe `consumed` et `config` est remis à NULL (le secret ne traîne pas).
 *
 * Auth : endpoint ANON (`--no-verify-jwt`). Autorisation par le `pairCode` (secret + TTL + usage unique).
 * Le secret (`config`) n'est renvoyé QUE sur TLS, APRÈS confirmation staff explicite. Jamais journalisé.
 *
 * Robustesse réseau : tant que le téléphone n'a pas acquitté, `config` est renvoyé à chaque `ready`
 * (si la coupure survient entre lecture et provisioning, le prochain poll le re-livre).
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { isLikelyUuid, isValidPairCode } from "../_shared/lockPayEnroll.ts";
import { claimSecretMatches } from "../_shared/lockPayEnrollmentRequest.ts";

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

interface StatusBody {
  pairCode?: string;
  /** Modèle B (1 scan = QR d'install) : polling par deviceId sur `enrollment_request`, sans pairCode. */
  deviceId?: string;
  /** Modèle B : jeton de session posé à l'annonce ; anti-usurpation du polling/ack (ne signe rien). */
  claimSecret?: string;
  /** true = le téléphone a provisionné : clore la session (consumed) et effacer `config`. */
  ack?: boolean;
}

/**
 * Modèle B : même machine à états que l'appairage, mais sur `enrollment_request` (clé = deviceId).
 * Statuts : announced → ready (config PROV1 livrée au Confirm Direction) → consumed (ack, config effacé) ;
 * expired / rejected sont terminaux. Le secret (`config`) n'est renvoyé que sur `ready`, jamais journalisé.
 */
async function handleProvisionStatusModelB(
  supabase: ReturnType<typeof createClient>,
  deviceId: string,
  claimSecret: string | null,
  ack: boolean,
): Promise<Response> {
  if (!isLikelyUuid(deviceId)) return json({ error: "device_id_invalid" }, 400);

  const { data: row, error: loadErr } = await supabase
    .schema("lock_pay")
    .from("enrollment_request")
    .select("status, config, expires_at, claim_secret")
    .eq("device_id", deviceId)
    .maybeSingle();
  if (loadErr) {
    console.error("[lock_pay] enrollment_request status load failed", loadErr.message);
    return json({ error: "server_error" }, 500);
  }
  if (!row) return json({ error: "device_not_found" }, 404);

  // Anti-usurpation : un jeton de session enregistré doit correspondre AVANT de livrer un statut,
  // la config (secret HMAC) ou d'acquitter. Mismatch → 403, aucune fuite d'état/secret.
  const storedClaim = typeof row.claim_secret === "string" ? row.claim_secret : null;
  if (!claimSecretMatches(storedClaim, claimSecret)) {
    return json({ error: "claim_secret_mismatch" }, 403);
  }

  const now = Date.now();
  const status = String(row.status);

  // Acquittement : clore une fois provisionné (idempotent). On n'acquitte que depuis `ready`/`consumed`.
  if (ack && (status === "ready" || status === "consumed")) {
    if (status === "ready") {
      const { error: ackErr } = await supabase
        .schema("lock_pay")
        .from("enrollment_request")
        .update({ status: "consumed", config: null, consumed_at: new Date(now).toISOString() })
        .eq("device_id", deviceId)
        .eq("status", "ready");
      if (ackErr) {
        console.error("[lock_pay] enrollment_request ack failed", ackErr.message);
        return json({ error: "server_error" }, 500);
      }
    }
    return json({ status: "consumed" }, 200);
  }

  // États terminaux.
  if (status === "consumed") return json({ status: "consumed" }, 200);
  if (status === "expired") return json({ status: "expired" }, 200);
  if (status === "rejected") return json({ status: "rejected" }, 200);

  // Expiration : seule une file encore `announced` au-delà de l'échéance devient `expired`
  // (ne jamais expirer une ligne `ready` : le dossier a été confirmé et la config est prête).
  if (status === "announced" && new Date(row.expires_at as string).getTime() <= now) {
    await supabase
      .schema("lock_pay")
      .from("enrollment_request")
      .update({ status: "expired", config: null })
      .eq("device_id", deviceId)
      .eq("status", "announced");
    return json({ status: "expired" }, 200);
  }

  // Provisioning prêt : livrer le payload PROV1 (secret inclus) sur TLS.
  if (status === "ready") {
    const config = typeof row.config === "string" ? row.config : null;
    if (!config) return json({ status: "announced" }, 200); // garde-fou : ready sans config → patienter
    return json({ status: "ready", config }, 200);
  }

  // announced → continuer à poller.
  return json({ status }, 200);
}

globalThis.Deno?.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const supabaseUrl = env("SUPABASE_URL");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "server_misconfigured" }, 500);

  let body: StatusBody;
  try {
    body = (await req.json()) as StatusBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const ack = body.ack === true;

  // Aiguillage A/B : pairCode présent → appairage (chemin ci-dessous, INCHANGÉ) ;
  // sinon → polling modèle B par deviceId sur `enrollment_request`.
  const hasPairCode = typeof body.pairCode === "string" && body.pairCode.trim().length > 0;
  if (!hasPairCode) {
    const supabaseB = createClient(supabaseUrl, serviceRoleKey);
    const claimSecret =
      typeof body.claimSecret === "string" ? body.claimSecret.trim() : null;
    return await handleProvisionStatusModelB(
      supabaseB,
      String(body.deviceId ?? "").trim(),
      claimSecret,
      ack,
    );
  }

  const pairCode = String(body.pairCode ?? "").trim();
  if (!isValidPairCode(pairCode)) return json({ error: "pair_code_invalid" }, 400);

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const { data: pairing, error: loadErr } = await supabase
    .schema("lock_pay")
    .from("pairing")
    .select("id, status, config, expires_at, consumed_at")
    .eq("pair_code", pairCode)
    .maybeSingle();
  if (loadErr) {
    console.error("[lock_pay] pairing status load failed", loadErr.message);
    return json({ error: "server_error" }, 500);
  }
  if (!pairing) return json({ error: "pair_not_found" }, 404);

  const now = Date.now();
  const status = String(pairing.status);

  // ── Acquittement : clore la session une fois le provisioning appliqué ───────
  // Idempotent : un ré-ack après `consumed` reste `consumed`. On n'acquitte que depuis `ready`
  // (ou `consumed`) : un ack prématuré (avant confirmation staff) est ignoré (on renvoie l'état réel).
  if (ack && (status === "ready" || status === "consumed")) {
    if (status === "ready") {
      const { error: ackErr } = await supabase
        .schema("lock_pay")
        .from("pairing")
        .update({ status: "consumed", config: null, consumed_at: new Date(now).toISOString() })
        .eq("id", pairing.id)
        .eq("status", "ready");
      if (ackErr) {
        console.error("[lock_pay] pairing ack failed", ackErr.message);
        return json({ error: "server_error" }, 500);
      }
    }
    return json({ status: "consumed" }, 200);
  }

  // ── États terminaux ────────────────────────────────────────────────────────
  if (status === "consumed") return json({ status: "consumed" }, 200);
  if (status === "expired") return json({ status: "expired" }, 200);

  // ── Expiration : une session non terminale au-delà de l'échéance devient `expired` ──
  const isExpired = new Date(pairing.expires_at as string).getTime() <= now;
  if (isExpired) {
    await supabase.schema("lock_pay").from("pairing")
      .update({ status: "expired", config: null }).eq("id", pairing.id).eq("status", status);
    return json({ status: "expired" }, 200);
  }

  // ── Provisioning prêt : livrer le payload PROV1 (secret inclus) sur TLS ─────
  if (status === "ready") {
    const config = typeof pairing.config === "string" ? pairing.config : null;
    // Garde-fou : `ready` sans config = incohérence → ne pas livrer un payload vide, faire patienter.
    if (!config) return json({ status: "announced" }, 200);
    return json({ status: "ready", config }, 200);
  }

  // pending (pas encore annoncé) ou announced (staff pas encore confirmé) → continuer à poller.
  return json({ status }, 200);
});
