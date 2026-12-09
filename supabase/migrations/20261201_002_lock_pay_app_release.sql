-- 20261201_002_lock_pay_app_release.sql
-- Lock-Pay — étape 3 « heartbeat de mise à jour in-app » (cf. docs/engineering/plan-verrou-renforce-sequence.md).
--
-- Ajoute :
--   1. lock_pay.app_release — table de config DÉCLARATIVE de la version APK publiée que le backend
--      annonce au heartbeat (version_code + download_url https). Une table (vs une variable d'env)
--      pour être auditée, introspectée (db:inventory) et éditable par le staff plus tard.
--      ⚠️ Table VIDE par défaut → le heartbeat renvoie target null → l'app traite « déjà à jour »
--      (no-op inoffensif, cf. UpdatePolicy côté Android). La mise à jour in-app est un ACCÉLÉRATEUR,
--      jamais une dépendance dure : le socle hors ligne (code HMAC) reste la source de vérité.
--   2. lock_pay.device.last_heartbeat_at + installed_version_code — observabilité du parc (ADDITIF,
--      NULLABLE). Rempli best-effort par device_heartbeat ; aucune régression si jamais écrit.
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-12-01 sur la base prod :
--   lock_pay.app_release ABSENTE (to_regclass null) → création propre ;
--   lock_pay.device SANS last_heartbeat_at ni installed_version_code → ajout propre ;
--   schema_migrations : seul 20261201_001 présent pour cette date → préfixe _002 libre.
--
-- Sécurité : service_role SEUL (comme tout le schéma lock_pay). REVOKE explicite de PUBLIC/anon/
-- authenticated, RLS ENABLE + FORCE, aucune policy (personne d'autre que service_role n'a USAGE sur
-- le schéma de toute façon). Contrôle : npm run db:inventory.
--
-- Idempotente (IF [NOT] EXISTS) et enveloppée BEGIN/COMMIT.

BEGIN;

-- ── Table de config de la version publiée ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS lock_pay.app_release (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_code   bigint NOT NULL,
  -- URL de téléchargement de l'APK signé. HTTPS OBLIGATOIRE : l'app rejette toute cible non-https
  -- (UpdatePolicy → INVALID). Le CHECK rend l'invariant impossible à violer côté données.
  download_url   text NOT NULL CHECK (download_url ~ '^https://'),
  -- Seule une release active est annoncée. Permet de publier puis dépublier sans supprimer la ligne.
  is_active      boolean NOT NULL DEFAULT true,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Lookup du heartbeat : la version active la plus élevée. Index partiel sur les releases actives.
CREATE INDEX IF NOT EXISTS app_release_active_version_idx
  ON lock_pay.app_release (version_code DESC)
  WHERE is_active;

-- ── Observabilité du parc sur le heartbeat (ADDITIF, NULLABLE) ───────────────────────────────────
ALTER TABLE lock_pay.device ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;
ALTER TABLE lock_pay.device ADD COLUMN IF NOT EXISTS installed_version_code bigint;

-- ── RLS + privilèges : service_role seul ────────────────────────────────────────────────────────
ALTER TABLE lock_pay.app_release ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.app_release FORCE ROW LEVEL SECURITY;

REVOKE ALL ON lock_pay.app_release FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON lock_pay.app_release TO service_role;

COMMIT;
