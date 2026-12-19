-- Limite d'essais sur `staff_login_hint` pour les visiteurs non connectés.
--
-- La fonction confirme qu'un nom, un email ou un numéro appartient au staff et
-- renvoie nom / email / rôle. Sans limite, un visiteur peut tester des noms ou
-- des numéros à la chaîne. Le contrat (signature, colonnes renvoyées) ne change
-- pas : l'écran de connexion fonctionne à l'identique.
--
-- Au-delà de la limite, la fonction lève une erreur ; l'écran affiche alors son
-- message habituel « Impossible de vérifier l'identifiant pour le moment ».
-- La connexion par email + mot de passe ne passe pas par cette fonction et
-- reste possible.
--
-- Rejouable : table créée si absente, fonctions remplacées.

BEGIN;

CREATE TABLE IF NOT EXISTS public.staff_login_hint_attempts (
  ip text NOT NULL,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  PRIMARY KEY (ip, window_start)
);

COMMENT ON TABLE public.staff_login_hint_attempts IS
  'Compteur d''essais de staff_login_hint par adresse et par fenêtre. Écrit uniquement par la fonction.';

-- Aucune policy : seule la fonction SECURITY DEFINER y accède.
ALTER TABLE public.staff_login_hint_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_login_hint_attempts FROM PUBLIC, anon, authenticated;

-- Compte l'essai courant et dit s'il reste sous la limite.
-- Séparée de la fonction publique pour pouvoir être testée seule.
CREATE OR REPLACE FUNCTION public._staff_login_hint_allow(p_ip text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  -- Une connexion normale fait 5 à 10 appels (saisie, vérifications) et une
  -- boutique partage souvent une seule adresse : 60 laisse de la marge.
  c_max_attempts constant integer := 60;
  c_window constant interval := interval '10 minutes';
  c_retention constant interval := interval '1 day';
  v_window_start timestamptz := date_bin(c_window, now(), timestamptz '2000-01-01');
  v_attempts integer;
BEGIN
  DELETE FROM public.staff_login_hint_attempts
  WHERE window_start < now() - c_retention;

  INSERT INTO public.staff_login_hint_attempts AS a (ip, window_start)
  VALUES (p_ip, v_window_start)
  ON CONFLICT (ip, window_start) DO UPDATE SET attempts = a.attempts + 1
  RETURNING a.attempts INTO v_attempts;

  RETURN v_attempts <= c_max_attempts;
END;
$fn$;

REVOKE ALL ON FUNCTION public._staff_login_hint_allow(text) FROM PUBLIC, anon, authenticated;

-- Même requête qu'en 20261020_008, précédée du contrôle d'essais.
-- VOLATILE (et non plus STABLE) car elle écrit le compteur.
CREATE OR REPLACE FUNCTION public.staff_login_hint(p_identifier text)
RETURNS TABLE (name text, email text, role text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  -- cf-connecting-ip est posé par la passerelle ; x-forwarded-for peut être
  -- préfixé par le client, il ne sert que de repli.
  v_ip text := coalesce(
    nullif(v_headers->>'cf-connecting-ip', ''),
    nullif(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), ''),
    'inconnu'
  );
BEGIN
  -- Un membre connecté ou un service n'est pas limité : seul l'anonyme l'est.
  IF coalesce(auth.role(), 'anon') = 'anon'
     AND NOT public._staff_login_hint_allow(v_ip) THEN
    RAISE EXCEPTION 'Trop d''essais, réessayez dans quelques minutes.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN QUERY
  SELECT s.name, s.email, s.role
  FROM public.staff s
  WHERE lower(trim(p_identifier)) <> ''
    AND (
      -- Correspondance EXACTE, jamais un motif (voir 20260907_001).
      lower(s.email) = lower(trim(p_identifier))
      OR lower(s.name) = lower(trim(p_identifier))
      -- Numéro complet uniquement (9 chiffres) : pas de recherche par fragment.
      OR (
        public._staff_phone_digits(p_identifier) ~ '^[0-9]{9}$'
        AND public._staff_phone_digits(s.phone) = public._staff_phone_digits(p_identifier)
      )
    )
  ORDER BY s.email
  LIMIT 1;
END;
$fn$;

COMMENT ON FUNCTION public.staff_login_hint(text) IS
  'Ecran de connexion, avant mot de passe : resout un identifiant (email, nom exact ou numero complet) en nom/email/role. Une ligne au plus, jamais de liste. Limite d''essais par adresse pour les anonymes.';

REVOKE ALL ON FUNCTION public.staff_login_hint(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_login_hint(text) TO anon, authenticated, service_role;

-- Auto-contrôle (fait échouer la migration s'il est faux, ses lignes sont
-- retirées à la fin) : la limite se déclenche au 61e essai et une adresse n'en
-- bloque pas une autre.
DO $test$
DECLARE
  i integer;
BEGIN
  FOR i IN 1..60 LOOP
    ASSERT public._staff_login_hint_allow('test-auto-controle'), 'essai ' || i || ' refusé à tort';
  END LOOP;
  ASSERT NOT public._staff_login_hint_allow('test-auto-controle'), '61e essai accepté à tort';
  ASSERT public._staff_login_hint_allow('test-autre-adresse'), 'une autre adresse est bloquée à tort';
  DELETE FROM public.staff_login_hint_attempts WHERE ip LIKE 'test-%';
END;
$test$;

COMMIT;
