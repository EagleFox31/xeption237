/**
 * staff-enroll-complete — étape 3 de l'enrôlement de l'app staff (session requise).
 *
 * Entrée `{ deviceId, storeId?, appVersion?, platform? }`. Enregistre l'appareil
 * dans `staff_app_devices` avec la boutique confirmée. Ne modifie PAS
 * `staff.store_id` : un écart est renvoyé (`storeMismatch`), stocké dans
 * `store_id_confirmed` et signalé à la direction par WhatsApp (best effort).
 */
import {
  STORE_MISMATCH_ALERT_TTL_MS,
  buildStoreMismatchMessage,
  buildWhatsappDirectEvent,
  parseCompleteBody,
  shouldAlertStoreMismatch,
  storeMismatchDedupeKey,
} from '../_shared/staffEnrollment.ts';
import { assertAuthenticatedStaff, staffAuthJsonResponse } from '../_shared/staffAuth.ts';
import {
  corsHeaders,
  createAdminClient,
  findStaffByEmail,
  json,
  listActiveStores,
  listDirectionPhones,
  sendWhatsappDirect,
  type ActiveStore,
  type StaffRow,
} from '../_shared/staffEnrollmentDb.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

// @ts-ignore — Deno runtime (Supabase Edge Functions)
const Deno = globalThis.Deno;

/** Prévient la direction d'un écart de boutique. N'échoue jamais : l'enrôlement ne dépend pas de notify. */
const alertDirectionStoreMismatch = async (
  admin: SupabaseClient,
  staff: StaffRow,
  deviceId: string,
  declared: ActiveStore,
  stores: ActiveStore[],
): Promise<void> => {
  try {
    const recipients = await listDirectionPhones(admin, staff.id);
    const text = buildStoreMismatchMessage({
      staffName: staff.name,
      declaredStoreName: declared.name,
      expectedStoreName: stores.find((s) => s.id === staff.store_id)?.name ?? null,
    });
    const now = new Date();
    const expiresAt = new Date(now.getTime() + STORE_MISMATCH_ALERT_TTL_MS);
    for (const recipient of recipients) {
      const event = await buildWhatsappDirectEvent({
        dedupeKey: storeMismatchDedupeKey(staff.id, deviceId, declared.id, recipient),
        recipient,
        text,
        now,
        expiresAt,
      });
      const sendError = await sendWhatsappDirect(event);
      if (sendError) console.error('[staff-enroll-complete] mismatch_alert_failed', sendError);
    }
  } catch (error) {
    console.error('[staff-enroll-complete] mismatch_alert_failed', error instanceof Error ? error.message : 'unknown');
  }
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { code: 'method_not_allowed' });

  const auth = await assertAuthenticatedStaff(req);
  if (!auth.ok) return staffAuthJsonResponse(auth, corsHeaders);

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    // Corps illisible : traité comme invalide ci-dessous.
  }
  const parsed = parseCompleteBody(body);
  if (!parsed.ok) return json(400, { code: parsed.code });
  const { deviceId, storeId, appVersion, platform } = parsed.value;

  const admin = createAdminClient();
  if (!admin) return json(503, { code: 'unavailable' });

  try {
    const staff = await findStaffByEmail(admin, auth.email);
    if (!staff) return json(403, { code: 'staff_not_found', error: 'Profil staff introuvable.' });

    const stores = storeId ? await listActiveStores(admin) : [];
    const declared = storeId ? stores.find((s) => s.id === storeId) : undefined;
    if (storeId && !declared) return json(400, { code: 'invalid_store' });

    const { data: existing, error: lookupError } = await admin
      .from('staff_app_devices')
      .select('id, revoked_at, store_id_confirmed')
      .eq('staff_id', staff.id)
      .eq('device_id', deviceId)
      .maybeSingle<{ id: string; revoked_at: string | null; store_id_confirmed: string | null }>();
    if (lookupError) throw new Error(`device_lookup_failed:${lookupError.code ?? 'unknown'}`);

    // Un appareil révoqué par la direction le reste : refaire l'OTP ne le réactive pas.
    if (existing?.revoked_at) {
      return json(403, { code: 'device_revoked', error: 'Cet appareil a été retiré par la direction.' });
    }

    const now = new Date().toISOString();
    const fields = { platform, app_version: appVersion, store_id_confirmed: storeId, last_seen_at: now };
    const { error: writeError } = existing
      ? await admin.from('staff_app_devices').update(fields).eq('id', existing.id)
      : await admin.from('staff_app_devices').insert({ ...fields, staff_id: staff.id, device_id: deviceId });
    if (writeError) throw new Error(`device_write_failed:${writeError.code ?? 'unknown'}`);

    if (
      declared &&
      shouldAlertStoreMismatch({
        declaredStoreId: storeId,
        staffStoreId: staff.store_id,
        previousDeclaredStoreId: existing?.store_id_confirmed,
      })
    ) {
      const alert = alertDirectionStoreMismatch(admin, staff, deviceId, declared, stores);
      // @ts-ignore — EdgeRuntime est fourni par le runtime Supabase
      const edgeRuntime = globalThis.EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
      if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(alert);
      else await alert;
    }

    return json(200, {
      enrolled: true,
      storeMismatch: Boolean(storeId && storeId !== staff.store_id),
    });
  } catch (error) {
    console.error('[staff-enroll-complete] failed', error instanceof Error ? error.message : 'unknown');
    return json(503, { code: 'unavailable', error: 'Service momentanément indisponible. Réessayez.' });
  }
});
