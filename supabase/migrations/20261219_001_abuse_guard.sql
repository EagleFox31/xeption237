-- Gardien anti-abus commun aux portes publiques : limite par adresse et
-- blocage automatique temporaire. Les compteurs réutilisent ai_usage_quota.
-- Les seuils vivent dans abuse_guard_policy (modifiables sans redéploiement).

CREATE TABLE IF NOT EXISTS public.abuse_guard_policy (
  scope text PRIMARY KEY,
  window_minutes integer NOT NULL CHECK (window_minutes > 0),
  max_hits integer NOT NULL CHECK (max_hits > 0),
  -- NULL = jamais de blocage automatique pour cette porte.
  ban_hits integer CHECK (ban_hits IS NULL OR ban_hits > max_hits),
  ban_minutes integer NOT NULL DEFAULT 60 CHECK (ban_minutes > 0),
  -- Plafond de la durée doublée à chaque récidive (7 jours par défaut).
  ban_max_minutes integer NOT NULL DEFAULT 10080 CHECK (ban_max_minutes > 0)
);

CREATE TABLE IF NOT EXISTS public.abuse_guard_block (
  identifier text PRIMARY KEY,
  scope text NOT NULL,
  blocked_until timestamptz NOT NULL,
  -- Nombre de blocages déjà subis : chaque récidive double la durée.
  strikes integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.abuse_guard_event (
  identifier text NOT NULL,
  scope text NOT NULL,
  window_start timestamptz NOT NULL,
  verdict text NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  -- Ce que l'appelant a montré : navigateur, chaîne d'adresses, pays, site d'origine.
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (identifier, scope, window_start)
);

ALTER TABLE public.abuse_guard_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.abuse_guard_block ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.abuse_guard_event ENABLE ROW LEVEL SECURITY;

-- Seuils larges : plusieurs clients partagent souvent une même adresse
-- (réseaux mobiles). Une ligne déjà présente n'est jamais écrasée.
INSERT INTO public.abuse_guard_policy (scope, window_minutes, max_hits, ban_hits, ban_minutes) VALUES
  ('create-order-payment', 10, 30, 120, 60),
  ('create-payment', 10, 30, 120, 60),
  ('create-marketplace-payment', 10, 30, 120, 60),
  ('lockpay_announce', 60, 60, 300, 360),
  ('orders', 60, 20, NULL, 60),
  -- Par numéro de téléphone, toutes portes de paiement confondues. Jamais de
  -- blocage : sinon un attaquant ferait bloquer le numéro d'un vrai client.
  ('payment-phone', 60, 10, NULL, 60)
ON CONFLICT (scope) DO NOTHING;

-- Journal des essais refusés : une ligne par adresse, porte et heure, avec
-- un compteur. Borné : un flot d'appels ne crée pas un flot de lignes.
CREATE OR REPLACE FUNCTION public.abuse_guard_log(
  p_identifier text, p_scope text, p_verdict text, p_context jsonb
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.abuse_guard_event (identifier, scope, window_start, verdict, context)
  VALUES (p_identifier, p_scope, date_trunc('hour', now()), p_verdict, coalesce(p_context, '{}'::jsonb))
  ON CONFLICT (identifier, scope, window_start) DO UPDATE
    SET attempts = public.abuse_guard_event.attempts + 1,
        last_seen = now(),
        verdict = EXCLUDED.verdict,
        context = EXCLUDED.context;
$$;

REVOKE ALL ON FUNCTION public.abuse_guard_log(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- Renvoie 'ok', 'limited' (seuil dépassé), 'blocked' (adresse bloquée,
-- valable pour toutes les portes) ou 'banned' (blocage posé à l'instant :
-- l'appelant prévient l'équipe une seule fois).
CREATE OR REPLACE FUNCTION public.abuse_guard_check(p_scope text, p_identifier text, p_context jsonb DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id text := lower(btrim(coalesce(p_identifier, '')));
  v_policy public.abuse_guard_policy%ROWTYPE;
  v_window_sec integer;
  v_count integer;
BEGIN
  IF v_id = '' OR v_id = 'unknown' THEN
    RETURN 'ok';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.abuse_guard_block
    WHERE identifier = v_id AND blocked_until > now()
  ) THEN
    PERFORM public.abuse_guard_log(v_id, p_scope, 'blocked', p_context);
    RETURN 'blocked';
  END IF;

  SELECT * INTO v_policy FROM public.abuse_guard_policy WHERE scope = p_scope;
  IF NOT FOUND THEN
    RETURN 'ok';
  END IF;

  v_window_sec := v_policy.window_minutes * 60;
  v_count := public.ai_usage_quota_consume(
    'guard:' || p_scope,
    'ip',
    v_id,
    to_timestamp(floor(extract(epoch FROM now()) / v_window_sec) * v_window_sec)
  );

  IF v_policy.ban_hits IS NOT NULL AND v_count >= v_policy.ban_hits THEN
    INSERT INTO public.abuse_guard_block (identifier, scope, blocked_until)
    VALUES (v_id, p_scope, now() + make_interval(mins => v_policy.ban_minutes))
    ON CONFLICT (identifier) DO UPDATE
      SET scope = EXCLUDED.scope,
          strikes = public.abuse_guard_block.strikes + 1,
          blocked_until = now() + make_interval(mins => LEAST(
            v_policy.ban_minutes * (2 ^ LEAST(public.abuse_guard_block.strikes, 16))::integer,
            v_policy.ban_max_minutes));
    PERFORM public.abuse_guard_log(v_id, p_scope, 'banned', p_context);
    RETURN 'banned';
  END IF;

  IF v_count > v_policy.max_hits THEN
    PERFORM public.abuse_guard_log(v_id, p_scope, 'limited', p_context);
    RETURN 'limited';
  END IF;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.abuse_guard_check(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.abuse_guard_check(text, text, jsonb) TO service_role;

-- Commandes du site : elles passent par un appel direct à la base, sans
-- fonction edge. Le déclencheur ne contrôle que les visiteurs (session
-- anonyme) ; le personnel et les appels serveur ne sont pas limités.
CREATE OR REPLACE FUNCTION public.orders_abuse_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  v_headers jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_ip text;
BEGIN
  IF (
    v_claims->>'role' = 'anon'
    OR (v_claims->>'role' = 'authenticated' AND coalesce((v_claims->>'is_anonymous')::boolean, false))
  ) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  v_ip := btrim(split_part(coalesce(v_headers->>'x-forwarded-for', ''), ',', 1));

  -- shortcut: l'exception annule l'incrément du compteur et la ligne de
  -- journal, donc ce chemin limite mais ne bloque ni ne journalise jamais ; passer par une fonction
  -- edge si un blocage automatique des commandes devient nécessaire.
  IF public.abuse_guard_check('orders', v_ip) <> 'ok' THEN
    RAISE EXCEPTION 'Trop de commandes depuis cette connexion. Réessaie dans quelques minutes.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.orders_abuse_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS orders_abuse_guard ON public.orders;
CREATE TRIGGER orders_abuse_guard
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_abuse_guard();
