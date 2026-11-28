-- Statut de liaison Telegram du membre du staff connecté (app Android staff, bandeau
-- « compte Telegram non lié »).
--
-- La liaison réelle vit dans public.telegram_staff_links (auth_user_id, revoked_at),
-- table réservée au service_role : le client ne peut pas la lire. Cette RPC ne révèle
-- que la liaison de l'appelant (auth.uid()), sans l'identifiant Telegram.
-- staff.telegram_user_id est historique (vide en prod) : il n'est pas consulté.

BEGIN;

CREATE OR REPLACE FUNCTION public.my_telegram_link_status()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.telegram_staff_links l
    WHERE l.auth_user_id = auth.uid()
      AND l.revoked_at IS NULL
  );
$$;

COMMENT ON FUNCTION public.my_telegram_link_status() IS
  'true si le compte Xeption connecté a une liaison Telegram active (telegram_staff_links). Ne renvoie que la liaison de l''appelant.';

REVOKE ALL ON FUNCTION public.my_telegram_link_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_telegram_link_status() TO authenticated;

COMMIT;
