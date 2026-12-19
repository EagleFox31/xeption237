import { describe, expect, it } from 'vitest';
import {
  buildConfigMessage,
  buildLockMessage,
  buildPingVersionMessage,
  buildUnlockMessage,
  fcmRegistrationContext,
  parseDeviceAction,
  signFcmRegistration,
  verifyFcmRegistration,
  type FcmDataPayload,
} from '../supabase/functions/_shared/lockPayFcm';
import {
  buildAssertionJwt,
  createFcmAccessToken,
  parseServiceAccount,
  sendFcmDataMessage,
  type FcmServiceAccount,
} from '../supabase/functions/_shared/lockPayFcmTransport';

// Données fictives — aucun secret réel, aucun appareil réel, aucun jeton réel.
const DEVICE_ID = '11111111-2222-3333-4444-555555555555';
const DEVICE_SECRET = 'fixture-secret-ne-pas-utiliser-en-prod';
const FCM_TOKEN = 'fixture-fcm-token-abc123';
const NOW_MS = 1_765_000_000_000; // horodatage stable
const NOW_DAY = Math.floor(NOW_MS / 86_400_000);

// ── Contrat des data-messages ─────────────────────────────────────────────────

describe('builders de data-message FCM', () => {
  it('unlock : transporte le code et les métadonnées, horodaté', () => {
    const msg = buildUnlockMessage(
      { code: '12345678', durationDays: 7, coveredUntilDay: NOW_DAY + 7, expiresOn: '2026-12-08' },
      NOW_MS,
    );
    expect(msg.type).toBe('unlock');
    expect(msg.code).toBe('12345678');
    expect(msg.duration_days).toBe('7');
    expect(msg.covered_until_day).toBe(String(NOW_DAY + 7));
    expect(msg.expires_on).toBe('2026-12-08');
    expect(msg.issued_at).toBe(String(NOW_MS));
  });

  it('unlock : rejette un code vide', () => {
    expect(() => buildUnlockMessage({ code: '', durationDays: 7, coveredUntilDay: 1, expiresOn: 'x' })).toThrow();
  });

  it('lock / ping-version : type seul + horodatage', () => {
    expect(buildLockMessage(NOW_MS)).toEqual({ type: 'lock', issued_at: String(NOW_MS) });
    expect(buildPingVersionMessage(NOW_MS)).toEqual({ type: 'ping-version', issued_at: String(NOW_MS) });
  });

  it('config : sérialise digits + durées, rejette digits/durées invalides', () => {
    const msg = buildConfigMessage({ digits: 8, durations: [7, 14, 30] }, NOW_MS);
    expect(msg).toEqual({ type: 'config', digits: '8', durations: '7,14,30', issued_at: String(NOW_MS) });
    expect(() => buildConfigMessage({ digits: 5, durations: [7] })).toThrow();
    expect(() => buildConfigMessage({ digits: 9, durations: [7] })).toThrow();
    expect(() => buildConfigMessage({ digits: 8, durations: [] })).toThrow();
  });

  it('les valeurs sont toutes des chaînes (contrainte FCM data)', () => {
    const msg = buildUnlockMessage({ code: '123456', durationDays: 14, coveredUntilDay: 10, expiresOn: 'x' }, NOW_MS);
    for (const v of Object.values(msg)) expect(typeof v).toBe('string');
  });
});

// ── Round-trip builder → parseDeviceAction (miroir serveur du mapping Android) ──

describe('parseDeviceAction (miroir du mapping Android)', () => {
  it('unlock : round-trip build → parse', () => {
    const msg = buildUnlockMessage({ code: '87654321', durationDays: 30, coveredUntilDay: 99, expiresOn: '2027-01-01' }, NOW_MS);
    expect(parseDeviceAction(msg)).toEqual({
      type: 'unlock', code: '87654321', durationDays: 30, coveredUntilDay: 99, expiresOn: '2027-01-01',
    });
  });

  it('lock / config / ping : round-trip', () => {
    expect(parseDeviceAction(buildLockMessage(NOW_MS))).toEqual({ type: 'lock' });
    expect(parseDeviceAction(buildConfigMessage({ digits: 7, durations: [7, 14] }, NOW_MS)))
      .toEqual({ type: 'config', digits: 7, durations: [7, 14] });
    expect(parseDeviceAction(buildPingVersionMessage(NOW_MS))).toEqual({ type: 'ping-version' });
  });

  it('retourne null sur message inconnu / malformé (l’app l’ignore sans crash)', () => {
    expect(parseDeviceAction(null)).toBeNull();
    expect(parseDeviceAction({} as FcmDataPayload)).toBeNull();
    expect(parseDeviceAction({ type: 'inconnu' })).toBeNull();
    expect(parseDeviceAction({ type: 'unlock', code: '', duration_days: '7', covered_until_day: '1' })).toBeNull();
    expect(parseDeviceAction({ type: 'config', digits: '5', durations: '7' })).toBeNull();
  });
});

