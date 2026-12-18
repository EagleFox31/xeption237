-- Suivi de commande : essais limités, IMEI masqué, bon réservé à l'équipe.
--
-- 1. track_order acceptait un nombre illimité d'essais (référence + 8 derniers
--    chiffres du téléphone) et renvoyait l'IMEI complet du téléphone repris.
--    Les essais ratés d'un visiteur anonyme sont désormais comptés par adresse
--    (même compteur et même seuil que staff_login_hint, 20261217_004) ; au-delà
--    du seuil, tout appel est refusé jusqu'à la fenêtre suivante. Seuls les
--    échecs comptent : le rafraîchissement automatique de la page de suivi d'un
--    vrai client ne consomme rien. L'IMEI est masqué hors équipe.
-- 2. get_order_troc_voucher / get_orders_troc_vouchers donnaient le bon avec le
--    seul numéro de commande. Elles ne servent qu'à l'administration (la page de
--    suivi reçoit déjà le bon par track_order) : réservées à l'équipe et au service.
--
-- Signatures inchangées. Rejouable.

BEGIN;

CREATE OR REPLACE FUNCTION public.track_order(p_reference text, p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_tel text := right(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 8);
  o     public.orders%ROWTYPE;
  t     public.trade_in_requests%ROWTYPE;
  v_troc jsonb := NULL;
  v_full_imei boolean := public.is_staff_member() OR coalesce(auth.role(), '') = 'service_role';
  v_anon boolean := coalesce(auth.role(), 'anon') = 'anon';
  v_headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  -- shortcut: compteur partagé avec staff_login_hint (clé préfixée « suivi: »),
  -- table dédiée si les seuils doivent diverger.
  v_key text := 'suivi:' || coalesce(
    nullif(v_headers->>'cf-connecting-ip', ''),
    nullif(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), ''),
    'inconnu'
  );
