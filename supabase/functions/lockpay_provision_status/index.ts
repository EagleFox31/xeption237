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
import { isValidPairCode } from "../_shared/lockPayEnroll.ts";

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
  /** true = le téléphone a provisionné : clore la session (consumed) et effacer `config`. */
  ack?: boolean;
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

  const pairCode = String(body.pairCode ?? "").trim();
  if (!isValidPairCode(pairCode)) return json({ error: "pair_code_invalid" }, 400);
  const ack = body.ack === true;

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
