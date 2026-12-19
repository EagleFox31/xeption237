import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { patchOrderPaymentPaid } from '../supabase/functions/_shared/orderPayment';

// La table order_payments range la référence du prestataire dans `provider_reference`.
// L'ancien nom `campay_reference` n'existe pas en base : PostgREST répond 400 et le paiement n'est pas enregistré.
describe('order_payments : colonne de la référence prestataire', () => {
  it('le passage à payé écrit provider_reference', async () => {
    let patchBody: Record<string, unknown> | undefined;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/rest/v1/order_payments') && method === 'GET') {
        return new Response(JSON.stringify([{ order_id: 'CMD-1', status: 'pending', amount: 1000, channel: 'om' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_payments') && method === 'PATCH') {
        patchBody = JSON.parse(String(init?.body));
        return new Response(null, { status: 204 });
      }
      if (url.includes('/rest/v1/rpc/')) {
        return new Response(JSON.stringify({ success: true, order_id: 'CMD-1', consumed: true }), { status: 200 });
      }
      return new Response(null, { status: 201 });
    });

    await patchOrderPaymentPaid('https://x.supabase.co', 'k', 'ORDPAY-CMD-1-1', 'ref-campay', mockFetch as unknown as typeof fetch);

    expect(patchBody?.provider_reference).toBe('ref-campay');
    expect(patchBody).not.toHaveProperty('campay_reference');
  });

  it.each([
    'supabase/functions/_shared/orderPayment.ts',
    'supabase/functions/create-order-payment/index.ts',
    'supabase/functions/get-payment-status/index.ts',
    'supabase/functions/payment-webhook/index.ts',
    'constants/dbSchema.ts',
  ])('%s ne cite plus campay_reference', (file) => {
    expect(readFileSync(resolve(__dirname, '..', file), 'utf8')).not.toContain('campay_reference');
  });
});
