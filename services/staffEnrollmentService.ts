import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import type { EnrollStore } from '../utils/staffEnrollment';

/**
 * Appels réseau de l'enrôlement de l'app staff (Edge Functions `staff-enroll-*`).
 * Les échecs remontent en `EnrollmentError` avec un code stable ; le texte
 * affiché vient de `enrollmentErrorMessage()` (utils/staffEnrollment.ts).
 */
export class EnrollmentError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'EnrollmentError';
  }
}

const HTTP_RATE_LIMITED = 429;

const toEnrollmentError = async (error: unknown): Promise<EnrollmentError> => {
  if (error instanceof FunctionsHttpError) {
    if (error.context.status === HTTP_RATE_LIMITED) return new EnrollmentError('rate_limited');
    try {
      const body = (await error.context.json()) as { code?: unknown };
      if (typeof body?.code === 'string') return new EnrollmentError(body.code);
    } catch {
      /* corps illisible */
    }
  }
  return new EnrollmentError('network');
};

const invoke = async <T>(name: string, body: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) throw await toEnrollmentError(error);
  return data as T;
};

/** Demande l'envoi du code. Réponse identique que le staff existe ou non (anti-énumération). */
export const requestEnrollmentCode = async (name: string, phone: string): Promise<void> => {
  await invoke('staff-enroll-start', { name, phone });
};

export type VerifiedEnrollment = {
  staffName: string;
  storeId: string | null;
  stores: EnrollStore[];
};

/** Vérifie le code puis ouvre la session Supabase (aucun mot de passe). */
export const verifyEnrollmentCode = async (phone: string, code: string): Promise<VerifiedEnrollment> => {
  const data = await invoke<{
    tokenHash?: string;
    staff?: { name?: string; storeId?: string | null };
    stores?: EnrollStore[];
  }>('staff-enroll-verify', { phone, code });
  if (!data?.tokenHash) throw new EnrollmentError('invalid_or_expired');

  const { error } = await supabase.auth.verifyOtp({ type: 'magiclink', token_hash: data.tokenHash });
  if (error) {
    console.error('verifyOtp (enrôlement staff):', error);
    throw new EnrollmentError('invalid_or_expired');
  }
  return {
    staffName: data.staff?.name ?? '',
    storeId: data.staff?.storeId ?? null,
    stores: Array.isArray(data.stores) ? data.stores : [],
  };
};

export type DeviceRegistration = {
  deviceId: string;
  storeId: string | null;
  appVersion: string | null;
  platform: 'android' | 'ios' | 'web' | null;
};

/** Enregistre l'appareil et la boutique confirmée (session requise). */
export const registerStaffDevice = async (input: DeviceRegistration): Promise<{ storeMismatch: boolean }> => {
  const data = await invoke<{ storeMismatch?: boolean }>('staff-enroll-complete', input);
  return { storeMismatch: Boolean(data?.storeMismatch) };
};

/** Signale l'activité de l'appareil. Ne lève jamais : `false` = appareil inconnu ou révoqué. */
export const sendAppHeartbeat = async (deviceId: string, appVersion: string | null): Promise<boolean> => {
  const { data, error } = await supabase.rpc('my_app_heartbeat', {
    p_device_id: deviceId,
    p_app_version: appVersion,
  });
  if (error) {
    console.warn('my_app_heartbeat:', error);
    return true; // réseau : ne pas déconnecter sur une simple coupure
  }
  return data === true;
};
