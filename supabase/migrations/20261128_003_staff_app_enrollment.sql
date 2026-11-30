-- Enrôlement OTP de l'app Android staff (plan validé le 2026-11-28).
--
-- Un vendeur qui ne s'est jamais connecté au site ne connaît pas ses identifiants.
-- Il s'enrôle avec nom + numéro, puis un code à 6 chiffres reçu sur WhatsApp prouve
-- qu'il possède la ligne. Les Edge Functions staff-enroll-* (service_role) écrivent
-- ici ; aucun client n'accède aux codes.
--
-- staff_enrollment_otps : codes hashés (HMAC côté fonction), TTL court, essais bornés.
-- staff_app_devices     : qui a installé et enrôlé l'app, et quand il l'a utilisée.
-- my_app_heartbeat()    : l'app signale son activité (dernière utilisation).
--
-- Additive et rejouable. staff.id et stores.id sont uuid (introspection du 2026-11-28).

BEGIN;

CREATE TABLE IF NOT EXISTS public.staff_enrollment_otps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id        uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  code_hash       text NOT NULL,
  expires_at      timestamptz NOT NULL,
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at     timestamptz,
  request_ip_hash text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_enrollment_otps_staff_created_idx
  ON public.staff_enrollment_otps (staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS staff_enrollment_otps_expires_idx
  ON public.staff_enrollment_otps (expires_at);

COMMENT ON TABLE public.staff_enrollment_otps IS
  'Codes OTP d''enrôlement de l''app staff. Hash HMAC uniquement, jamais le code. Accès service_role seul.';

-- Aucune policy : RLS activée sans policy = aucun accès hors service_role.
ALTER TABLE public.staff_enrollment_otps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_enrollment_otps FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.staff_enrollment_otps TO service_role;

CREATE TABLE IF NOT EXISTS public.staff_app_devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id           uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  device_id          text NOT NULL CHECK (char_length(device_id) BETWEEN 8 AND 64),
  platform           text,
  app_version        text,
  store_id_confirmed uuid REFERENCES public.stores(id) ON DELETE SET NULL,
  enrolled_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  CONSTRAINT staff_app_devices_staff_device_key UNIQUE (staff_id, device_id)
);

CREATE INDEX IF NOT EXISTS staff_app_devices_last_seen_idx
  ON public.staff_app_devices (last_seen_at DESC);

COMMENT ON TABLE public.staff_app_devices IS
  'Appareils enrôlés dans l''app staff (installation + dernière activité). Écriture par Edge Function ; lecture : soi-même ou direction.';
COMMENT ON COLUMN public.staff_app_devices.store_id_confirmed IS
  'Boutique confirmée à l''enrôlement. Ne modifie pas staff.store_id : un écart est signalé à la direction.';

ALTER TABLE public.staff_app_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_app_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.staff_app_devices TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.staff_app_devices TO service_role;

DROP POLICY IF EXISTS staff_app_devices_select_own_or_direction ON public.staff_app_devices;
CREATE POLICY staff_app_devices_select_own_or_direction
  ON public.staff_app_devices
  FOR SELECT
  TO authenticated
  USING (
    public.is_direction_staff()
    OR staff_id IN (
      SELECT s.id FROM public.staff s
      WHERE lower(s.email) = lower(auth.jwt() ->> 'email')
    )
  );

-- Dernière activité de l'appareil de l'appelant. Ne touche que ses propres lignes
-- (staff résolu depuis l'email du JWT, comme is_staff_member()).
CREATE OR REPLACE FUNCTION public.my_app_heartbeat(p_device_id text, p_app_version text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $fn$
  WITH updated AS (
    UPDATE public.staff_app_devices d
       SET last_seen_at = now(),
           app_version  = COALESCE(left(p_app_version, 32), d.app_version)
     WHERE d.device_id = p_device_id
       AND d.revoked_at IS NULL
       AND d.staff_id IN (
         SELECT s.id FROM public.staff s
         WHERE lower(s.email) = lower(auth.jwt() ->> 'email')
       )
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM updated);
$fn$;

COMMENT ON FUNCTION public.my_app_heartbeat(text, text) IS
  'Met à jour last_seen_at de l''appareil enrôlé de l''appelant. false si appareil inconnu ou révoqué (l''app relance l''enrôlement).';

REVOKE ALL ON FUNCTION public.my_app_heartbeat(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_app_heartbeat(text, text) TO authenticated;

COMMIT;
