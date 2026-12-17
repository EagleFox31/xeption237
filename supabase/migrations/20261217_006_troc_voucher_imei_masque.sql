-- get_order_troc_voucher renvoyait l'IMEI complet du téléphone repris à quiconque
-- connaît un numéro de commande (fonction SECURITY DEFINER ouverte à anon).
-- Elle reste ouverte : la facture téléchargée par le client en dépend
-- (utils/invoiceGenerator.ts). Seul l'IMEI est masqué hors équipe, au même format
-- que get_imei_certificate_by_token. Le reste du corps est celui de 20260910_003.
-- get_orders_troc_vouchers délègue à cette fonction : rien à y changer.
-- Droits inchangés (CREATE OR REPLACE conserve ceux de 20260910_003).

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
  v_full_imei boolean := public.is_staff_member() OR coalesce(auth.role(), '') = 'service_role';
BEGIN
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
      'imei', CASE
                WHEN v_full_imei THEN t.imei
                WHEN length(t.imei) >= 4 THEN '••••••••••' || right(t.imei, 4)
                ELSE NULL
              END,
      'trade_in_value', coalesce(t.trade_in_value, o.discount_amount::integer)
    );
  END IF;

  RETURN NULL;
END;
$$;
