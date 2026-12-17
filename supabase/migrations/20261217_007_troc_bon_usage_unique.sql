-- Bon de troc a usage unique sur les commandes web.
-- Avant : create_order_atomic acceptait la remise d'un bon valide mais rien ne le marquait utilise
-- (le navigateur tentait un UPDATE que RLS refuse en silence) : le meme bon servait a chaque commande.
-- Maintenant : la commande rattache elle-meme le bon (completed_order_id, credit_applied) et
-- enregistre la remise (orders.discount_amount). Le statut du dossier reste 'validated' ;
-- si la commande est annulee ou refusee, le bon est libere.
-- Idempotent : CREATE OR REPLACE + DROP TRIGGER IF EXISTS. Signature et droits de create_order_atomic inchanges.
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
  v_subtotal numeric;
  v_troc_id public.trade_in_requests.id%TYPE;
  v_credit numeric;
  v_discount numeric := 0;
  v_phone8 text := right(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), 8);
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
      AND right(regexp_replace(coalesce(t.customer_phone, ''), '[^0-9]', '', 'g'), 8) = v_phone8
    ORDER BY t.trade_in_value DESC
    LIMIT 1
    FOR UPDATE;
    IF v_troc_id IS NULL OR v_credit < v_subtotal - p_total THEN
      RETURN jsonb_build_object('success', false, 'error', 'Bon de reprise deja utilise ou insuffisant');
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

CREATE OR REPLACE FUNCTION public._order_release_troc_voucher()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  -- Seuls les bons encore 'validated' sont liberes : un dossier cloture par l'equipe ne bouge pas.
  UPDATE trade_in_requests
  SET completed_order_id = NULL, credit_applied = NULL
  WHERE completed_order_id = NEW.id AND status = 'validated';
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public._order_release_troc_voucher() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_release_troc_voucher ON public.orders;
CREATE TRIGGER trg_orders_release_troc_voucher
AFTER UPDATE OF status ON public.orders
FOR EACH ROW
WHEN (NEW.status IN ('cancelled', 'refused') AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public._order_release_troc_voucher();
