-- Contrôle du filtre pays et du plafond global du gardien.
-- Ne laisse aucune trace : tout est annulé à la fin (ROLLBACK).
BEGIN;

INSERT INTO public.abuse_guard_policy
  (scope, window_minutes, max_hits, allowed_countries, country_exempt_identifiers, global_max_hits)
VALUES ('test-geo', 60, 100, ARRAY['CM'], ARRAY['198.51.100.9'], 3);

DO $$
DECLARE
  cm jsonb := '{"cf-ipcountry":"CM"}';
  hk jsonb := '{"cf-ipcountry":"hk"}';
BEGIN
  ASSERT public.abuse_guard_check('test-geo', '203.0.113.1', hk) = 'blocked', 'pays étranger refusé';
  ASSERT (SELECT verdict FROM public.abuse_guard_event WHERE scope = 'test-geo' AND identifier = '203.0.113.1') = 'geo',
    'raison geo au journal';
  ASSERT public.abuse_guard_check('test-geo', '198.51.100.9', hk) = 'ok', 'adresse dispensée acceptée';
  ASSERT public.abuse_guard_check('test-geo', '203.0.113.2', '{}') = 'ok', 'pays inconnu accepté';
  ASSERT public.abuse_guard_check('test-geo', '203.0.113.3', cm) = 'ok', 'Cameroun accepté';
  -- 3 appels acceptés ci-dessus : le quatrième dépasse le plafond global.
  ASSERT public.abuse_guard_check('test-geo', '203.0.113.4', cm) = 'limited', 'plafond global atteint';
  ASSERT (SELECT verdict FROM public.abuse_guard_event WHERE scope = 'test-geo' AND identifier = '203.0.113.4') = 'global',
    'raison global au journal';
  -- Une porte sans réglage pays ni plafond garde son comportement.
  ASSERT public.abuse_guard_check('orders', '203.0.113.5', hk) = 'ok', 'autres portes inchangées';
END;
$$;

ROLLBACK;
