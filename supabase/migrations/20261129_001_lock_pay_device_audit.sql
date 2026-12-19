-- 20261129_001_lock_pay_device_audit.sql
-- Lock-Pay — journal d'audit des actions opérateur sur un appareil (schéma isolé `lock_pay`).
--
-- Besoin : tracer QUI (opérateur staff), QUAND et QUOI pour les actions sensibles pilotées
-- depuis le bot Telegram — verrouillage manuel (« Bloquer device »), encaissement d'une échéance
-- (« Marquer paiement reçu ») et les changements de statut qui en découlent (réactivation après
-- paiement, solde du crédit). L'émission d'un code de déblocage est déjà tracée dans
-- `lock_pay.unlock_code` ; cette table couvre les transitions de statut et les encaissements.
--
-- Acteur : référence staff ERP (`actor_staff_id` = staff.id) + snapshot du nom (`actor_name`,
-- donnée STAFF, jamais client). Aucune donnée client (nom, IMEI, téléphone) ici.
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-11-29 :
--   * schéma `lock_pay` présent ; tables device/installment/payment/unlock_code existantes ;
--   * `lock_pay.device.id` = uuid → FK stricte possible (même schéma, cohérence garantie) ;
--   * aucune table d'audit de statut n'existe encore.
--
-- Sécurité : réservé au bot (service_role). RLS ENABLE + FORCE ; aucun GRANT à anon/authenticated
-- (ils n'ont ni USAGE sur le schéma ni privilège). ADDITIVE, idempotente (IF NOT EXISTS,
-- DROP POLICY IF EXISTS), enveloppée BEGIN/COMMIT.

BEGIN;

CREATE TABLE IF NOT EXISTS lock_pay.device_audit (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        uuid NOT NULL REFERENCES lock_pay.device (id) ON DELETE CASCADE,
  action           text NOT NULL
                     CHECK (action IN ('block', 'payment', 'reactivate', 'settle')),
  actor_staff_id   text,                 -- référence staff ERP (pas une donnée client)
  actor_name       text,                 -- snapshot du nom de l'opérateur (staff)
  previous_status  text,                 -- statut device avant l'action (si transition)
  new_status       text,                 -- statut device après l'action (si transition)
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,  -- contexte (installment_id, montant…)
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS device_audit_device_idx ON lock_pay.device_audit (device_id, created_at);

-- RLS : même régime que le reste du schéma (invisible hors service_role, qui bypass la RLS ;
-- FORCE pour que même le propriétaire de table passe par les règles — défense en profondeur).
ALTER TABLE lock_pay.device_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.device_audit FORCE ROW LEVEL SECURITY;

-- Privilèges explicites (en plus des ALTER DEFAULT PRIVILEGES déjà posés par 20261128_001) :
-- moindre privilège, rejouable sans effet de bord.
REVOKE ALL ON lock_pay.device_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON lock_pay.device_audit TO service_role;

COMMIT;
