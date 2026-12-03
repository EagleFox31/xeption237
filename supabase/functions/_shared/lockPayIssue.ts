/**
 * Lock-Pay — émission d'un code de déblocage (orchestration DB partagée).
 *
 * Source UNIQUE de la logique « émettre un code » : charge l'appareil, calcule la période couverte
 * monotone, déchiffre le `device_secret`, génère le code hors ligne (HMAC tronqué) et trace son hash
 * dans `lock_pay.unlock_code`. `generate_unlock_code` (opérateur) ET `notify_device` (push) l'appellent
 * — aucune copie de cette logique ailleurs (DRY, « modules pas monolithes »). Le code en clair et le
 * `device_secret` ne sont JAMAIS journalisés.
 *
 * Les primitives pures (période, HMAC) viennent de `lockPayCode.ts` ; ce module n'ajoute que le I/O
 * base + déchiffrement. Il renvoie un résultat structuré (jamais d'exception sur un échec métier)
 * pour que chaque appelant choisisse son canal de réponse (JSON opérateur vs push).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { DEFAULT_CODE_DIGITS, dayIndex, generateUnlockCode, nextCoveredUntilDay } from './lockPayCode.ts';
import { decryptDeviceSecret } from './lockPaySecret.ts';

export interface IssueUnlockParams {
  deviceId: string;
  durationDays: number;
  digits?: number;
  /** Traçabilité audit (opérateur, « fcm:paiement », etc.). */
  issuedBy?: string | null;
  /** Canal d'émission (sms, whatsapp, fcm…). */
  channel?: string | null;
}

export interface IssuedUnlock {
  code: string;
  durationDays: number;
  coveredUntilDay: number;
  /** Fin de couverture lisible (YYYY-MM-DD). */
  expiresOn: string;
  digits: number;
}

export type IssueFailureReason =
  | 'device_not_found'
  | 'device_settled'
  | 'device_lookup_failed'
  | 'last_code_lookup_failed'
  | 'code_generation_failed'
  | 'audit_insert_failed';

export type IssueResult = ({ ok: true } & IssuedUnlock) | { ok: false; reason: IssueFailureReason };

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Émet un nouveau code de déblocage pour `deviceId` et le trace. `secretKey` = passphrase de
 * déchiffrement (LOCK_PAY_SECRET_KEY, hors base). `nowDay` injectable pour les tests.
 */
export async function issueUnlockCode(
  supabase: SupabaseClient,
  secretKey: string,
  params: IssueUnlockParams,
  nowDay: number = dayIndex(),
): Promise<IssueResult> {
  const { deviceId, durationDays } = params;
  const digits = params.digits ?? DEFAULT_CODE_DIGITS;

  const { data: device, error: deviceError } = await supabase
    .schema('lock_pay')
    .from('device')
    .select('id, status, device_secret_encrypted')
    .eq('id', deviceId)
    .maybeSingle();

  if (deviceError) {
    console.error('issueUnlockCode: device lookup failed', deviceError);
    return { ok: false, reason: 'device_lookup_failed' };
  }
  if (!device) return { ok: false, reason: 'device_not_found' };
  if (device.status === 'settled') return { ok: false, reason: 'device_settled' };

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
    console.error('issueUnlockCode: last code lookup failed', lastError);
    return { ok: false, reason: 'last_code_lookup_failed' };
  }

  const previousCovered = lastCode?.covered_until_day ?? -1;
  const coveredUntilDay = nextCoveredUntilDay(durationDays, nowDay, previousCovered);

  let code: string;
  try {
    const deviceSecret = await decryptDeviceSecret(device.device_secret_encrypted, secretKey);
    code = await generateUnlockCode(deviceSecret, { deviceId, coveredUntilDay, durationDays }, digits);
  } catch (e) {
    // Ne jamais inclure le secret ni le code dans le log d'erreur.
    console.error('issueUnlockCode: code generation failed', (e as Error)?.message);
    return { ok: false, reason: 'code_generation_failed' };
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
      issued_by: params.issuedBy ?? null,
      channel: params.channel ?? null,
    });

  if (insertError) {
    console.error('issueUnlockCode: audit insert failed', insertError);
    return { ok: false, reason: 'audit_insert_failed' };
  }

  // covered_until_day → date lisible (minuit UTC du lendemain de la fin de période).
  const expiresOn = new Date((coveredUntilDay + 1) * 86_400_000).toISOString().slice(0, 10);

  return { ok: true, code, durationDays, coveredUntilDay, expiresOn, digits };
}