BEGIN
  IF v_ref = '' OR length(v_tel) < 8 THEN
    RETURN NULL;
  END IF;

  -- Seuil et fenêtre : ceux de _staff_login_hint_allow (60 essais / 10 minutes).
  IF v_anon AND coalesce((
       SELECT a.attempts FROM public.staff_login_hint_attempts a
       WHERE a.ip = v_key
         AND a.window_start = date_bin(interval '10 minutes', now(), timestamptz '2000-01-01')
     ), 0) >= 60 THEN
    RAISE EXCEPTION 'Trop d''essais, réessayez dans quelques minutes.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO o
  FROM public.orders
  WHERE upper(id) = v_ref
    AND right(regexp_replace(coalesce(customer_phone, ''), '[^0-9]', '', 'g'), 8) = v_tel
  LIMIT 1;

  IF NOT FOUND THEN
    IF v_anon THEN
      PERFORM public._staff_login_hint_allow(v_key);
    END IF;
    RETURN NULL;
  END IF;

  -- 1. Recherche par completed_order_id
  SELECT * INTO t
  FROM public.trade_in_requests
  WHERE completed_order_id = o.id
  ORDER BY created_at DESC
  LIMIT 1;

  -- 2. Fallback pour commandes historiques avec remise et même téléphone
  IF t.id IS NULL AND (coalesce(o.discount_amount, 0) > 0 OR (SELECT coalesce(SUM((item->>'price')::numeric * (item->>'quantity')::numeric), 0) FROM jsonb_array_elements(o.items) item) > o.total) THEN
    SELECT * INTO t
    FROM public.trade_in_requests
    WHERE right(regexp_replace(coalesce(customer_phone, ''), '[^0-9]', '', 'g'), 8) = v_tel
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  IF t.id IS NOT NULL THEN
    v_troc := jsonb_build_object(
      'ref', coalesce(t.voucher_reference, t.id),
      'device_brand', t.device_brand,
      'device_model', t.device_model,
      'device_storage', t.device_storage,
      'imei', CASE
                WHEN v_full_imei THEN t.imei
                WHEN length(t.imei) >= 4 THEN '••••••••••' || right(t.imei, 4)
                ELSE NULL
              END,
      'trade_in_value', coalesce(t.trade_in_value, o.discount_amount::integer)
    );
  END IF;

  RETURN jsonb_build_object(
    'id', o.id,
    'items', o.items,
    'total', o.total,
    'discount_amount', coalesce(o.discount_amount, 0),
    'status', o.status,
    'payment_status', o.payment_status,
    'payment_method', o.payment_method,
    'customer_name', o.customer_name,
    'customer_city', o.customer_city,
    'delivery_mode', o.delivery_mode,
    'date', o.date,
    'troc_voucher', v_troc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.track_order(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.track_order(text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_order_troc_voucher(p_order_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id text := upper(trim(coalesce(p_order_id, '')));
  o    public.orders%ROWTYPE;
  t    public.trade_in_requests%ROWTYPE;
BEGIN
  -- Un compte client connecté n'est pas l'équipe : contrôle dans le corps aussi.
  IF NOT (public.is_staff_member() OR coalesce(auth.role(), '') = 'service_role') THEN
    RETURN NULL;
  END IF;

  IF v_id = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO o FROM public.orders WHERE upper(id) = v_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- 1. Par completed_order_id
  SELECT * INTO t
  FROM public.trade_in_requests
  WHERE completed_order_id = o.id
  ORDER BY created_at DESC
  LIMIT 1;

  -- 2. Fallback par téléphone si remise
  IF t.id IS NULL AND (coalesce(o.discount_amount, 0) > 0 OR (SELECT coalesce(SUM((item->>'price')::numeric * (item->>'quantity')::numeric), 0) FROM jsonb_array_elements(o.items) item) > o.total) THEN
    SELECT * INTO t
    FROM public.trade_in_requests
    WHERE right(regexp_replace(coalesce(customer_phone, ''), '[^0-9]', '', 'g'), 8) = right(regexp_replace(coalesce(o.customer_phone, ''), '[^0-9]', '', 'g'), 8)
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  IF t.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ref', coalesce(t.voucher_reference, t.id),
      'device_brand', t.device_brand,
      'device_model', t.device_model,
      'device_storage', t.device_storage,
      'imei', t.imei,
      'trade_in_value', coalesce(t.trade_in_value, o.discount_amount::integer)
    );
  END IF;

  RETURN NULL;
END;
$$;

-- get_orders_troc_vouchers délègue à get_order_troc_voucher : corps inchangé.
REVOKE ALL ON FUNCTION public.get_order_troc_voucher(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_order_troc_voucher(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_orders_troc_vouchers(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_orders_troc_vouchers(text[]) TO authenticated, service_role;

-- Auto-contrôle (session de migration = ni équipe ni service, donc « anonyme »).
DO $test$
DECLARE
  v_refused boolean := false;
BEGIN
  PERFORM set_config('request.headers', '{"cf-connecting-ip":"test-suivi"}', true);
  FOR i IN 1..60 LOOP
    ASSERT public.track_order('ORD-TEST-INEXISTANTE', '00000000') IS NULL, 'essai raté : NULL attendu';
  END LOOP;
  BEGIN
    PERFORM public.track_order('ORD-TEST-INEXISTANTE', '00000000');
  EXCEPTION WHEN sqlstate 'P0001' THEN
    v_refused := true;
  END;
  ASSERT v_refused, '61e essai : refus attendu';

  PERFORM set_config('request.headers', '{"cf-connecting-ip":"test-suivi-autre"}', true);
  ASSERT public.track_order('ORD-TEST-INEXISTANTE', '00000000') IS NULL, 'autre adresse : non bloquée';

  ASSERT (SELECT bool_and(public.get_order_troc_voucher(id) IS NULL) FROM public.orders) IS NOT FALSE,
    'bon : rien hors équipe';

  DELETE FROM public.staff_login_hint_attempts WHERE ip LIKE 'suivi:test-%';
  PERFORM set_config('request.headers', '', true);
END;
$test$;

COMMIT;
