import { describe, it, expect } from 'vitest';
import {
  isOrderPaymentReference,
  isSubscriptionReference,
  relaySubscriptionCallback,
} from '../supabase/functions/_shared/orderPayment.ts';

// Données synthétiques uniquement.
const URL_ = 'https://payments.example.test/webhooks/campay';
const EVENT = { status: 'SUCCESSFUL', reference: 'cp-1', external_reference: 'TRGSUB-req-1' };

const fakeFetch = (status: number, calls: Array<{ url: string; init: RequestInit }> = []) =>
  (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('{}', { status });
  }) as unknown as typeof fetch;

describe('références CamPay partagées', () => {
  it('distingue abonnements et commandes', () => {
    expect(isSubscriptionReference('TRGSUB-req-1')).toBe(true);
    expect(isSubscriptionReference('ORDPAY-1')).toBe(false);
    expect(isOrderPaymentReference('TRGSUB-req-1')).toBe(false);
  });
});

describe('relaySubscriptionCallback', () => {
  it('transmet le retour avec la clé webhook', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    expect(await relaySubscriptionCallback(URL_, 'k1', EVENT, fakeFetch(200, calls))).toBe(true);
    expect(calls[0].url).toBe(URL_);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Token k1');
    expect(JSON.parse(String(calls[0].init.body))).toEqual(EVENT);
  });

  it('ne double pas le préfixe Token', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    await relaySubscriptionCallback(URL_, 'Token k1', EVENT, fakeFetch(200, calls));
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Token k1');
  });

  it('considère une référence inconnue (404) comme traitée', async () => {
    expect(await relaySubscriptionCallback(URL_, 'k1', EVENT, fakeFetch(404))).toBe(true);
  });

  it('échoue sans configuration ou sur erreur, pour que CamPay renvoie', async () => {
    expect(await relaySubscriptionCallback('', 'k1', EVENT, fakeFetch(200))).toBe(false);
    expect(await relaySubscriptionCallback(URL_, '', EVENT, fakeFetch(200))).toBe(false);
    expect(await relaySubscriptionCallback(URL_, 'k1', EVENT, fakeFetch(503))).toBe(false);
    expect(await relaySubscriptionCallback(URL_, 'k1', EVENT, fakeFetch(401))).toBe(false);
    const boom = (async () => { throw new Error('network'); }) as unknown as typeof fetch;
    expect(await relaySubscriptionCallback(URL_, 'k1', EVENT, boom)).toBe(false);
  });
});
