import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const squash = (s: string) => s.replace(/\s+/g, ' ');
const fn = (sql: string) => sql.slice(sql.indexOf('FUNCTION public.create_order_atomic('), sql.indexOf('$function$\n;'));
const fixedSql = read('supabase/migrations/20261217_007_troc_bon_usage_unique.sql');
const fixed = squash(fn(fixedSql));
const original = fn(read('supabase/migrations/20261217_001_order_prix_serveur.sql'));

describe('bon de troc à usage unique sur commande web', () => {
  it('le bon est verrouillé puis rattaché à la commande dans la même fonction', () => {
    expect(fixed).toContain("t.status = 'validated' AND t.completed_order_id IS NULL");
    expect(fixed).toContain('ORDER BY t.trade_in_value DESC LIMIT 1 FOR UPDATE;');
    expect(fixed).toContain('SET completed_order_id = p_order_id, credit_applied = v_discount WHERE id = v_troc_id;');
    // le rattachement vient après la création de la commande
    expect(fixed.indexOf('SET completed_order_id = p_order_id')).toBeGreaterThan(fixed.indexOf('INSERT INTO orders'));
  });

  it('une remise sans bon libre est refusée avant toute création', () => {
    const refus = fixed.indexOf("'Bon de reprise deja utilise ou insuffisant'");
    expect(refus).toBeGreaterThan(-1);
    expect(refus).toBeLessThan(fixed.indexOf('INSERT INTO orders'));
    expect(fixed).toContain('IF v_troc_id IS NULL OR v_credit < v_subtotal - p_total THEN');
  });

  it('la remise est enregistrée sur la commande', () => {
    expect(fixed).toContain('payment_status, discount_amount ) VALUES (');
    expect(fixed).toContain("'pending', v_discount );");
  });

  it('le reste de la fonction est inchangé (signature, prix serveur, stock, erreurs)', () => {
    const strip = (s: string) => squash(s).replace(/\s/g, '');
    let rest = strip(fn(fixedSql));
    for (const line of original.split('\n').map((l) => strip(l)).filter(Boolean)) {
      expect(rest, line).toContain(line);
    }
  });

  it("le bon est libéré si la commande est annulée ou refusée, sans toucher aux dossiers clôturés", () => {
    const sql = squash(fixedSql);
    expect(sql).toContain("WHEN (NEW.status IN ('cancelled', 'refused') AND OLD.status IS DISTINCT FROM NEW.status)");
    expect(sql).toContain("SET completed_order_id = NULL, credit_applied = NULL WHERE completed_order_id = NEW.id AND status = 'validated';");
    expect(sql).toContain('REVOKE ALL ON FUNCTION public._order_release_troc_voucher() FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('DROP TRIGGER IF EXISTS trg_orders_release_troc_voucher ON public.orders;');
  });

  it("le site n'écrit plus lui-même le bon ni la remise", () => {
    const hook = read('hooks/useOrderProcess.ts');
    expect(hook).not.toContain('completed_order_id');
    expect(hook).not.toMatch(/from\('(orders|trade_in_requests)'\)\.update/);
  });
});
