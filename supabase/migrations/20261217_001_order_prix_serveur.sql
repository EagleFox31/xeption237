-- Commande web : le prix de chaque ligne vient du catalogue, jamais du navigateur.
-- Avant : create_order_atomic (ouverte a anon pour le checkout) enregistrait p_total et les prix recus tels quels.
-- Idempotent : CREATE OR REPLACE + REVOKE. Les droits de create_order_atomic sont inchanges.
CREATE OR REPLACE FUNCTION public._order_priced_items(p_items jsonb, p_total numeric, p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_items jsonb;
  v_subtotal numeric;
  v_missing int;
  v_credit numeric := 0;
  v_phone8 text := right(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 8);
BEGIN
  SELECT count(*) FILTER (WHERE p.id IS NULL),
         jsonb_agg(CASE WHEN p.id IS NULL THEN item ELSE item || jsonb_build_object('price', p.price) END ORDER BY ord),
         coalesce(sum(p.price * GREATEST(coalesce((item->>'quantity')::integer, 1), 1)), 0)
    INTO v_missing, v_items, v_subtotal
  FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) WITH ORDINALITY AS e(item, ord)
  LEFT JOIN public.products p ON p.id::text = NULLIF(trim(item->>'id'), '');
  IF v_items IS NULL OR v_missing > 0 THEN
    RAISE EXCEPTION 'Produit introuvable dans le panier';
  END IF;
  -- Bon de troc : crédit maximal d'un dossier validé, non utilisé, non expiré, du même téléphone.
  IF length(v_phone8) = 8 THEN
    SELECT coalesce(max(t.trade_in_value), 0) INTO v_credit
    FROM public.trade_in_requests t
    WHERE t.status = 'validated' AND t.completed_order_id IS NULL
      AND (t.voucher_expires_at IS NULL OR t.voucher_expires_at > now())
      AND right(regexp_replace(coalesce(t.customer_phone, ''), '[^0-9]', '', 'g'), 8) = v_phone8;
  END IF;
  -- shortcut: les frais de livraison ne sont pas vérifiés (plancher seulement), à durcir si la livraison devient payante partout.
  IF coalesce(p_total, 0) < GREATEST(0, v_subtotal - v_credit) THEN
    RAISE EXCEPTION 'Montant de commande invalide';
  END IF;
  RETURN v_items;
END;
$fn$;
REVOKE ALL ON FUNCTION public._order_priced_items(jsonb, numeric, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_order_atomic(p_order_id text, p_customer_name text, p_customer_email text, p_customer_phone text, p_customer_city text, p_delivery_mode text, p_payment_method text, p_total numeric, p_items jsonb, p_date text)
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

  -- 2. CREER la commande. C'est ce qui manquait : `stock_reservations.order_id`
  --    la reference, elle doit donc exister avant qu'on reserve quoi que ce soit.
  INSERT INTO orders (
    id, customer_name, customer_email, customer_phone, customer_city,
    delivery_mode, payment_method, total, items, status, date, store_id,
    payment_status
  ) VALUES (
    p_order_id, p_customer_name, p_customer_email, p_customer_phone, p_customer_city,
    p_delivery_mode, p_payment_method, p_total, p_items, 'pending', order_date, store_id,
    'pending'
  );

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