// ── Preuve d'enregistrement du jeton (device → backend) ────────────────────────

describe('preuve d’enregistrement FCM', () => {
  it('contexte canonique domaine-séparé des codes de déblocage', () => {
    const ctx = fcmRegistrationContext(DEVICE_ID, FCM_TOKEN, NOW_DAY);
    expect(ctx).toBe(`LOCKPAY-FCMREG1|${DEVICE_ID}|${FCM_TOKEN}|${NOW_DAY}`);
  });

  it('round-trip : une preuve signée par l’appareil est acceptée', async () => {
    const proof = await signFcmRegistration(DEVICE_SECRET, DEVICE_ID, FCM_TOKEN, NOW_DAY);
    const verdict = await verifyFcmRegistration({ deviceId: DEVICE_ID, fcmToken: FCM_TOKEN, day: NOW_DAY, proof, deviceSecret: DEVICE_SECRET, nowDay: NOW_DAY });
    expect(verdict.valid).toBe(true);
  });

  it('rejette une preuve d’un autre secret / jeton / appareil', async () => {
    const proof = await signFcmRegistration(DEVICE_SECRET, DEVICE_ID, FCM_TOKEN, NOW_DAY);
    const base = { fcmToken: FCM_TOKEN, day: NOW_DAY, proof, nowDay: NOW_DAY };
    expect((await verifyFcmRegistration({ ...base, deviceId: DEVICE_ID, deviceSecret: 'autre-secret' })).reason).toBe('bad_proof');
    expect((await verifyFcmRegistration({ ...base, deviceId: 'autre-device', deviceSecret: DEVICE_SECRET })).reason).toBe('bad_proof');
    const proofAutreToken = await signFcmRegistration(DEVICE_SECRET, DEVICE_ID, 'autre-token', NOW_DAY);
    expect((await verifyFcmRegistration({ deviceId: DEVICE_ID, fcmToken: FCM_TOKEN, day: NOW_DAY, proof: proofAutreToken, deviceSecret: DEVICE_SECRET, nowDay: NOW_DAY })).reason).toBe('bad_proof');
  });

  it('rejette un jour hors tolérance (anti-rejeu)', async () => {
    const staleDay = NOW_DAY - 5;
    const proof = await signFcmRegistration(DEVICE_SECRET, DEVICE_ID, FCM_TOKEN, staleDay);
    const verdict = await verifyFcmRegistration({ deviceId: DEVICE_ID, fcmToken: FCM_TOKEN, day: staleDay, proof, deviceSecret: DEVICE_SECRET, nowDay: NOW_DAY });
    expect(verdict).toEqual({ valid: false, reason: 'stale_day' });
  });

  it('accepte hier et demain (tolérance ±1 jour)', async () => {
    for (const day of [NOW_DAY - 1, NOW_DAY + 1]) {
      const proof = await signFcmRegistration(DEVICE_SECRET, DEVICE_ID, FCM_TOKEN, day);
      expect((await verifyFcmRegistration({ deviceId: DEVICE_ID, fcmToken: FCM_TOKEN, day, proof, deviceSecret: DEVICE_SECRET, nowDay: NOW_DAY })).valid).toBe(true);
    }
  });
});

// ── Transport HTTP v1 (OAuth + envoi), fetch injecté, zéro réseau réel ─────────

/** Génère un service account fictif avec une vraie clé RSA (pour signer le JWT RS256 en test). */
async function makeFixtureServiceAccount(): Promise<FcmServiceAccount> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const b64 = Buffer.from(new Uint8Array(pkcs8)).toString('base64').replace(/(.{64})/g, '$1\n');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;
  return {
    project_id: 'fixture-project',
    client_email: 'fixture@fixture.iam.gserviceaccount.com',
    private_key: pem,
    token_uri: 'https://oauth2.googleapis.com/token',
  };
}

