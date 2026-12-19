-- 20261130_001_lock_pay_enroll.sql
-- Lock-Pay — support de l'enrôlement d'un appareil depuis le bot Telegram (schéma isolé `lock_pay`).
--
-- Besoin : la commande bot « ➕ Enrôler un appareil » crée un device + échéancier et produit le
-- QR de provisioning PROV1. Deux ajouts additifs :
--   1. Étendre le CHECK de `lock_pay.device_audit.action` pour tracer l'action `enroll`
--      (création d'appareil par un opérateur) — jusqu'ici seuls block/payment/reactivate/settle.
--   2. Table `lock_pay.enroll_draft` : état conversationnel multi-étapes de la saisie guidée
--      (un brouillon en cours par opérateur Telegram). Aucune donnée sensible persistée en clair
--      autre que la saisie staff en cours ; le device_secret n'y transite jamais (généré côté edge).
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-11-30 :
--   * `lock_pay.device_audit` présente, CHECK = ('block','payment','reactivate','settle') ;
--   * `lock_pay.enroll_draft` absente → création propre ;
--   * `device.id` / `installment.device_id` = uuid (types cohérents, déjà vérifié).
--
-- Sécurité : réservé au bot (service_role). RLS ENABLE + FORCE ; aucun GRANT à anon/authenticated.
-- ADDITIVE, idempotente (DROP CONSTRAINT/POLICY IF EXISTS, IF NOT EXISTS), enveloppée BEGIN/COMMIT.

BEGIN;

-- ── 1. Étendre le CHECK device_audit.action → ajout de 'enroll' ──────────────
-- On ne modifie pas un CHECK en place : DROP (idempotent) puis re-CREATE avec la liste complète.
ALTER TABLE lock_pay.device_audit DROP CONSTRAINT IF EXISTS device_audit_action_check;
ALTER TABLE lock_pay.device_audit
  ADD CONSTRAINT device_audit_action_check
  CHECK (action IN ('block', 'payment', 'reactivate', 'settle', 'enroll'));

-- ── 2. Brouillon d'enrôlement (état conversationnel du bot) ──────────────────
-- Clé = opérateur Telegram : un seul enrôlement en cours à la fois (upsert écrase le brouillon).
-- `draft` accumule la saisie validée étape par étape (customer_ref, customer_name, model, imei,
-- total_price_xaf, installments). Pas de device_secret ici (généré/chiffré côté edge au confirm).
CREATE TABLE IF NOT EXISTS lock_pay.enroll_draft (
  telegram_user_id  text PRIMARY KEY,
  step              text NOT NULL,                       -- étape courante (customer_ref, …, confirm)
  draft             jsonb NOT NULL DEFAULT '{}'::jsonb,  -- saisie staff accumulée (aucun secret)
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- RLS : même régime que le reste du schéma (invisible hors service_role, qui bypass ; FORCE pour
-- que même le propriétaire de table passe par les règles — défense en profondeur).
ALTER TABLE lock_pay.enroll_draft ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.enroll_draft FORCE ROW LEVEL SECURITY;

-- Privilèges explicites (en plus des ALTER DEFAULT PRIVILEGES de 20261128_001) : moindre privilège.
REVOKE ALL ON lock_pay.enroll_draft FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON lock_pay.enroll_draft TO service_role;

COMMIT;
