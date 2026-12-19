import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/\r\n/g, '\n');
const body = (sql: string) => {
  const start = sql.indexOf('FUNCTION public.get_order_troc_voucher(');
  return sql.slice(start, sql.indexOf('$$;', start));
};
const fixed = body(read('20261217_006_troc_voucher_imei_masque.sql'));
const original = body(read('20260910_003_get_order_troc_voucher.sql'));
const squash = (s: string) => s.replace(/\s+/g, ' ');

describe('get_order_troc_voucher : IMEI masqué hors équipe', () => {
  it("l'IMEI complet est réservé à l'équipe et au service", () => {
    expect(fixed).toContain("v_full_imei boolean := public.is_staff_member() OR coalesce(auth.role(), '') = 'service_role';");
    expect(fixed).toContain('WHEN v_full_imei THEN t.imei');
    expect(fixed).not.toMatch(/'imei',\s*t\.imei/);
  });

  it('les autres ne reçoivent que les 4 derniers chiffres', () => {
    expect(fixed).toContain("WHEN length(t.imei) >= 4 THEN '••••••••••' || right(t.imei, 4)");
    expect(fixed).toContain('ELSE NULL');
  });

  it('le reste du contrat est inchangé', () => {
    for (const key of ['ref', 'device_brand', 'device_model', 'device_storage', 'trade_in_value']) {
      expect(fixed).toContain(`'${key}',`);
    }
    // Même recherche du bon qu'à l'origine (par commande, puis par téléphone).
    const lookup = (s: string) => squash(s).match(/SELECT \* INTO o[\s\S]*?IF t\.id IS NOT NULL THEN/)?.[0];
    expect(lookup(fixed)).toBeTruthy();
    expect(lookup(fixed)).toBe(lookup(original));
  });
});
