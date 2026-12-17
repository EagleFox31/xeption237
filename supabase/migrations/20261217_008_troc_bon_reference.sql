-- Le bon de troc doit etre designe par sa reference pour etre depense.
-- Avant : create_order_atomic retrouvait le bon par les 8 derniers chiffres du telephone seulement ;
-- connaitre le numero d'un client suffisait a depenser son bon (appel direct de la fonction).
-- Maintenant : parametre p_troc_ref (optionnel, NULL par defaut). Une remise n'est acceptee que si
-- la reference ET le telephone designent le meme bon libre. Une commande sans remise est inchangee.
-- Rupture assumee : un appel avec remise sans p_troc_ref est refuse (site a deployer en meme temps).
-- shortcut: la reference est 'TRC-' || epoch, devinable en theorie ; passer a un code aleatoire si des essais sont observes.
-- Idempotent : DROP IF EXISTS de l'ancienne signature + CREATE OR REPLACE + GRANT.
BEGIN;

DROP FUNCTION IF EXISTS public.create_order_atomic(text, text, text, text, text, text, text, numeric, jsonb, text);

CREATE OR REPLACE FUNCTION public.create_order_atomic(p_order_id text, p_customer_name text, p_customer_email text, p_customer_phone text, p_customer_city text, p_delivery_mode text, p_payment_method text, p_total numeric, p_items jsonb, p_date text, p_troc_ref text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  item jsonb;
  product_id text;
  qty integer;
  order_date timestamptz;
  store_id uuid;
  expires_at timestamptz;
  v_subtotal numeric;
  v_troc_id public.trade_in_requests.id%TYPE;
  v_credit numeric;
  v_discount numeric := 0;
  v_phone8 text := right(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), 8);
  v_ref text := public.normalize_voucher_lookup_ref(p_troc_ref);
BEGIN
  p_items := public._order_priced_items(p_items, p_total, p_customer_phone);
  order_date := COALESCE(p_date::timestamptz, now());
  expires_at := order_date + interval '48 hours';

  store_id := public._pick_store_for_cart(p_items, p_customer_city);
  IF store_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Stock insuffisant pour cette commande');
  END IF;

  -- 1. VALIDER le panier sans rien ecrire. Un article invalide doit faire
  --    echouer la commande avant toute trace en base.
  FOR item IN SELECT value FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    product_id := item->>'id';
    qty := GREATEST(COALESCE((item->>'quantity')::integer, 1), 1);
    IF product_id IS NULL OR qty <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Article de panier invalide');
    END IF;
  END LOOP;

  -- Bon de troc : un total sous le prix catalogue n'a pu etre accepte que grace a un bon.
  -- Il est reserve ici (verrou de ligne) puis rattache a la commande plus bas, dans la meme
  -- transaction : deux commandes ne peuvent pas consommer le meme bon.
  -- shortcut: un bon inferieur aux frais de livraison n'est pas detecte (total >= sous-total), a revoir avec le controle des frais.
  SELECT coalesce(sum((i->>'price')::numeric * GREATEST(COALESCE((i->>'quantity')::integer, 1), 1)), 0)
    INTO v_subtotal
  FROM jsonb_array_elements(p_items) i;
  IF p_total < v_subtotal THEN
    SELECT t.id, t.trade_in_value INTO v_troc_id, v_credit
    FROM trade_in_requests t
    WHERE t.status = 'validated' AND t.completed_order_id IS NULL
      AND (t.voucher_expires_at IS NULL OR t.voucher_expires_at > now())
      AND length(v_phone8) = 8
      AND v_ref <> ''
      AND v_ref IN (upper(t.id), upper(coalesce(t.voucher_reference, '')))
      AND right(regexp_replace(coalesce(t.customer_phone, ''), '[^0-9]', '', 'g'), 8) = v_phone8
    ORDER BY t.trade_in_value DESC
    LIMIT 1
    FOR UPDATE;
    IF v_troc_id IS NULL OR v_credit < v_subtotal - p_total THEN
      RETURN jsonb_build_object('success', false, 'error', 'Bon de reprise introuvable, deja utilise ou insuffisant');
    END IF;
    v_discount := LEAST(v_credit, v_subtotal);
  END IF;

  -- 2. CREER la commande. C'est ce qui manquait : `stock_reservations.order_id`
  --    la reference, elle doit donc exister avant qu'on reserve quoi que ce soit.
  INSERT INTO orders (
    id, customer_name, customer_email, customer_phone, customer_city,
    delivery_mode, payment_method, total, items, status, date, store_id,
    payment_status, discount_amount
  ) VALUES (
    p_order_id, p_customer_name, p_customer_email, p_customer_phone, p_customer_city,
    p_delivery_mode, p_payment_method, p_total, p_items, 'pending', order_date, store_id,
    'pending', v_discount
  );

  IF v_troc_id IS NOT NULL THEN
    UPDATE trade_in_requests
    SET completed_order_id = p_order_id, credit_applied = v_discount
    WHERE id = v_troc_id;
  END IF;

  -- 3. RESERVER le stock, maintenant que la commande existe.
  FOR item IN SELECT value FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    product_id := item->>'id';
    qty := GREATEST(COALESCE((item->>'quantity')::integer, 1), 1);
    PERFORM public._store_reserve_line(store_id, product_id, qty, p_order_id, expires_at);
  END LOOP;

  PERFORM public._insert_order_items(p_order_id, p_items);

  RETURN jsonb_build_object('success', true, 'store_id', store_id);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM public.release_order_stock_reservations(p_order_id);
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$
;

REVOKE ALL ON FUNCTION public.create_order_atomic(text, text, text, text, text, text, text, numeric, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(text, text, text, text, text, text, text, numeric, jsonb, text, text) TO anon, authenticated, service_role;

COMMIT;
