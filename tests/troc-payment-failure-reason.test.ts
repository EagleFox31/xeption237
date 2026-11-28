import { describe, it, expect, vi } from 'vitest';
import {
  normalizeFailureReason,
  patchTrocPayment,
} from '../supabase/functions/_shared/orderPayment';

describe('Troc — capture du motif d\'échec CamPay', () => {
  const supabaseUrl = 'https://example.supabase.co';
  const serviceKey = 'srv-key-test';
  const reference = 'TROC-ABCD1234-1730000000000';
  const campayRef = 'CPY-REF-112233';

  describe('normalizeFailureReason', () => {
    it('trim un motif non vide', () => {
      expect(normalizeFailureReason('  Insufficient funds  ')).toBe('Insufficient funds');
    });

    it('renvoie null pour vide, espaces ou non-string', () => {
      expect(normalizeFailureReason('')).toBeNull();
      expect(normalizeFailureReason('   ')).toBeNull();
      expect(normalizeFailureReason(null)).toBeNull();
      expect(normalizeFailureReason(undefined)).toBeNull();
      expect(normalizeFailureReason(42)).toBeNull();
    });

    it('plafonne à 300 caractères', () => {
      const long = 'x'.repeat(500);
      expect(normalizeFailureReason(long)).toHaveLength(300);
    });
  });

  describe('patchTrocPayment', () => {
    const makeFetch = (calls: Array<{ url: string; body: Record<string, unknown> }>) =>
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ url, body });
        return new Response(null, { status: 204 });
      });

    it('écrit failure_reason normalisé quand status = failed', async () => {
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const ok = await patchTrocPayment(
        supabaseUrl,
        serviceKey,
        reference,
        campayRef,
        'failed',
        makeFetch(calls) as unknown as typeof fetch,
        '  Transaction has been cancelled  ',
      );
      expect(ok).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain('/rest/v1/troc_payments');
      expect(calls[0].body.status).toBe('failed');
      expect(calls[0].body.failure_reason).toBe('Transaction has been cancelled');
      expect(calls[0].body.paid_at).toBeUndefined();
    });

    it('met failure_reason à null quand échec sans motif', async () => {
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      await patchTrocPayment(supabaseUrl, serviceKey, reference, campayRef, 'failed', makeFetch(calls) as unknown as typeof fetch, null);
      expect(calls[0].body.failure_reason).toBeNull();
    });

    it('n\'ajoute pas failure_reason quand status = paid, et pose paid_at', async () => {
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      await patchTrocPayment(supabaseUrl, serviceKey, reference, campayRef, 'paid', makeFetch(calls) as unknown as typeof fetch, 'ignored');
      expect('failure_reason' in calls[0].body).toBe(false);
      expect(typeof calls[0].body.paid_at).toBe('string');
    });
  });
});
