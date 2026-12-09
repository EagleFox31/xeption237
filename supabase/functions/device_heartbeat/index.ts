/**
 * device_heartbeat — Lock-Pay : l'appareil annonce sa version installée et reçoit la cible de mise
 * à jour in-app publiée (étape 3 du plan « soft lock renforcé »).
 *
 * ACCÉLÉRATEUR, JAMAIS une dépendance dure. Le socle hors ligne (code HMAC dicté/validé hors ligne)
 * reste la source de vérité : si ce heartbeat échoue ou n'est pas branché, le verrou/déverrouillage
 * fonctionne exactement comme avant. La DÉCISION de mettre à jour est prise côté app (cœur pur
 * `UpdatePolicy` : monotone, https obligatoire, cible null = déjà à jour) — on ne fait qu'annoncer.
 *
 * Auth : preuve HMAC de possession du `device_secret` (AUCUN secret opérateur). L'appareil signe
 * `LOCKPAY-HB1|{deviceId}|{installedVersionCode}|{day}` ; le backend déchiffre le secret, recalcule
 * et compare en temps constant (fenêtre day ± 1, anti-rejeu). Même régime que register_device_token.
 *
 * Réponses :
 *   - 200 { ok:true, target_version_code, download_url } — cible publiée, ou (null, null) si aucune
 *     release active → l'app considère « déjà à jour » (no-op inoffensif).
 *   - 401 { error:"heartbeat_rejected", reason } — preuve invalide ou périmée (repli hors ligne).
 *   - 404 { error:"device_not_found" }.
 *   - 409 { error:"device_settled" } — dossier soldé → l'app déverrouille définitivement (LockPayGuard.onSettled).
 *
 * Le device_secret déchiffré n'est JAMAIS journalisé.
 *
 * Secrets : SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, LOCK_PAY_SECRET_KEY.
 *
 * Déploiement (convention projet, ne pas omettre --no-verify-jwt) :
 *   npx supabase functions deploy device_heartbeat --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { decryptDeviceSecret } from "../_shared/lockPaySecret.ts";
import { verifyHeartbeat } from "../_shared/lockPayHeartbeat.ts";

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

interface HeartbeatBody {
  device_id?: string;
  installed_version_code?: number;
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

  let body: HeartbeatBody;
  try {
    body = (await req.json()) as HeartbeatBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const deviceId = (body.device_id ?? "").trim();
  const installedVersionCode = Number(body.installed_version_code);
  const day = Number(body.day);
  const proof = (body.proof ?? "").trim();

  if (!deviceId) return json({ error: "device_id_required" }, 400);
  if (!Number.isInteger(installedVersionCode) || installedVersionCode < 0) {
    return json({ error: "installed_version_code_invalid" }, 400);
  }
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
    console.error("device_heartbeat: device lookup failed", deviceError.message);
    return json({ error: "device_lookup_failed" }, 500);
  }
  if (!device) return json({ error: "device_not_found" }, 404);

  // Dossier soldé : l'app doit déverrouiller définitivement et cesser de battre.
  if (device.status === "settled") return json({ error: "device_settled" }, 409);

  // Déchiffrement du secret (jamais journalisé, même en cas d'échec).
  let deviceSecret: string;
  try {
    deviceSecret = await decryptDeviceSecret(device.device_secret_encrypted, secretKey);
  } catch {
    console.error("device_heartbeat: secret decrypt failed for device", deviceId);
    return json({ error: "server_misconfigured" }, 500);
  }

  const verdict = await verifyHeartbeat({ deviceId, installedVersionCode, day, proof, deviceSecret });
  if (!verdict.valid) {
    return json({ error: "heartbeat_rejected", reason: verdict.reason }, 401);
  }

  // Observabilité best-effort : un échec d'audit n'annule pas la réponse de mise à jour.
  try {
    await supabase
      .schema("lock_pay")
      .from("device")
      .update({ last_heartbeat_at: new Date().toISOString(), installed_version_code: installedVersionCode })
      .eq("id", deviceId);
  } catch (e) {
    console.error("device_heartbeat: observability update failed", (e as Error)?.message);
  }

  // Cible publiée = release active la plus élevée. Aucune → (null, null) → app « déjà à jour ».
  const { data: release, error: releaseError } = await supabase
    .schema("lock_pay")
    .from("app_release")
    .select("version_code, download_url, version_name, changelog")
    .eq("is_active", true)
    .order("version_code", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (releaseError) {
    console.error("device_heartbeat: release lookup failed", releaseError.message);
    return json({ error: "release_lookup_failed" }, 500);
  }

  // version_name / changelog sont OPTIONNELS : l'app affiche un libellé générique s'ils sont null.
  return json({
    ok: true,
    target_version_code: release?.version_code ?? null,
    download_url: release?.download_url ?? null,
    target_version_name: release?.version_name ?? null,
    changelog: release?.changelog ?? null,
  }, 200);
});
