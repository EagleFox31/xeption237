-- unbind_staff_by_telegram détache le compte Telegram d'un membre du staff.
-- La migration 20261020_009 la réservait à service_role, mais anon et authenticated
-- avaient retrouvé le droit d'exécution : tout visiteur pouvait déconnecter un vendeur du bot.
-- Aucun appel depuis le site ; le bot passe par la clé service.
REVOKE ALL ON FUNCTION public.unbind_staff_by_telegram(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unbind_staff_by_telegram(text) TO service_role;
