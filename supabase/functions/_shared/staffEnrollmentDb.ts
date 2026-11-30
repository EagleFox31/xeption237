/**
 * Accès base et HTTP communs aux Edge Functions `staff-enroll-*`.
 * Règles pures : `staffEnrollment.ts`. Ici : effets (service_role, notify).
 * Aucun log ne contient de téléphone, de code, de nom ni d'email.
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  DEFAULT_NOTIFY_DIRECT_URL,
  DIRECTION_ROLES,
  normalizeCameroonPhone,
  personNameMatches,
} from './staffEnrollment.ts';

// @ts-ignore — Deno runtime (Supabase Edge Functions)
const Deno = globalThis.Deno;

/** Longueur minimale du secret HMAC (32 octets d'entropie attendus). */
export const MIN_HMAC_KEY_LENGTH = 32;

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extra },
  });

export const readEnv = (name: string): string => (Deno.env.get(name) ?? '').trim();

/** Secret HMAC des codes ; `null` si absent ou trop court (la fonction refuse alors de servir). */
export const readHmacKey = (): string | null => {
  const key = readEnv('STAFF_OTP_HMAC_KEY');
  return key.length >= MIN_HMAC_KEY_LENGTH ? key : null;
};

export const createAdminClient = (): SupabaseClient | null => {
  const url = readEnv('SUPABASE_URL');
  const serviceKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
};

export type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: string | null;
  phone: string | null;
  store_id: string | null;
};

const STAFF_COLUMNS = 'id, name, email, role, phone, store_id';

/**
 * Staff dont le téléphone (normalisé) correspond, et le nom aussi s'il est fourni.
 * La table staff est petite : comparer en mémoire tolère les formats de saisie
 * historiques (espaces, sans +237) sans requête fragile.
 */
export const findStaffByPhone = async (
  admin: SupabaseClient,
  e164: string,
  name?: string,
): Promise<StaffRow | null> => {
  const { data, error } = await admin.from('staff').select(STAFF_COLUMNS).not('phone', 'is', null);
  if (error) throw new Error(`staff_lookup_failed:${error.code ?? 'unknown'}`);
  const matches = ((data ?? []) as StaffRow[]).filter(
    (s) => normalizeCameroonPhone(s.phone) === e164 && (name === undefined || personNameMatches(name, s.name)),
  );
  // Deux staff sur le même numéro : ambigu, on n'envoie rien.
  return matches.length === 1 ? matches[0] : null;
};

export const findStaffByEmail = async (admin: SupabaseClient, email: string): Promise<StaffRow | null> => {
  const { data, error } = await admin.from('staff').select(STAFF_COLUMNS).ilike('email', email).limit(2);
  if (error) throw new Error(`staff_lookup_failed:${error.code ?? 'unknown'}`);
  const rows = (data ?? []) as StaffRow[];
  return rows.length === 1 ? rows[0] : null;
};

/** Numéros WhatsApp (E.164, uniques) de la direction, hors l'auteur de l'action. */
export const listDirectionPhones = async (admin: SupabaseClient, excludeStaffId: string): Promise<string[]> => {
  const { data, error } = await admin
    .from('staff')
    .select('id, phone')
    .in('role', [...DIRECTION_ROLES])
    .not('phone', 'is', null);
  if (error) throw new Error(`direction_lookup_failed:${error.code ?? 'unknown'}`);
  const phones = ((data ?? []) as { id: string; phone: string | null }[])
    .filter((s) => s.id !== excludeStaffId)
    .map((s) => normalizeCameroonPhone(s.phone))
    .filter((p): p is string => p !== null);
  return [...new Set(phones)];
};

export type ActiveStore = { id: string; code: string | null; name: string; city: string | null };

export const listActiveStores = async (admin: SupabaseClient): Promise<ActiveStore[]> => {
  const { data, error } = await admin
    .from('stores')
    .select('id, code, name, city')
    .eq('active', true)
    .order('name', { ascending: true });
  if (error) throw new Error(`stores_lookup_failed:${error.code ?? 'unknown'}`);
  return (data ?? []) as ActiveStore[];
};

/** Codes d'erreur publiés par Trigenys Notify : seuls ceux-là sont journalisés. */
const NOTIFY_ERROR_CODES = new Set([
  'CHANNEL_DISABLED',
  'PROJECT_NOT_ALLOWED',
  'WAHA_NOT_CONFIGURED',
  'WAHA_INVALID_CONFIG',
  'INGEST_NOT_CONFIGURED',
  'UNAUTHORIZED',
  'NETWORK_ERROR',
  'NETWORK_TIMEOUT',
  'NETWORK_TRANSPORT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_REJECTED',
  'RATE_LIMITED',
  'INVALID_EVENT',
]);

const NOTIFY_TIMEOUT_MS = 20_000;
/**
 * Clé propre à la route whatsapp-direct (côté Notify : `WHATSAPP_DIRECT_XEPTION_INGEST_KEY`).
 * Distincte de `XEPTION_NOTIFY_INGEST_KEY` (routage des groupes) : Notify vérifie une clé par canal.
 */
export const WHATSAPP_DIRECT_KEY_ENV = 'XEPTION_WHATSAPP_DIRECT_INGEST_KEY';

/** Envoie l'événement whatsapp-direct ; renvoie `null` si accepté (202), sinon un code sûr à journaliser. */
export const sendWhatsappDirect = async (
  event: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> => {
  const ingestKey = readEnv(WHATSAPP_DIRECT_KEY_ENV);
  if (ingestKey.length < MIN_HMAC_KEY_LENGTH) return 'ingest_key_missing';
  const url = readEnv('STAFF_OTP_NOTIFY_URL') || DEFAULT_NOTIFY_DIRECT_URL;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-notify-auth': ingestKey },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
    });
    if (res.status === 202) return null;
    let detail = '';
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error === 'string' && NOTIFY_ERROR_CODES.has(body.error)) detail = `_${body.error}`;
    } catch {
      // Corps non JSON : seul le statut est journalisé.
    }
    return `notify_http_${res.status}${detail}`;
  } catch (error) {
    return error instanceof DOMException && error.name === 'TimeoutError' ? 'notify_timeout' : 'notify_network';
  }
};
