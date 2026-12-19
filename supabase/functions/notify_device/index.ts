/**
 * notify_device — Lock-Pay : pousse une action temps réel à un appareil via FCM (surface opérateur).
 *
 * Accélérateur, JAMAIS une dépendance dure. Actions :
 *   - `unlock`  : émet le code hors ligne (source de vérité, tracé via `issueUnlockCode`) PUIS le pousse
 *                 en data-message silencieux (auto-déverrouillage à la confirmation de paiement). Le code
 *                 est TOUJOURS renvoyé dans la réponse : si le push échoue (jeton périmé, Firebase down,
 *                 appareil hors ligne), l'opérateur le dicte comme avant — zéro régression.
 *   - `lock`    : demande un re-verrouillage immédiat (sinon l'app se re-bloque seule à l'expiration).
 *   - `config`  : met à jour digits / durées autorisées sans ré-enrôlement.
 *   - `ping` / `ping-version` : demande à l'app d'annoncer sa version (prépare l'update in-app).
 *
 * Auth : header `x-lock-pay-secret == LOCK_PAY_OPERATOR_SECRET` (même régime que `generate_unlock_code`).
 * Le code en clair, le `device_secret`, le jeton FCM et le service account ne sont JAMAIS journalisés.
 *
 * Secrets : LOCK_PAY_OPERATOR_SECRET, LOCK_PAY_SECRET_KEY, LOCK_PAY_FCM_SERVICE_ACCOUNT,
 *           SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 *
 * Déploiement (convention projet, ne pas omettre --no-verify-jwt) :
 *   npx supabase functions deploy notify_device --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "../_shared/lockPayCode.ts";
import { issueUnlockCode } from "../_shared/lockPayIssue.ts";
import {
  buildConfigMessage,
  buildLockMessage,
  buildPingVersionMessage,
  buildUnlockMessage,
  type FcmDataPayload,
} from "../_shared/lockPayFcm.ts";
import {
  createFcmAccessToken,
  parseServiceAccount,
  sendFcmDataMessage,
  type SendResult,
} from "../_shared/lockPayFcmTransport.ts";

export {};

// @ts-ignore — Deno global présent à l'exécution Edge.
const env = (name: string): string | undefined => globalThis.Deno?.env.get(name);

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-lock-pay-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const ALLOWED_ACTIONS = new Set(["unlock", "lock", "config", "ping", "ping-version"]);

interface NotifyBody {
  action?: string;
  device_id?: string;
  // unlock
  duration_days?: number;
  digits?: number;
  issued_by?: string;
  channel?: string;
  // config
  durations?: number[];
}

/** Résultat de la tentative de push, structuré pour que l'appelant sache s'il doit replier hors ligne. */
interface PushOutcome {
  attempted: boolean;
  ok: boolean;
  /** Jeton FCM absent : l'appareil n'a jamais enregistré de jeton (ou soldé). */
  no_token?: boolean;
  /** Service account Firebase non configuré (Étape 1 pas finalisée côté infra). */
  unconfigured?: boolean;
  /** Code d'erreur FCM normalisé (ex. UNREGISTERED → jeton à purger). */
  error_code?: string;
  status?: number;
}

/**
 * Envoie un data-message à l'appareil si (a) il a un jeton FCM et (b) le service account est configuré.
 * Ne jette jamais : tout échec est renvoyé en PushOutcome pour que l'opérateur garde le repli hors ligne.
 */
async function pushToDevice(
  supabase: SupabaseClient,
  fcmToken: string | null,
  data: FcmDataPayload,
): Promise<PushOutcome> {
  if (!fcmToken) return { attempted: false, ok: false, no_token: true };

  const rawServiceAccount = env("LOCK_PAY_FCM_SERVICE_ACCOUNT");
  if (!rawServiceAccount) return { attempted: false, ok: false, unconfigured: true };

  try {
    const sa = parseServiceAccount(rawServiceAccount);
    const accessToken = await createFcmAccessToken(sa);
    const result: SendResult = await sendFcmDataMessage({
      projectId: sa.project_id,
      accessToken,
      deviceToken: fcmToken,
      data,
    });
    return { attempted: true, ok: result.ok, error_code: result.errorCode, status: result.status };
  } catch (e) {
    // On ne journalise pas la cause brute (peut contenir des détails du service account).
    console.error("notify_device: push transport error", (e as Error)?.message);
    return { attempted: true, ok: false };
  }
}

