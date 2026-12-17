import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const squash = (s: string) => s.replace(/\s+/g, ' ');
const fn = (sql: string) => sql.slice(sql.indexOf('FUNCTION public.create_order_atomic('), sql.indexOf('$function$\n;'));
const sql = read('supabase/migrations/20261217_008_troc_bon_reference.sql');
const fixed = squash(fn(sql));
const previous = fn(read('supabase/migrations/20261217_007_troc_bon_usage_unique.sql'));
const ARGS = 'text, text, text, text, text, text, text, numeric, jsonb, text';

describe('bon de troc : la référence est exigée pour dépenser le bon', () => {
  it('le bon doit correspondre à la référence ET au téléphone', () => {
    expect(fixed).toContain('p_date text, p_troc_ref text DEFAULT NULL)');
    expect(fixed).toContain('v_ref text := public.normalize_voucher_lookup_ref(p_troc_ref);');
    expect(fixed).toContain("AND length(v_phone8) = 8 AND v_ref <> '' AND v_ref IN (upper(t.id), upper(coalesce(t.voucher_reference, ''))) AND right(");
  });

  it('une remise sans référence est refusée avant toute création', () => {
    const refus = fixed.indexOf("'Bon de reprise introuvable, deja utilise ou insuffisant'");
    expect(refus).toBeGreaterThan(-1);
    expect(refus).toBeLessThan(fixed.indexOf('INSERT INTO orders'));
  });

  it("l'ancienne signature est retirée et les droits reposés sur la nouvelle", () => {
    const s = squash(sql);
    expect(s).toContain(`DROP FUNCTION IF EXISTS public.create_order_atomic(${ARGS});`);
    expect(s).toContain(`GRANT EXECUTE ON FUNCTION public.create_order_atomic(${ARGS}, text) TO anon, authenticated, service_role;`);
    expect(s.indexOf('BEGIN;')).toBeLessThan(s.indexOf('DROP FUNCTION'));
    expect(s.trimEnd().endsWith('COMMIT;')).toBe(true);
  });

  it('le reste de la fonction est inchangé par rapport à la 007', () => {
    const strip = (s: string) => squash(s).replace(/\s/g, '');
    const rest = strip(fn(sql));
    const changed = ['p_date text)', "'Bon de reprise deja utilise ou insuffisant'"];
    for (const line of previous.split('\n').filter((l) => l.trim() && !changed.some((c) => l.includes(c)))) {
      expect(rest, line).toContain(strip(line));
    }
  });

  it('le site envoie la référence du bon avec la commande', () => {
    expect(squash(read('hooks/useOrderProcess.ts'))).toContain('...(trocVoucher ? { p_troc_ref: trocVoucher.ref } : {})');
  });
});