function decodeJwtPart(part: string): Record<string, unknown> {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

describe('transport FCM', () => {
  it('parseServiceAccount : accepte un SA complet, rejette un incomplet', () => {
    expect(() => parseServiceAccount('{}')).toThrow();
    expect(() => parseServiceAccount('pas du json')).toThrow();
    const sa = parseServiceAccount(JSON.stringify({ project_id: 'p', client_email: 'e', private_key: 'k' }));
    expect(sa.token_uri).toBe('https://oauth2.googleapis.com/token');
  });

  it('buildAssertionJwt : claims OAuth corrects (iss, scope, aud, exp)', async () => {
    const sa = await makeFixtureServiceAccount();
    const nowSeconds = Math.floor(NOW_MS / 1000);
    const jwt = await buildAssertionJwt(sa, nowSeconds);
    const [header, claims] = jwt.split('.');
    expect(decodeJwtPart(header)).toEqual({ alg: 'RS256', typ: 'JWT' });
    const c = decodeJwtPart(claims) as Record<string, unknown>;
    expect(c.iss).toBe(sa.client_email);
    expect(c.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
    expect(c.aud).toBe(sa.token_uri);
    expect(c.iat).toBe(nowSeconds);
    expect(c.exp).toBe(nowSeconds + 3600);
  });

  it('createFcmAccessToken : échange le JWT contre un access_token (fetch injecté)', async () => {
    const sa = await makeFixtureServiceAccount();
    let capturedUrl = '';
    const fetchFn = (async (url: string, init?: RequestInit) => {
      capturedUrl = String(url);
      const body = String(init?.body ?? '');
      expect(body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
      expect(body).toContain('assertion=');
      return new Response(JSON.stringify({ access_token: 'fake-access-token' }), { status: 200 });
    }) as unknown as typeof fetch;
    const token = await createFcmAccessToken(sa, { fetchFn, nowSeconds: Math.floor(NOW_MS / 1000) });
    expect(token).toBe('fake-access-token');
    expect(capturedUrl).toBe(sa.token_uri);
  });

  it('createFcmAccessToken : échec HTTP → exception sans divulguer le corps', async () => {
    const sa = await makeFixtureServiceAccount();
    const fetchFn = (async () => new Response('secret details', { status: 401 })) as unknown as typeof fetch;
    await expect(createFcmAccessToken(sa, { fetchFn })).rejects.toThrow(/401/);
  });

  it('sendFcmDataMessage : POST data-only haute priorité vers la bonne URL', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;
    let capturedAuth = '';
    const fetchFn = (async (url: string, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedAuth = String((init?.headers as Record<string, string>)?.authorization ?? '');
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ name: 'projects/p/messages/42' }), { status: 200 });
    }) as unknown as typeof fetch;
    const res = await sendFcmDataMessage({
      projectId: 'fixture-project', accessToken: 'fake-access-token', deviceToken: FCM_TOKEN,
      data: buildLockMessage(NOW_MS), fetchFn,
    });
    expect(res).toEqual({ ok: true, status: 200, name: 'projects/p/messages/42' });
    expect(capturedUrl).toBe('https://fcm.googleapis.com/v1/projects/fixture-project/messages:send');
    expect(capturedAuth).toBe('Bearer fake-access-token');
    expect(capturedBody.message.token).toBe(FCM_TOKEN);
    expect(capturedBody.message.android.priority).toBe('high');
    expect(capturedBody.message.notification).toBeUndefined(); // data-only
    expect(capturedBody.message.data.type).toBe('lock');
  });

  it('sendFcmDataMessage : jeton périmé → errorCode normalisé, jamais d’exception', async () => {
    const fetchFn = (async () => new Response(
      JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }),
      { status: 404 },
    )) as unknown as typeof fetch;
    const res = await sendFcmDataMessage({ projectId: 'p', accessToken: 't', deviceToken: FCM_TOKEN, data: buildLockMessage(NOW_MS), fetchFn });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(404);
    expect(res.errorCode).toBe('UNREGISTERED');
  });
});
