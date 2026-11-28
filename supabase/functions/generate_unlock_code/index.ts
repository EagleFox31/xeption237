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
import {
  DEFAULT_ALLOWED_DURATIONS,
  DEFAULT_CODE_DIGITS,
  dayIndex,
  generateUnlockCode,
  nextCoveredUntilDay,
} from '../_shared/lockPayCode.ts';
import { decryptDeviceSecret } from '../_shared/lockPaySecret.ts';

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

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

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

  const { data: device, error: deviceError } = await supabase
    .schema('lock_pay')
    .from('device')
    .select('id, status, device_secret_encrypted')
    .eq('id', deviceId)
    .maybeSingle();

  if (deviceError) {
    console.error('generate_unlock_code: device lookup failed', deviceError);
    return json(500, { error: 'device_lookup_failed' });
  }
  if (!device) return json(404, { error: 'device_not_found' });
  if (device.status === 'settled') return json(409, { error: 'device_settled' });

  // Monotonie : couverture strictement > au plus grand covered_until_day déjà émis et > aujourd'hui.
  const { data: lastCode, error: lastError } = await supabase
    .schema('lock_pay')
    .from('unlock_code')
    .select('covered_until_day')
    .eq('device_id', deviceId)
    .order('covered_until_day', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lastError) {
    console.error('generate_unlock_code: last code lookup failed', lastError);
    return json(500, { error: 'last_code_lookup_failed' });
  }

  const nowDay = dayIndex();
  const previousCovered = lastCode?.covered_until_day ?? -1;
  const coveredUntilDay = nextCoveredUntilDay(durationDays, nowDay, previousCovered);

  let code: string;
  try {
    const deviceSecret = await decryptDeviceSecret(device.device_secret_encrypted, secretKey);
    code = await generateUnlockCode(deviceSecret, { deviceId, coveredUntilDay, durationDays }, digits);
  } catch (e) {
    // Ne jamais inclure le secret ni le code dans le log d'erreur.
    console.error('generate_unlock_code: code generation failed', (e as Error)?.message);
    return json(500, { error: 'code_generation_failed' });
  }

  const codeSha256 = await sha256Hex(code);
  const { error: insertError } = await supabase
    .schema('lock_pay')
    .from('unlock_code')
    .insert({
      device_id: deviceId,
      covered_until_day: coveredUntilDay,
      duration_days: durationDays,
      code_sha256: codeSha256,
      issued_by: payload.issued_by ?? null,
      channel: channel ?? null,
    });

  if (insertError) {
    console.error('generate_unlock_code: audit insert failed', insertError);
    return json(500, { error: 'audit_insert_failed' });
  }

  // covered_until_day → date lisible (fin de couverture, minuit UTC du lendemain de la période).
  const expiresOn = new Date((coveredUntilDay + 1) * 86_400_000).toISOString().slice(0, 10);

  return json(200, {
    code,
    duration_days: durationDays,
    covered_until_day: coveredUntilDay,
    expires_on: expiresOn,
    digits,
  });
});
