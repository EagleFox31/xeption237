/**
 * generate_unlock_code — Lock-Pay : génère un code de déblocage hors ligne pour un appareil.
 *
 * Surface opérateur = le bot (Telegram/WhatsApp). Flux :
 *   1. authentifie l'appelant via un secret partagé (header `x-lock-pay-secret` == LOCK_PAY_OPERATOR_SECRET) ;
 *   2. charge l'appareil (service_role), déchiffre son `device_secret` (clé LOCK_PAY_SECRET_KEY hors base) ;
 *   3. calcule la période couverte monotone (strictement > dernière émise et > aujourd'hui) ;
 *   4. génère le HMAC tronqué (6-8 chiffres) et trace le code (hash seul) dans lock_pay.unlock_code ;
 *   5. renvoie le code à dicter/SMS au client — qui le valide HORS LIGNE dans l'app.
 *
 * Secrets : LOCK_PAY_OPERATOR_SECRET, LOCK_PAY_SECRET_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 * Le code en clair et le device_secret ne sont JAMAIS journalisés.
 *
 * Déploiement (convention projet, ne pas omettre --no-verify-jwt) :
 *   npx supabase functions deploy generate_unlock_code --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .
 */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from '../_shared/lockPayCode.ts';
import { issueUnlockCode } from '../_shared/lockPayIssue.ts';

export {};

// @ts-ignore — Deno global présent à l'exécution Edge.
const env = (name: string): string | undefined => globalThis.Deno?.env.get(name);

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-lock-pay-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const ALLOWED_CHANNELS = new Set(['sms', 'whatsapp', 'call', 'voice', 'other']);

/** Mappe un échec d'émission vers (status HTTP, code d'erreur) — réponses inchangées. */
const ISSUE_FAILURE_HTTP: Record<string, number> = {
  device_not_found: 404,
  device_settled: 409,
  device_lookup_failed: 500,
  last_code_lookup_failed: 500,
  code_generation_failed: 500,
  audit_insert_failed: 500,
};

// @ts-ignore — Deno.serve disponible à l'exécution.
globalThis.Deno?.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const operatorSecret = env('LOCK_PAY_OPERATOR_SECRET') ?? '';
  if (!operatorSecret || req.headers.get('x-lock-pay-secret') !== operatorSecret) {
    return json(401, { error: 'unauthorized' });
  }

  const supabaseUrl = env('SUPABASE_URL') ?? '';
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const secretKey = env('LOCK_PAY_SECRET_KEY') ?? '';
  if (!supabaseUrl || !serviceKey || !secretKey) {
    return json(500, { error: 'server_misconfigured' });
  }

  let payload: {
    device_id?: string;
    duration_days?: number;
    issued_by?: string;
    channel?: string;
    digits?: number;
  };
  try {
    payload = await req.json();
  } catch {
    return json(400, { error: 'invalid_json' });
  }

  const deviceId = (payload.device_id ?? '').trim();
  const durationDays = Number(payload.duration_days);
  const digits = payload.digits ? Number(payload.digits) : DEFAULT_CODE_DIGITS;
  const channel = payload.channel?.trim();

  if (!deviceId) return json(400, { error: 'device_id_required' });
  if (!Number.isInteger(durationDays) || durationDays <= 0) {
    return json(400, { error: 'duration_days_invalid' });
  }
  if (!(DEFAULT_ALLOWED_DURATIONS as readonly number[]).includes(durationDays)) {
    return json(400, { error: 'duration_not_allowed', allowed: DEFAULT_ALLOWED_DURATIONS });
  }
  if (channel && !ALLOWED_CHANNELS.has(channel)) {
    return json(400, { error: 'channel_invalid' });
  }
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) {
    return json(400, { error: 'digits_invalid' });
  }

  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const result = await issueUnlockCode(supabase, secretKey, {
    deviceId,
    durationDays,
    digits,
    issuedBy: payload.issued_by ?? null,
    channel: channel ?? null,
  });

  if (!result.ok) {
    return json(ISSUE_FAILURE_HTTP[result.reason] ?? 500, { error: result.reason });
  }

  return json(200, {
    code: result.code,
    duration_days: result.durationDays,
    covered_until_day: result.coveredUntilDay,
    expires_on: result.expiresOn,
    digits: result.digits,
  });
});
