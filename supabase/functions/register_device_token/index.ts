/**
 * register_device_token — Lock-Pay : enregistre le jeton FCM d'un appareil (device → backend).
 *
 * PREMIER appel device→backend du cycle de vie (en phase 0 le téléphone ne parle jamais au backend).
 * Il faut donc authentifier l'appareil SANS secret opérateur : l'app prouve la possession de son
 * `device_secret` par un HMAC d'un contexte dédié (préfixe `LOCKPAY-FCMREG1|`, séparé du préfixe des
 * codes de déblocage). Le backend recalcule la preuve après déchiffrement du secret et, si elle
 * concorde (fenêtre ±1 jour anti-rejeu), stocke le jeton.
 *
 * Le jeton FCM n'est PAS un secret de déblocage : il ne permet que de POUSSER un data-message à
 * l'appareil (le code reste validé hors ligne). On ne le journalise jamais quand même (hygiène).
 *
 * Secrets requis : SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, LOCK_PAY_SECRET_KEY.
 * PAS de LOCK_PAY_OPERATOR_SECRET ici : l'auth est la preuve HMAC de l'appareil, pas un secret partagé.
 *
 * Déploiement (convention projet, ne pas omettre --no-verify-jwt) :
 *   npx supabase functions deploy register_device_token --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { verifyFcmRegistration } from "../_shared/lockPayFcm.ts";
import { decryptDeviceSecret } from "../_shared/lockPaySecret.ts";

export {};

// @ts-ignore — Deno global présent à l'exécution Edge.
const env = (name: string): string | undefined => globalThis.Deno?.env.get(name);

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface RegisterBody {
  device_id?: string;
  fcm_token?: string;
  day?: number;
  proof?: string;
}

// @ts-ignore — Deno.serve disponible à l'exécution.
globalThis.Deno?.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const supabaseUrl = env("SUPABASE_URL");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const secretKey = env("LOCK_PAY_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey || !secretKey) {
    return json({ error: "server_misconfigured" }, 500);
  }

  let body: RegisterBody;
  try {
    body = (await req.json()) as RegisterBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const deviceId = (body.device_id ?? "").trim();
  const fcmToken = (body.fcm_token ?? "").trim();
  const day = Number(body.day);
  const proof = (body.proof ?? "").trim();

  if (!deviceId) return json({ error: "device_id_required" }, 400);
  if (!fcmToken) return json({ error: "fcm_token_required" }, 400);
  if (!Number.isInteger(day)) return json({ error: "day_invalid" }, 400);
  if (!proof) return json({ error: "proof_required" }, 400);

  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  const { data: device, error: deviceError } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, status, device_secret_encrypted")
    .eq("id", deviceId)
    .maybeSingle();

  if (deviceError) {
    console.error("register_device_token: device lookup failed", deviceError.message);
    return json({ error: "device_lookup_failed" }, 500);
  }
  if (!device) return json({ error: "device_not_found" }, 404);
  // Un appareil soldé n'a plus de raison de recevoir des pushes ; on refuse l'enregistrement.
  if (device.status === "settled") return json({ error: "device_settled" }, 409);

  let deviceSecret: string;
  try {
    deviceSecret = await decryptDeviceSecret(device.device_secret_encrypted, secretKey);
  } catch (e) {
    // Jamais le secret dans le log.
    console.error("register_device_token: decrypt failed", (e as Error)?.message);
    return json({ error: "server_error" }, 500);
  }

  const verdict = await verifyFcmRegistration({ deviceId, fcmToken, day, proof, deviceSecret });
  if (!verdict.valid) {
    // 401 : preuve invalide ou périmée. On ne distingue pas finement pour ne pas aider un attaquant.
    return json({ error: "registration_rejected", reason: verdict.reason }, 401);
  }

  const nowIso = new Date().toISOString();
  const { error: updateError } = await supabase
    .schema("lock_pay")
    .from("device")
    .update({ fcm_token: fcmToken, fcm_token_updated_at: nowIso, updated_at: nowIso })
    .eq("id", deviceId);

  if (updateError) {
    console.error("register_device_token: token update failed", updateError.message);
    return json({ error: "token_update_failed" }, 500);
  }

  // On NE renvoie jamais le jeton : juste l'accusé d'enregistrement.
  return json({ ok: true, device_id: deviceId, registered_at: nowIso }, 200);
});
