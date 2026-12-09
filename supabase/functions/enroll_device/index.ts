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
  isLikelyUuid,
  parseInstallmentCount,
  splitInstallments,
  validateCustomSchedule,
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
  /**
   * Échéancier PERSONNALISÉ (optionnel) : dates + montants libres saisis par la Direction via le bot.
   * Si fourni ET valide, il prime sur `installment_count` (qui devient optionnel). Chaque ligne est
   * insérée VERBATIM dans `lock_pay.installment`. Validé par `validateCustomSchedule` (dates valides,
   * >= jour de vente, strictement croissantes ; montants entiers > 0 ; somme = total). Absent → split auto.
   */
  installments?: Array<{ due_date?: string; amount_due_xaf?: number }>;
  /**
   * Enrôlement « 2 scans » : UUID d'identité AFFICHÉ par le téléphone (QR LOCKPAY-DEVID1), repris
   * VERBATIM comme clé de l'appareil ET comme deviceId signé dans le HMAC. Absent → UUID généré ici
   * (ancien flux / parité script hors-bande). Ré-enrôlement du même téléphone = upsert (même id).
   */
  device_id?: string;
  /** Informatif (support/dashboard), tracés dans l'audit. Jamais un secret. */
  android_release?: string;
  app_version?: string;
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
  // `customer_ref` est OPTIONNELLE : si absente/vide, la base la génère (DEFAULT séquentiel
  // `LPE-####`, migration 20261208_001). On ne valide (et ne rejette) que si une valeur est fournie.
  const rawRef = String(body.customer_ref ?? "").trim();
  let customerRef: string | null = null;
  if (rawRef) {
    const ref = validateName(rawRef);
    if (!ref.ok) return json({ error: "customer_ref_invalid" }, 400);
    customerRef = ref.value;
  }
  const name = validateName(String(body.customer_name ?? ""));
  if (!name.ok) return json({ error: "customer_name_invalid" }, 400);
  const model = validateModel(String(body.model ?? ""));
  if (!model.ok) return json({ error: "model_invalid" }, 400);
  // `imei` est OPTIONNEL : le bot enregistre "" quand le staff saute l'étape (tape "-").
  // On ne valide (et ne rejette) que si une valeur non vide est fournie ; "" => pas d'IMEI.
  const rawImei = String(body.imei ?? "").trim();
  let imeiValue = "";
  if (rawImei) {
    const imei = validateImei(rawImei);
    if (!imei.ok) return json({ error: "imei_invalid" }, 400);
    imeiValue = imei.value;
  }

  const total = Number(body.total_price_xaf);
  if (!Number.isFinite(total) || total <= 0) return json({ error: "total_invalid" }, 400);

  // Date de vente : référence de l'échéancier (auto ou custom). Calculée AVANT la validation du
  // calendrier custom (qui vérifie que les dates ne sont pas antérieures au jour de vente).
  const soldAt = new Date();
  const soldAtIso = soldAt.toISOString();

  // ── Échéancier : custom (dates/montants libres) PRIME sur le split auto par `installment_count` ──
  // `installment_count` ne devient obligatoire que SI aucun échéancier custom n'est fourni.
  const hasCustomSchedule = Array.isArray(body.installments) && body.installments.length > 0;
  let plannedRows: { due_date: string; amount_due_xaf: number }[];
  let countForAudit: number;
  if (hasCustomSchedule) {
    const validated = validateCustomSchedule(body.installments, total, soldAt);
    if (!validated.ok || !validated.rows) {
      return json({ error: validated.error ?? "schedule_invalid" }, 400);
    }
    plannedRows = validated.rows;
    countForAudit = validated.rows.length;
  } else {
    const count = parseInstallmentCount(body.installment_count);
    if (count == null) return json({ error: "installment_count_invalid" }, 400);
    plannedRows = splitInstallments(total, count, soldAt);
    countForAudit = count;
  }

  const digits = Number.isInteger(body.digits) ? Number(body.digits) : DEFAULT_CODE_DIGITS;
  const durations = Array.isArray(body.durations) && body.durations.length > 0
    ? body.durations.filter((d) => Number.isFinite(d) && d > 0)
    : [...DEFAULT_ALLOWED_DURATIONS];

  // ── deviceId : repris VERBATIM du téléphone s'il est fourni, sinon généré ──
  // Le deviceId est signé dans le HMAC des codes de déblocage ; il DOIT être identique à celui
  // persisté par l'app. Un id fourni non-UUID est refusé (device.id est de type uuid en base).
  const providedId = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (providedId && !isLikelyUuid(providedId)) return json({ error: "device_id_invalid" }, 400);
  const deviceId = providedId || crypto.randomUUID();

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // ── Génération du secret (jamais loggé) + chiffrement au repos ─────────────
  const rawSecret = crypto.getRandomValues(new Uint8Array(32)); // 32 octets de matériel de clé
  const deviceSecret = toBase64Url(rawSecret); // chaîne base64url = clé HMAC utilisée verbatim

  let encrypted: string;
  try {
    encrypted = await encryptDeviceSecret(deviceSecret, secretKey);
  } catch (e) {
    console.error("[lock_pay] encrypt failed", (e as Error)?.message);
    return json({ error: "encrypt_failed" }, 500);
  }

  const installments = plannedRows.map((row) => ({
    device_id: deviceId,
    due_date: row.due_date,
    amount_due_xaf: row.amount_due_xaf,
  }));

  // ── Écritures (device → installments → audit) ──────────────────────────────
  // Ré-enrôlement du même téléphone (reset/reflash) = même UUID : upsert, pas une erreur de doublon.
  // On repère l'appareil préexistant AVANT d'écrire, pour (a) tracer le ré-enrôlement et (b) ne pas
  // supprimer en compensation un appareil qui existait déjà si l'écriture d'échéancier échoue.
  const { data: existing } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id")
    .eq("id", deviceId)
    .maybeSingle();
  const reEnroll = !!existing;

  // Upsert : on OMET `customer_ref` quand elle n'est pas fournie, pour que
  //   • un INSERT (nouveau device) applique le DEFAULT séquentiel de la base (`LPE-####`) ;
  //   • un UPDATE (ré-enrôlement, conflit sur id) PRÉSERVE la référence déjà attribuée.
  const deviceRow: Record<string, unknown> = {
    id: deviceId,
    customer_name: name.value,
    imei: imeiValue || null,
    model: model.value,
    device_secret_encrypted: encrypted,
    status: "active",
    sold_at: soldAtIso,
    total_price_xaf: total,
    updated_at: soldAtIso,
  };
  if (customerRef !== null) deviceRow.customer_ref = customerRef;

  const { error: devErr } = await supabase.schema("lock_pay").from("device").upsert(
    deviceRow,
    { onConflict: "id" },
  );
  if (devErr) {
    console.error("[lock_pay] device upsert failed", devErr.message);
    return json({ error: "device_insert_failed" }, 500);
  }

  // Échéancier : on remplace celui du device (un ré-enrôlement redéfinit total + nb de tranches).
  // Les paiements référencent installment_id en ON DELETE SET NULL → l'historique de paiement survit.
  if (reEnroll) {
    const { error: delErr } = await supabase
      .schema("lock_pay")
      .from("installment")
      .delete()
      .eq("device_id", deviceId);
    if (delErr) {
      console.error("[lock_pay] installment replace (delete) failed", delErr.message);
      return json({ error: "installment_insert_failed" }, 500);
    }
  }

  const { error: instErr } = await supabase
    .schema("lock_pay")
    .from("installment")
    .insert(installments);
  if (instErr) {
    // Compensation : un appareil NOUVEAU sans échéancier n'a pas de sens → on le retire (best-effort).
    // Sur ré-enrôlement on NE supprime pas l'appareil préexistant (il peut avoir des paiements liés).
    console.error("[lock_pay] installment insert failed", instErr.message);
    if (!reEnroll) await supabase.schema("lock_pay").from("device").delete().eq("id", deviceId);
    return json({ error: "installment_insert_failed" }, 500);
  }

  // Audit best-effort : un échec d'audit ne doit pas annuler l'enrôlement déjà persisté.
  try {
    const androidRelease = typeof body.android_release === "string" ? body.android_release.trim().slice(0, 40) : null;
    const appVersion = typeof body.app_version === "string" ? body.app_version.trim().slice(0, 40) : null;
    await supabase.schema("lock_pay").from("device_audit").insert({
      device_id: deviceId,
      // 'enroll' est la seule valeur autorisée par la CHECK pour ce flux ; le ré-enrôlement est tracé
      // par detail.re_enroll (pas par l'action, pour ne pas violer la contrainte et perdre la ligne).
      action: "enroll",
      actor_staff_id: body.actor_staff_id ?? null,
      actor_name: body.actor_name ?? null,
      previous_status: reEnroll ? "active" : null,
      new_status: "active",
      // android_release / app_version : traçabilité support/dashboard (pas de colonne dédiée en phase 0).
      detail: {
        installment_count: countForAudit,
        custom_schedule: hasCustomSchedule,
        total_price_xaf: total,
        durations,
        digits,
        re_enroll: reEnroll,
        from_device_scan: !!providedId,
        android_release: androidRelease,
        app_version: appVersion,
      },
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
