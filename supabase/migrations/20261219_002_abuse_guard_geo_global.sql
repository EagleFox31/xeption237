-- Gardien anti-abus : filtre par pays et plafond global, réglables par porte.
-- Tout est optionnel (NULL = inactif) : les autres portes ne changent pas.

ALTER TABLE public.abuse_guard_policy
  -- Codes pays ISO en majuscules. NULL = tous les pays acceptés.
  ADD COLUMN IF NOT EXISTS allowed_countries text[],
  -- Adresses dispensées du filtre pays (ex. un membre de l'équipe en voyage).
  ADD COLUMN IF NOT EXISTS country_exempt_identifiers text[] NOT NULL DEFAULT '{}',
  -- Plafond d'appels acceptés par fenêtre, toutes adresses confondues.
  ADD COLUMN IF NOT EXISTS global_max_hits integer CHECK (global_max_hits IS NULL OR global_max_hits > 0);

-- Lock-Pay ne sert qu'au Cameroun. Un réglage déjà posé n'est pas écrasé.
UPDATE public.abuse_guard_policy
SET allowed_countries = ARRAY['CM'], global_max_hits = 20
WHERE scope = 'lockpay_announce' AND allowed_countries IS NULL AND global_max_hits IS NULL;

-- Verdicts inchangés pour l'appelant : un pays refusé répond 'blocked', le
-- plafond global répond 'limited'. Le journal garde la vraie raison
-- ('geo', 'global').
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
  v_window_start timestamptz;
  v_count integer;
  -- Posé par le réseau devant Supabase, pas par le visiteur.
  v_country text := upper(btrim(coalesce(p_context->>'cf-ipcountry', '')));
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

  -- shortcut: un pays inconnu passe (échec ouvert, le plafond global reste
  -- le filet) ; à durcir si le journal montre des appels sans pays.
  IF v_policy.allowed_countries IS NOT NULL
     AND v_country <> ''
     AND NOT (v_country = ANY (v_policy.allowed_countries))
     AND NOT (v_id = ANY (v_policy.country_exempt_identifiers)) THEN
    PERFORM public.abuse_guard_log(v_id, p_scope, 'geo', p_context);
    RETURN 'blocked';
  END IF;

  v_window_sec := v_policy.window_minutes * 60;
  v_window_start := to_timestamp(floor(extract(epoch FROM now()) / v_window_sec) * v_window_sec);
  v_count := public.ai_usage_quota_consume('guard:' || p_scope, 'ip', v_id, v_window_start);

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

  -- Compté après les refus par adresse : un attaquant déjà refusé ne
  -- consomme pas le budget commun. Compteur partagé rangé sous l'adresse '*'.
  IF v_policy.global_max_hits IS NOT NULL
     AND public.ai_usage_quota_consume('guard:' || p_scope, 'ip', '*', v_window_start) > v_policy.global_max_hits THEN
    PERFORM public.abuse_guard_log(v_id, p_scope, 'global', p_context);
    RETURN 'limited';
  END IF;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.abuse_guard_check(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.abuse_guard_check(text, text, jsonb) TO service_role;
