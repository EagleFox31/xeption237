-- marketplace_payments : plus aucun accès direct pour les visiteurs.
-- Les seuls accès légitimes passent par les fonctions create-marketplace-payment
-- et get-payment-status, qui utilisent la clé service (non soumise à ces règles).
-- Idempotent : rejouable sans effet.

DROP POLICY IF EXISTS marketplace_payments_insert_anon ON public.marketplace_payments;
DROP POLICY IF EXISTS marketplace_payments_select_anon ON public.marketplace_payments;

REVOKE ALL ON public.marketplace_payments FROM PUBLIC, anon, authenticated;

ALTER TABLE public.marketplace_payments ENABLE ROW LEVEL SECURITY;
