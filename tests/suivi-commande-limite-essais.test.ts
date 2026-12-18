import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/20261218_001_suivi_commande_limite_essais.sql', 'utf8').replace(/\r\n/g, '\n');
const body = (fn: string) => {
  const start = sql.indexOf(`FUNCTION public.${fn}(`);
  return sql.slice(start, sql.indexOf('$$;', start));
};
const track = body('track_order');
const voucher = body('get_order_troc_voucher');

describe('track_order : essais limités et IMEI masqué', () => {
  it('refuse un visiteur anonyme au-delà du seuil, avant toute recherche', () => {
    const guard = track.indexOf("RAISE EXCEPTION 'Trop d''essais");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(track.indexOf('SELECT * INTO o'));
    expect(track).toContain('>= 60 THEN');
  });

  it('compte chaque essai raté, par adresse', () => {
    expect(track).toMatch(/IF NOT FOUND THEN\s+IF v_anon THEN\s+PERFORM public\._staff_login_hint_allow\(v_key\);/);
    expect(track).toContain("v_key text := 'suivi:' ||");
    expect(track).toContain('VOLATILE');
  });

  it("ne donne l'IMEI complet qu'à l'équipe et au service", () => {
    expect(track).toContain('WHEN v_full_imei THEN t.imei');
    expect(track).not.toMatch(/'imei',\s*t\.imei/);
  });

  it('exige toujours la référence ET le téléphone', () => {
    expect(track).toContain("IF v_ref = '' OR length(v_tel) < 8 THEN");
    expect(track).toMatch(/WHERE upper\(id\) = v_ref\s+AND right\(/);
  });
});

describe("bon de reprise : réservé à l'équipe", () => {
  it('le corps refuse tout appelant hors équipe et service, en premier', () => {
    const guard = voucher.indexOf("IF NOT (public.is_staff_member() OR coalesce(auth.role(), '') = 'service_role') THEN");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(voucher.indexOf('SELECT * INTO o'));
  });

  it('les deux fonctions sont retirées aux visiteurs', () => {
    for (const sig of ['get_order_troc_voucher(text)', 'get_orders_troc_vouchers(text[])']) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO authenticated, service_role;`);
    }
  });
});
