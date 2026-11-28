-- Capture du motif d'échec CamPay sur les paiements troc (frais de service).
-- Additif, idempotent, nullable : aucune donnée existante touchée.
-- Le motif vient de la réponse CamPay (champ `reason`) lue dans get-payment-status
-- et dans le webhook payment-webhook ; purement informatif pour le staff (admin ERP).

BEGIN;

ALTER TABLE public.troc_payments
  ADD COLUMN IF NOT EXISTS failure_reason text;

COMMENT ON COLUMN public.troc_payments.failure_reason IS
  'Motif d''échec renvoyé par CamPay (champ reason) quand status = failed. Informatif, non opposable.';

COMMIT;
