/**
 * staff-enroll-verify — étape 2 de l'enrôlement de l'app staff.
 *
 * Entrée `{ phone, code }`. Si le code est bon, renvoie un `tokenHash` que l'app
 * échange contre une session Supabase (`auth.verifyOtp({ type: 'magiclink', token_hash })`),
 * plus de quoi confirmer la boutique. Aucun mot de passe : la possession du
 * WhatsApp du staff fait foi. Tout échec renvoie le même code générique.
 */
import {
  evaluateOtpAttempt,
  hashOtpCode,
  isAuthUserBanned,
  parseVerifyBody,
  phoneRateLimitKey,
  timingSafeEqualHex,
  type OtpRow,
} from '../_shared/staffEnrollment.ts';
import { assertAiRateLimit, rateLimitJsonResponse } from '../_shared/rateLimit.ts';
import {
  corsHeaders,
  createAdminClient,
  findStaffByPhone,
  json,
  listActiveStores,
  readHmacKey,
  type StaffRow,
} from '../_shared/staffEnrollmentDb.ts';

// @ts-ignore — Deno runtime (Supabase Edge Functions)
const Deno = globalThis.Deno;

const INVALID = { code: 'invalid_or_expired', error: 'Code incorrect ou expiré. Demandez un nouveau code.' };
const DISABLED = { code: 'account_disabled', error: 'Ce compte est désactivé. Voyez avec la direction.' };
const UNAVAILABLE = { code: 'unavailable', error: 'Service momentanément indisponible. Réessayez.' };

type OtpRecord = OtpRow & { id: string; code_hash: string };

/** Métadonnées d'affichage, alignées sur create-staff-auth (nom visible dans Supabase Auth). */
const staffUserMetadata = (staff: StaffRow) => ({
  full_name: staff.name,
  name: staff.name,
  display_name: staff.name,
  staff_name: staff.name,
});

/** Crée le compte auth s'il n'existe pas (premier passage d'un vendeur jamais connecté). */
const ensureAuthUser = async (admin: NonNullable<ReturnType<typeof createAdminClient>>, staff: StaffRow) => {
  const { error } = await admin.auth.admin.createUser({
    email: staff.email,
    email_confirm: true,
    user_metadata: staffUserMetadata(staff),
  });
  // « déjà inscrit » est l'issue normale pour un staff qui a déjà un compte.
  if (error && !/already|registered|exists/i.test(error.message ?? '')) {
    throw new Error(`auth_create_failed:${error.status ?? 'unknown'}`);
  }
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { code: 'method_not_allowed' });

  const hmacKey = readHmacKey();
  const admin = createAdminClient();
  if (!hmacKey || !admin) {
    console.error('[staff-enroll-verify] not_configured');
    return json(503, UNAVAILABLE);
  }

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    // Corps illisible : traité comme invalide ci-dessous.
  }
  const parsed = parseVerifyBody(body);
  if (!parsed.ok) return json(400, { code: parsed.code });
  const { phone, code } = parsed.value;

  const limit = await assertAiRateLimit(req, 'staff-enroll-verify', await phoneRateLimitKey(hmacKey, phone));
  if (!limit.allowed) return rateLimitJsonResponse(limit, corsHeaders);

  try {
    const staff = await findStaffByPhone(admin, phone);
    if (!staff) return json(401, INVALID);

    const { data: otp, error: otpError } = await admin
      .from('staff_enrollment_otps')
      .select('id, code_hash, expires_at, attempts, consumed_at')
      .eq('staff_id', staff.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<OtpRecord>();
    if (otpError) throw new Error(`otp_lookup_failed:${otpError.code ?? 'unknown'}`);

    const matches = otp ? timingSafeEqualHex(await hashOtpCode(hmacKey, staff.id, code), otp.code_hash) : false;
    const verdict = evaluateOtpAttempt(otp, matches);
    if (!otp || verdict === 'missing') return json(401, INVALID);

    // Compare-and-set : deux essais simultanés ne peuvent pas compter pour un seul.
    const { data: counted } = await admin
      .from('staff_enrollment_otps')
      .update({ attempts: otp.attempts + 1 })
      .eq('id', otp.id)
      .eq('attempts', otp.attempts)
      .select('id');
    if (verdict !== 'ok' || !counted?.length) return json(401, INVALID);

    // Consommation atomique : un code ne sert qu'une fois, même en double envoi.
    const { data: consumed } = await admin
      .from('staff_enrollment_otps')
      .update({ consumed_at: new Date().toISOString() })
      .eq('id', otp.id)
      .is('consumed_at', null)
      .select('id');
    if (!consumed?.length) return json(401, INVALID);

    await ensureAuthUser(admin, staff);
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: staff.email,
    });
    if (linkError || !link?.properties?.hashed_token) {
      throw new Error(`generate_link_failed:${linkError?.status ?? 'unknown'}`);
    }
    if (isAuthUserBanned((link.user as { banned_until?: string | null } | null)?.banned_until)) {
      return json(403, DISABLED);
    }

    const stores = await listActiveStores(admin);
    return json(200, {
      tokenHash: link.properties.hashed_token,
      staff: { name: staff.name, role: staff.role, storeId: staff.store_id },
      stores,
    });
  } catch (error) {
    console.error('[staff-enroll-verify] failed', error instanceof Error ? error.message : 'unknown');
    return json(503, UNAVAILABLE);
  }
});
