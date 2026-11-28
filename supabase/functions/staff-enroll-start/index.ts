/**
 * staff-enroll-start — étape 1 de l'enrôlement de l'app staff.
 *
 * Entrée `{ name, phone }`. Si un staff correspond, un code à 6 chiffres part sur
 * son WhatsApp (Trigenys Notify, route whatsapp-direct). La réponse est TOUJOURS
 * `202 { status: 'sent_if_known' }`, dans un temps minimal constant : on ne peut
 * pas savoir depuis l'extérieur si un numéro appartient au staff.
 */
import {
  ENROLL_START_ACCEPTED,
  OTP_PURGE_AFTER_MS,
  OTP_TTL_MS,
  buildOtpMessage,
  buildWhatsappDirectEvent,
  canResendOtp,
  generateOtpCode,
  hashOtpCode,
  hmacSha256Hex,
  padResponseTime,
  parseStartBody,
  phoneRateLimitKey,
} from '../_shared/staffEnrollment.ts';
import { assertAiRateLimit, extractClientIp, rateLimitJsonResponse } from '../_shared/rateLimit.ts';
import {
  corsHeaders,
  createAdminClient,
  findStaffByPhone,
  json,
  readHmacKey,
  sendWhatsappDirect,
} from '../_shared/staffEnrollmentDb.ts';

// @ts-ignore — Deno runtime (Supabase Edge Functions)
const Deno = globalThis.Deno;

/** Envoie un code si le staff existe et n'en a pas reçu un trop récemment. Ne lève jamais. */
const issueCodeIfKnown = async (
  hmacKey: string,
  name: string,
  phone: string,
  clientIp: string,
): Promise<void> => {
  const admin = createAdminClient();
  if (!admin) {
    console.error('[staff-enroll-start] supabase_not_configured');
    return;
  }
  try {
    const staff = await findStaffByPhone(admin, phone, name);
    if (!staff) return;

    const now = new Date();
    const { data: last, error: lastError } = await admin
      .from('staff_enrollment_otps')
      .select('created_at')
      .eq('staff_id', staff.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw new Error(`otp_lookup_failed:${lastError.code ?? 'unknown'}`);
    if (!canResendOtp(last?.created_at, now)) return;

    // Un seul code vivant par staff : les précédents sont invalidés, les vieux purgés.
    await admin
      .from('staff_enrollment_otps')
      .update({ consumed_at: now.toISOString() })
      .eq('staff_id', staff.id)
      .is('consumed_at', null);
    await admin
      .from('staff_enrollment_otps')
      .delete()
      .lt('expires_at', new Date(now.getTime() - OTP_PURGE_AFTER_MS).toISOString());

    const code = generateOtpCode();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
    const { data: inserted, error: insertError } = await admin
      .from('staff_enrollment_otps')
      .insert({
        staff_id: staff.id,
        code_hash: await hashOtpCode(hmacKey, staff.id, code),
        expires_at: expiresAt.toISOString(),
        request_ip_hash: clientIp && clientIp !== 'unknown' ? await hmacSha256Hex(hmacKey, `ip:${clientIp}`) : null,
      })
      .select('id')
      .single();
    if (insertError || !inserted) throw new Error(`otp_insert_failed:${insertError?.code ?? 'unknown'}`);

    const event = await buildWhatsappDirectEvent({
      dedupeKey: `staff-enroll:${inserted.id}`,
      recipient: phone,
      text: buildOtpMessage(code),
      now,
      expiresAt,
    });
    const sendError = await sendWhatsappDirect(event);
    if (sendError) console.error('[staff-enroll-start] send_failed', sendError);
  } catch (error) {
    // Message d'erreur technique seulement (codes Postgres), jamais de donnée staff.
    console.error('[staff-enroll-start] failed', error instanceof Error ? error.message : 'unknown');
  }
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { code: 'method_not_allowed' });

  const startedAt = Date.now();
  const hmacKey = readHmacKey();
  if (!hmacKey) {
    console.error('[staff-enroll-start] hmac_key_missing');
    return json(503, { code: 'not_configured', error: 'Service momentanément indisponible.' });
  }

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    // Corps illisible : traité comme invalide ci-dessous.
  }
  const parsed = parseStartBody(body);
  if (!parsed.ok) return json(400, { code: parsed.code });

  const limit = await assertAiRateLimit(req, 'staff-enroll-start', await phoneRateLimitKey(hmacKey, parsed.value.phone));
  if (!limit.allowed) return rateLimitJsonResponse(limit, corsHeaders);

  // L'envoi (base + WhatsApp) continue après la réponse : sa durée ne trahit pas
  // l'existence du staff. Sans EdgeRuntime (tests locaux), on l'attend.
  const work = issueCodeIfKnown(hmacKey, parsed.value.name, parsed.value.phone, extractClientIp(req));
  // @ts-ignore — EdgeRuntime est fourni par le runtime Supabase
  const edgeRuntime = globalThis.EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
  if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(work);
  else await work;
  await padResponseTime(startedAt);
  return json(202, ENROLL_START_ACCEPTED);
});
