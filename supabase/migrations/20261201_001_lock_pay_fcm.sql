-- 20261201_001_lock_pay_fcm.sql
-- Lock-Pay — étape 1 « FCM temps réel » (cf. docs/engineering/plan-verrou-renforce-sequence.md).
-- Ajoute le strict nécessaire au push : le jeton FCM de l'appareil et l'horodatage du dernier
-- accusé de push. ADDITIF et NULLABLE — aucune régression du socle hors ligne (phase 0) : un
-- appareil sans jeton FCM continue de fonctionner exactement comme avant (codes hors ligne).
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-12-01 sur la base prod :
--   lock_pay.device = 11 colonnes (id uuid, customer_ref, customer_name, imei, model,
--   device_secret_encrypted, status, sold_at, total_price_xaf, created_at, updated_at) ;
--   AUCUNE colonne FCM existante → ajout propre. Pas de FK, pas de RLS à changer : la table
--   device est déjà RLS/service_role seul (20261128_001) et ces colonnes héritent du régime.
--
-- Le jeton FCM n'est PAS un secret cryptographique (c'est une adresse de push, rotée par le
-- système), mais il n'est jamais journalisé (règle projet « rien de sensible dans les logs »).
--
-- Idempotente (ADD COLUMN IF NOT EXISTS) et enveloppée BEGIN/COMMIT.

BEGIN;

-- Jeton d'enregistrement FCM de l'appareil (HTTP v1). Rempli par `register_device_token` après
-- preuve HMAC de possession du device_secret ; roté au boot / à l'expiration côté app.
ALTER TABLE lock_pay.device ADD COLUMN IF NOT EXISTS fcm_token text;

-- Dernière mise à jour du jeton (diagnostic : détecter un jeton périmé, prioriser un re-register).
ALTER TABLE lock_pay.device ADD COLUMN IF NOT EXISTS fcm_token_updated_at timestamptz;

-- Dernier accusé d'un push accepté par FCM (≠ garantie de livraison). Sert au repli : si NULL /
-- ancien, l'opérateur sait que le push n'a pas été acquitté et dicte le code hors ligne.
ALTER TABLE lock_pay.device ADD COLUMN IF NOT EXISTS last_push_ack_at timestamptz;

-- Index partiel : ne cibler que les appareils joignables par push (jeton présent), sans alourdir
-- les scans sur le parc hors ligne.
CREATE INDEX IF NOT EXISTS device_fcm_token_idx
  ON lock_pay.device (fcm_token)
  WHERE fcm_token IS NOT NULL;

COMMIT;
