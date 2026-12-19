/**
 * Lock-Pay — transport FCM HTTP v1 (RÉSEAU, adaptateur).
 *
 * Étape 1 du plan « soft lock renforcé ». Ce module est le SEUL à ouvrir des sockets : il obtient un
 * jeton OAuth à partir du service account Firebase (JWT RS256 → oauth2) puis poste un data-message
 * via l'API FCM HTTP v1. La logique pure (contrat des messages, preuve d'enregistrement) vit dans
 * `lockPayFcm.ts` — frontière core/adaptateur (RAIDER E), pour que `lockPayFcm.ts` reste testable sans
 * réseau et ce module testable avec un `fetch` injecté.
 *
 * ⚠️ Le service account (clé privée RS256) ne vit QUE dans une variable d'env edge
 * (`LOCK_PAY_FCM_SERVICE_ACCOUNT`), jamais commité, jamais journalisé. Aucune valeur sensible
 * (clé privée, access token, jeton FCM) ne doit apparaître dans un log.
 *
 * WebCrypto pur (`globalThis.crypto.subtle`) : tourne à l'identique côté Deno (Edge) et Node (tests).
 */

import type { FcmDataPayload } from './lockPayFcm.ts';

/** Champs utiles du service account Firebase (format JSON Google). */
export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  /** Clé privée PEM (PKCS#8, « -----BEGIN PRIVATE KEY----- … »). */
  private_key: string;
  /** Endpoint OAuth2 (défaut Google). */
  token_uri?: string;
}

const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const JWT_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/** `fetch` compatible, injectable pour les tests (défaut : global). */
export type FetchFn = typeof fetch;

const encoder = new TextEncoder();

/** Parse et valide le JSON du service account (depuis la variable d'env). Jette si incomplet. */
export function parseServiceAccount(raw: string): FcmServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('LOCK_PAY_FCM_SERVICE_ACCOUNT: JSON invalide');
  }
  const sa = parsed as Partial<FcmServiceAccount>;
  if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
    throw new Error('service account incomplet (project_id / client_email / private_key requis)');
  }
  return {
    project_id: sa.project_id,
    client_email: sa.client_email,
    private_key: sa.private_key,
    token_uri: sa.token_uri ?? GOOGLE_TOKEN_URI,
  };
}

function base64UrlFromBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlFromString(s: string): string {
  return base64UrlFromBytes(encoder.encode(s));
}

/** PEM PKCS#8 → ArrayBuffer (DER) pour `crypto.subtle.importKey`. */
function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function signRs256(privateKeyPem: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(data));
  return base64UrlFromBytes(new Uint8Array(sig));
}

/** Construit et signe le JWT d'assertion OAuth2 (RS256). `nowSeconds` injectable pour les tests. */
export async function buildAssertionJwt(
  sa: FcmServiceAccount,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope: FCM_SCOPE,
    aud: sa.token_uri ?? GOOGLE_TOKEN_URI,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  };
  const signingInput = `${base64UrlFromString(JSON.stringify(header))}.${base64UrlFromString(JSON.stringify(claims))}`;
  const signature = await signRs256(sa.private_key, signingInput);
  return `${signingInput}.${signature}`;
}

export interface AccessTokenOptions {
  fetchFn?: FetchFn;
  nowSeconds?: number;
}

/** Échange le JWT contre un access token OAuth2. Ne jamais journaliser la valeur retournée. */
export async function createFcmAccessToken(
  sa: FcmServiceAccount,
  options: AccessTokenOptions = {},
): Promise<string> {
  const { fetchFn = fetch, nowSeconds } = options;
  const assertion = await buildAssertionJwt(sa, nowSeconds);
  const body = new URLSearchParams({ grant_type: JWT_GRANT, assertion });
  const res = await fetchFn(sa.token_uri ?? GOOGLE_TOKEN_URI, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    // On ne journalise PAS le corps : il peut contenir des détails du service account.
    throw new Error(`OAuth FCM échoué (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('OAuth FCM: access_token absent');
  return json.access_token;
}

export interface SendResult {
  ok: boolean;
  status: number;
  /** Nom de message FCM (`projects/…/messages/…`) si succès. */
  name?: string;
  /** Code d'erreur FCM normalisé (ex. `UNREGISTERED` → jeton à purger). */
  errorCode?: string;
}

export interface SendParams {
  projectId: string;
  accessToken: string;
  /** Jeton d'enregistrement FCM de l'appareil cible. */
  deviceToken: string;
  data: FcmDataPayload;
  fetchFn?: FetchFn;
}

/**
 * Envoie un data-message haute priorité via FCM HTTP v1.
 *
 * Priorité haute : requise pour réveiller l'app en veille (auto-unlock au paiement). Data-only (pas
 * de clé `notification`) : rien ne s'affiche, le `LockPayMessagingService` traite la charge en
 * silence. Renvoie un résultat structuré (jamais d'exception sur une erreur HTTP) pour que l'appelant
 * décide du repli hors ligne — un `UNREGISTERED`/`404` signale un jeton périmé à purger.
 */
export async function sendFcmDataMessage(params: SendParams): Promise<SendResult> {
  const { projectId, accessToken, deviceToken, data, fetchFn = fetch } = params;
  if (!projectId) throw new Error('projectId requis');
  if (!accessToken) throw new Error('accessToken requis');
  if (!deviceToken) throw new Error('deviceToken requis');

  const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        token: deviceToken,
        data,
        android: { priority: 'high' },
      },
    }),
  });

  if (res.ok) {
    const json = (await res.json().catch(() => ({}))) as { name?: string };
    return { ok: true, status: res.status, name: json.name };
  }

  // Erreur : extraire le code FCM normalisé sans journaliser le corps complet (peut être verbeux).
  let errorCode: string | undefined;
  try {
    const json = (await res.json()) as {
      error?: { status?: string; details?: Array<{ errorCode?: string }> };
    };
    errorCode = json.error?.details?.find((d) => d.errorCode)?.errorCode ?? json.error?.status;
  } catch {
    // corps non-JSON : on garde juste le status HTTP.
  }
  return { ok: false, status: res.status, errorCode };
}
