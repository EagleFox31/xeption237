import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertAbuseGuard } from '../supabase/functions/_shared/rateLimit';

const req = (ip = '203.0.113.7') =>
  new Request('https://example.test/fn', { method: 'POST', headers: { 'x-forwarded-for': `${ip}, 10.0.0.1`, 'user-agent': 'curl/8', cookie: 'secret=1' },
  });

const stubEnv = (env: Record<string, string>) =>
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key' };

describe('assertAbuseGuard', () => {
  beforeEach(() => stubEnv(ENV));
  afterEach(() => vi.unstubAllGlobals());

  it('laisse passer quand la base répond ok et envoie la première adresse', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify('ok')));
    vi.stubGlobal('fetch', fetchMock);

    expect(await assertAbuseGuard(req(), 'create-payment')).toEqual({ allowed: true });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://db.test/rest/v1/rpc/abuse_guard_check');
    expect(JSON.parse(String(init.body))).toEqual({
      p_scope: 'create-payment',
      p_identifier: '203.0.113.7',
      // Journal : ce que l'appelant montre, sans cookie ni jeton.
      p_context: { 'user-agent': 'curl/8', 'x-forwarded-for': '203.0.113.7, 10.0.0.1' },
    });
  });

  it('transmet le pays du visiteur, lu par le filtre pays de la base', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify('ok')));
    vi.stubGlobal('fetch', fetchMock);
    const r = req();
    r.headers.set('cf-ipcountry', 'CM');

    await assertAbuseGuard(r, 'lockpay_announce');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).p_context['cf-ipcountry']).toBe('CM');
  });

  it('refuse quand le seuil est dépassé', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify('limited'))));
    const r = await assertAbuseGuard(req(), 'create-payment');
    expect(r).toMatchObject({ allowed: false, reason: 'abuse_limited' });
  });

  it('refuse plus longtemps une adresse bloquée', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify('blocked'))));
    const r = await assertAbuseGuard(req(), 'create-payment');
    expect(r).toMatchObject({ allowed: false, reason: 'abuse_blocked' });
    if (!r.allowed) expect(r.retryAfterSec).toBeGreaterThan(300);
  });

  it('laisse passer si la base est en erreur ou injoignable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    expect(await assertAbuseGuard(req(), 'create-payment')).toEqual({ allowed: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('réseau'); }));
    expect(await assertAbuseGuard(req(), 'create-payment')).toEqual({ allowed: true });
  });

  it('ne contacte pas la base sans configuration', async () => {
    stubEnv({});
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await assertAbuseGuard(req(), 'create-payment')).toEqual({ allowed: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('compte sur un identifiant fourni (numéro de téléphone)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify('limited')));
    vi.stubGlobal('fetch', fetchMock);
    const r = await assertAbuseGuard(req(), 'payment-phone', 'tel:237690000000');
    expect(r).toMatchObject({ allowed: false, reason: 'abuse_limited' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ p_scope: 'payment-phone', p_identifier: 'tel:237690000000' });
  });

  it('prévient l’équipe une fois quand le blocage vient d’être posé', async () => {
    stubEnv({ ...ENV, TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '42' });
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('api.telegram.org') ? new Response('{}') : new Response(JSON.stringify('banned')));
    vi.stubGlobal('fetch', fetchMock);
    const r = await assertAbuseGuard(req(), 'create-payment');
    expect(r).toMatchObject({ allowed: false, reason: 'abuse_blocked' });
    const alert = fetchMock.mock.calls.find(([u]) => String(u).includes('api.telegram.org'));
    const body = JSON.parse(String((alert as unknown as [string, RequestInit])[1].body));
    expect(body.chat_id).toBe('42');
    expect(body.text).toContain('203.0.113.7');
  });

  it('bloque quand même si l’alerte tombe en panne, et n’alerte pas pour un blocage déjà en place', async () => {
    stubEnv({ ...ENV, TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '42' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('api.telegram.org')) throw new Error('telegram en panne');
      return new Response(JSON.stringify('banned'));
    }));
    expect(await assertAbuseGuard(req(), 'create-payment')).toMatchObject({ allowed: false, reason: 'abuse_blocked' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify('blocked')));
    vi.stubGlobal('fetch', fetchMock);
    await assertAbuseGuard(req(), 'create-payment');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
