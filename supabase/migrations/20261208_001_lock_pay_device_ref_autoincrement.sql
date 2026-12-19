-- 20261208_001_lock_pay_device_ref_autoincrement.sql
-- Lock-Pay — la référence client (`lock_pay.device.customer_ref`) devient AUTO-INCRÉMENTÉE.
--
-- Besoin : l'enrôlement demandait au staff de taper une « Référence client » (étape 1/6),
-- champ inutile et source d'erreurs (saisie bidon « XXXT »). On la génère automatiquement,
-- séquentielle et lisible : `LPE-0001`, `LPE-0002`, … via une séquence + un DEFAULT de colonne.
--
-- Choix (idempotent, pas de RPC) : une séquence `lock_pay.device_ref_seq` + `SET DEFAULT` sur
-- `customer_ref`. L'INSERT qui omet la colonne (upsert supabase-js sans la clé) applique le DEFAULT ;
-- un ré-enrôlement (conflit → UPDATE) qui n'inclut pas la colonne PRÉSERVE la valeur existante.
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-12-08 :
--   * `lock_pay.device.customer_ref` = text, NULLABLE, sans DEFAULT ;
--   * aucune séquence dans le schéma `lock_pay` → création propre ;
--   * `lock_pay.device` ne contient AUCUNE ligne → pas de rattrapage de données.
--
-- Sécurité : séquence réservée au bot (service_role, seul à insérer dans device). RLS ne s'applique
-- pas aux séquences → on contrôle via les GRANTs : REVOKE large + GRANT USAGE,SELECT à service_role.
-- ADDITIVE, idempotente (CREATE SEQUENCE IF NOT EXISTS, SET DEFAULT), enveloppée BEGIN/COMMIT.

BEGIN;

-- ── 1. Séquence de référence client ──────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS lock_pay.device_ref_seq;

-- ── 2. DEFAULT auto-incrémenté sur customer_ref ─────────────────────────────
-- Format `LPE-####` (zéro-paddé sur 4 chiffres minimum ; lpad garde ≥4, s'étend au-delà de 9999).
-- SET DEFAULT est idempotent (réécrit la même expression sans erreur si rejoué).
ALTER TABLE lock_pay.device
  ALTER COLUMN customer_ref
  SET DEFAULT ('LPE-' || lpad(nextval('lock_pay.device_ref_seq')::text, 4, '0'));

-- ── 3. Privilèges de la séquence (moindre privilège) ─────────────────────────
REVOKE ALL ON SEQUENCE lock_pay.device_ref_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE lock_pay.device_ref_seq TO service_role;

COMMIT;
