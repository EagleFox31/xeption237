-- 20261209_001_lock_pay_app_release_version_meta.sql
-- Lock-Pay — enrichit la cible de MàJ in-app annoncée par device_heartbeat avec 2 métadonnées
-- d'affichage OPTIONNELLES, pour un bouton in-app plus parlant côté app :
--   version_name : libellé humain de la version (ex. « 0.2.8 ») → « Mettre à jour vers 0.2.8 ».
--   changelog    : notes de version courtes affichées sous le bouton.
-- L'app DÉGRADE proprement si absentes (libellé générique « Nouvelle version disponible ») — ces
-- champs ne sont JAMAIS une dépendance dure. La mécanique reste pilotée par version_code (monotone).
--
-- ADDITIF, NULLABLE : aucune régression. `notes` (interne staff) reste distinct de `changelog`
-- (user-facing). Rejouable (ADD COLUMN IF NOT EXISTS) et enveloppé BEGIN/COMMIT.
--
-- Introspection préalable (READ-ONLY prod le 2026-12-09) : lock_pay.app_release présente
-- (id, version_code, download_url, is_active, notes, created_at, updated_at) — SANS version_name
-- ni changelog → ajout propre. Préfixe 20261209_001 libre (aucune migration de ce jour).
--
-- Sécurité inchangée : service_role seul (REVOKE déjà posé par 20261201_002, RLS ENABLE+FORCE).
-- Un ADD COLUMN n'altère pas les privilèges de table ; aucun GRANT à ré-émettre.

BEGIN;

ALTER TABLE lock_pay.app_release ADD COLUMN IF NOT EXISTS version_name text;
ALTER TABLE lock_pay.app_release ADD COLUMN IF NOT EXISTS changelog    text;

COMMIT;
