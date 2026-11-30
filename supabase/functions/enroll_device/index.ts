/**
 * Lock-Pay — Edge Function `enroll_device`.
 *
 * Crée un appareil vendu à crédit (device + échéancier) et renvoie le payload de provisioning
 * `LOCKPAY-PROV1|…` à encoder en QR côté bot. C'est le pendant réseau du script hors-bande
 * `scripts/provision-lock-pay-device.mjs`, exposé pour que le vendeur enrôle depuis le bot Telegram.
 *
 * Pourquoi une Edge Function et pas le bot : la génération + le CHIFFREMENT du `device_secret`
 * exigent la clé AES `LOCK_PAY_SECRET_KEY`, qui vit uniquement ici (jamais dans le process du bot).
 * Le `device_secret` en clair n'apparaît QUE dans le payload de réponse (le QR est le seul canal où il
 * atteint le téléphone) ; il n'est jamais journalisé ni stocké en clair (seulement `device_secret_encrypted`).
 *
 * Auth : header `x-lock-pay-secret == LOCK_PAY_OPERATOR_SECRET` (même régime que `generate_unlock_code`).
 *
 * Clé HMAC : le backend signe avec les OCTETS UTF-8 de la CHAÎNE base64url du secret
 * (`encoder.encode(deviceSecret)`). Le payload transporte donc la chaîne base64url verbatim ;
 * l'app l'utilise telle quelle comme clé HMAC.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildProvPayload,
  parseInstallmentCount,
  splitInstallments,
  validateImei,
  validateModel,
  validateName,
} from "../_shared/lockPayEnroll.ts";
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "../_shared/lockPayCode.ts";
import { encryptDeviceSecret } from "../_shared/lockPaySecret.ts";

const env = (name: string): string | undefined => globalThis.Deno?.env.get(name);

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-lock-pay-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface EnrollBody {
  customer_ref?: string;
  customer_name?: string;
  model?: string;
  imei?: string;
  total_price_xaf?: number;
  installment_count?: number;
  /** Optionnels : alignés sur les défauts si absents. */
  digits?: number;
  durations?: number[];
  /** Acteur (staff ERP), tracé dans l'audit — jamais une donnée client. */
  actor_staff_id?: string | null;
  actor_name?: string | null;
}

globalThis.Deno?.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const operatorSecret = env("LOCK_PAY_OPERATOR_SECRET");
  if (!operatorSecret || req.headers.get("x-lock-pay-secret") !== operatorSecret) {
    return json({ error: "unauthorized" }, 401);
  }

  const supabaseUrl = env("SUPABASE_URL");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const secretKey = env("LOCK_PAY_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey || !secretKey) {
    return json({ error: "server_misconfigured" }, 500);
  }

  let body: EnrollBody;
  try {
    body = (await req.json()) as EnrollBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  // ── Validation des entrées (logique pure partagée) ─────────────────────────
  const ref = validateName(String(body.customer_ref ?? ""));
  if (!ref.ok) return json({ error: "customer_ref_invalid" }, 400);
  const name = validateName(String(body.customer_name ?? ""));
  if (!name.ok) return json({ error: "customer_name_invalid" }, 400);
  const model = validateModel(String(body.model ?? ""));
  if (!model.ok) return json({ error: "model_invalid" }, 400);
  const imei = validateImei(String(body.imei ?? ""));
  if (!imei.ok) return json({ error: "imei_invalid" }, 400);

  const total = Number(body.total_price_xaf);
  if (!Number.isFinite(total) || total <= 0) return json({ error: "total_invalid" }, 400);

  const count = parseInstallmentCount(body.installment_count);
  if (count == null) return json({ error: "installment_count_invalid" }, 400);

  const digits = Number.isInteger(body.digits) ? Number(body.digits) : DEFAULT_CODE_DIGITS;
  const durations = Array.isArray(body.durations) && body.durations.length > 0
    ? body.durations.filter((d) => Number.isFinite(d) && d > 0)
    : [...DEFAULT_ALLOWED_DURATIONS];

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // ── Génération du secret (jamais loggé) + chiffrement au repos ─────────────
  const deviceId = crypto.randomUUID();
  const rawSecret = crypto.getRandomValues(new Uint8Array(32)); // 32 octets de matériel de clé
  const deviceSecret = toBase64Url(rawSecret); // chaîne base64url = clé HMAC utilisée verbatim
  const soldAt = new Date();
  const soldAtIso = soldAt.toISOString();

  let encrypted: string;
  try {
    encrypted = await encryptDeviceSecret(deviceSecret, secretKey);
  } catch (e) {
    console.error("[lock_pay] encrypt failed", (e as Error)?.message);
    return json({ error: "encrypt_failed" }, 500);
  }

  const installments = splitInstallments(total, count, soldAt).map((row) => ({
    device_id: deviceId,
    due_date: row.due_date,
    amount_due_xaf: row.amount_due_xaf,
  }));

  // ── Écritures (device → installments → audit) ──────────────────────────────
  const { error: devErr } = await supabase.schema("lock_pay").from("device").insert({
    id: deviceId,
    customer_ref: ref.value,
    customer_name: name.value,
    imei: imei.value || null,
    model: model.value,
    device_secret_encrypted: encrypted,
    status: "active",
    sold_at: soldAtIso,
    total_price_xaf: total,
  });
  if (devErr) {
    console.error("[lock_pay] device insert failed", devErr.message);
    return json({ error: "device_insert_failed" }, 500);
  }

  const { error: instErr } = await supabase
    .schema("lock_pay")
    .from("installment")
    .insert(installments);
  if (instErr) {
    // Compensation : l'appareil sans échéancier n'a pas de sens → on le retire (best-effort).
    console.error("[lock_pay] installment insert failed", instErr.message);
    await supabase.schema("lock_pay").from("device").delete().eq("id", deviceId);
    return json({ error: "installment_insert_failed" }, 500);
  }

  // Audit best-effort : un échec d'audit ne doit pas annuler l'enrôlement déjà persisté.
  try {
    await supabase.schema("lock_pay").from("device_audit").insert({
      device_id: deviceId,
      action: "enroll",
      actor_staff_id: body.actor_staff_id ?? null,
      actor_name: body.actor_name ?? null,
      previous_status: null,
      new_status: "active",
      detail: { installment_count: count, total_price_xaf: total, durations, digits },
    });
  } catch (e) {
    console.error("[lock_pay] device_audit insert failed", (e as Error)?.message);
  }

  const payload = buildProvPayload({
    deviceId,
    deviceSecret,
    digits,
    durations,
    amount: total,
  });

  // On renvoie le payload (contient le secret en clair) : c'est la source du QR, jamais loggée ici.
  return json(
    {
      device_id: deviceId,
      payload,
      installments: installments.map((i) => ({ due_date: i.due_date, amount_due_xaf: i.amount_due_xaf })),
    },
    200,
  );
});

/** base64url sans padding, à partir d'octets bruts (équivalent Node `Buffer.toString('base64url')`). */
function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