/** Trace l'accusé de push côté appareil (best-effort : un échec d'audit n'annule pas l'action). */
async function recordPushAck(supabase: SupabaseClient, deviceId: string): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    await supabase.schema("lock_pay").from("device").update({ last_push_ack_at: nowIso }).eq("id", deviceId);
  } catch (e) {
    console.error("notify_device: last_push_ack_at update failed", (e as Error)?.message);
  }
}

const ISSUE_FAILURE_HTTP: Record<string, number> = {
  device_not_found: 404,
  device_settled: 409,
  device_lookup_failed: 500,
  last_code_lookup_failed: 500,
  code_generation_failed: 500,
  audit_insert_failed: 500,
};

// @ts-ignore — Deno.serve disponible à l'exécution.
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

  let body: NotifyBody;
  try {
    body = (await req.json()) as NotifyBody;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const action = (body.action ?? "").trim();
  const deviceId = (body.device_id ?? "").trim();
  if (!deviceId) return json({ error: "device_id_required" }, 400);
  if (!ALLOWED_ACTIONS.has(action)) return json({ error: "action_invalid" }, 400);

  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  // Jeton FCM de l'appareil (peut être absent : l'appareil n'a pas encore enregistré de jeton).
  const { data: device, error: deviceError } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, status, fcm_token")
    .eq("id", deviceId)
    .maybeSingle();
  if (deviceError) {
    console.error("notify_device: device lookup failed", deviceError.message);
    return json({ error: "device_lookup_failed" }, 500);
  }
  if (!device) return json({ error: "device_not_found" }, 404);

  const fcmToken: string | null = device.fcm_token ?? null;

  // ── unlock : émet le code hors ligne (source de vérité) PUIS le pousse (accélérateur) ──────────
  if (action === "unlock") {
    const durationDays = Number(body.duration_days);
    const digits = body.digits ? Number(body.digits) : DEFAULT_CODE_DIGITS;
    const channel = body.channel?.trim();

    if (!Number.isInteger(durationDays) || durationDays <= 0) {
      return json({ error: "duration_days_invalid" }, 400);
    }
    if (!(DEFAULT_ALLOWED_DURATIONS as readonly number[]).includes(durationDays)) {
      return json({ error: "duration_not_allowed", allowed: DEFAULT_ALLOWED_DURATIONS }, 400);
    }
    if (!Number.isInteger(digits) || digits < 6 || digits > 8) {
      return json({ error: "digits_invalid" }, 400);
    }

    const result = await issueUnlockCode(supabase, secretKey, {
      deviceId,
      durationDays,
      digits,
      issuedBy: body.issued_by ?? "fcm",
      channel: channel ?? "fcm",
    });
    if (!result.ok) {
      return json({ error: result.reason }, ISSUE_FAILURE_HTTP[result.reason] ?? 500);
    }

    const message = buildUnlockMessage({
      code: result.code,
      durationDays: result.durationDays,
      coveredUntilDay: result.coveredUntilDay,
      expiresOn: result.expiresOn,
    });
    const push = await pushToDevice(supabase, fcmToken, message);
    if (push.ok) await recordPushAck(supabase, deviceId);

    // Le code est TOUJOURS renvoyé : repli hors ligne garanti si le push n'a pas abouti.
    return json({
      ok: true,
      code: result.code,
      duration_days: result.durationDays,
      covered_until_day: result.coveredUntilDay,
      expires_on: result.expiresOn,
      digits: result.digits,
      push,
    }, 200);
  }

  // ── Actions push-only (pas d'équivalent code hors ligne) ───────────────────────────────────────
  let message: FcmDataPayload;
  if (action === "lock") {
    message = buildLockMessage();
  } else if (action === "config") {
    const digits = body.digits ? Number(body.digits) : DEFAULT_CODE_DIGITS;
    const durations = Array.isArray(body.durations) && body.durations.length > 0
      ? body.durations.filter((d) => Number.isFinite(d) && d > 0)
      : [...DEFAULT_ALLOWED_DURATIONS];
    try {
      message = buildConfigMessage({ digits, durations });
    } catch (e) {
      return json({ error: "config_invalid", detail: (e as Error)?.message }, 400);
    }
  } else {
    // 'ping' ou 'ping-version'
    message = buildPingVersionMessage();
  }

  const push = await pushToDevice(supabase, fcmToken, message);
  if (push.ok) await recordPushAck(supabase, deviceId);

  // Push-only : succès HTTP même si le push n'a pas abouti (best-effort), l'opérateur lit `push`.
  return json({ ok: true, action, push }, 200);
});
