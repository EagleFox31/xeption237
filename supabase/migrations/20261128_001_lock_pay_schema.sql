-- 20261128_001_lock_pay_schema.sql
-- Lock-Pay (phase 0) — backend du verrouillage à distance d'appareils vendus à crédit.
-- Produit cloisonné dans un schéma Postgres isolé `lock_pay` sur le projet Supabase Xeption,
-- pour ne PAS mélanger avec l'ERP/boutique. Accès réservé au bot (service_role) uniquement :
-- aucun GRANT à anon/authenticated, RLS activée sur toutes les tables.
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-11-28 :
--   * schéma `lock_pay` absent → création propre ;
--   * `public.customers.id` = uuid, MAIS on NE lie PAS en FK stricte (découplage Lock-Pay / ERP) :
--     `customer_ref` (text souple) + `customer_name` (snapshot dénormalisé) ;
--   * extensions pgcrypto + uuid-ossp présentes, `gen_random_uuid()` disponible.
--
-- Chiffrement : `device_secret` stocké chiffré au repos (AES-256-GCM côté application, clé
--   `LOCK_PAY_SECRET_KEY` hors base). La base ne voit jamais le secret en clair ni la clé.
--
-- Idempotente (IF [NOT] EXISTS, DROP POLICY IF EXISTS) et enveloppée BEGIN/COMMIT.

BEGIN;

CREATE SCHEMA IF NOT EXISTS lock_pay;

-- Schéma visible uniquement du propriétaire et du service_role : on retire tout accès par défaut.
REVOKE ALL ON SCHEMA lock_pay FROM PUBLIC;
GRANT USAGE ON SCHEMA lock_pay TO service_role;

-- ───────────────────────────── device ─────────────────────────────
CREATE TABLE IF NOT EXISTS lock_pay.device (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_ref             text,                 -- lien souple (pas de FK vers l'ERP)
  customer_name            text,                 -- snapshot dénormalisé (survit au renommage)
  imei                     text,
  model                    text,
  device_secret_encrypted  text NOT NULL,        -- base64(iv||ciphertext+tag), clé hors base
  status                   text NOT NULL DEFAULT 'active'
                             CHECK (status IN ('active', 'locked', 'settled')),
  sold_at                  timestamptz,
  total_price_xaf          numeric(12, 2),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS device_customer_ref_idx ON lock_pay.device (customer_ref);
CREATE INDEX IF NOT EXISTS device_status_idx ON lock_pay.device (status);

-- ─────────────────────────── installment ───────────────────────────
CREATE TABLE IF NOT EXISTS lock_pay.installment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        uuid NOT NULL REFERENCES lock_pay.device (id) ON DELETE CASCADE,
  due_date         date NOT NULL,
  amount_due_xaf   numeric(12, 2) NOT NULL,
  paid_at          timestamptz,
  amount_paid_xaf  numeric(12, 2),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS installment_device_idx ON lock_pay.installment (device_id, due_date);

-- ─────────────────────────── unlock_code ───────────────────────────
-- Audit + anti-rejeu de chaque code émis. On ne stocke PAS le code en clair : seulement un
-- hash SHA-256 (traçabilité / détection de doublon sans exposer le code réutilisable).
CREATE TABLE IF NOT EXISTS lock_pay.unlock_code (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id          uuid NOT NULL REFERENCES lock_pay.device (id) ON DELETE CASCADE,
  covered_until_day  integer NOT NULL,            -- période couverte (index de jour UTC)
  duration_days      integer NOT NULL CHECK (duration_days > 0),
  code_sha256        text NOT NULL,               -- empreinte du code émis (jamais le code)
  issued_at          timestamptz NOT NULL DEFAULT now(),
  issued_by          text,                        -- opérateur (ref staff / user bot)
  channel            text CHECK (channel IS NULL OR channel IN ('sms', 'whatsapp', 'call', 'voice', 'other')),
  consumed_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS unlock_code_device_idx ON lock_pay.unlock_code (device_id, covered_until_day);

-- ───────────────────────────── payment ─────────────────────────────
CREATE TABLE IF NOT EXISTS lock_pay.payment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id       uuid NOT NULL REFERENCES lock_pay.device (id) ON DELETE CASCADE,
  installment_id  uuid REFERENCES lock_pay.installment (id) ON DELETE SET NULL,
  amount_xaf      numeric(12, 2) NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  method          text CHECK (method IS NULL OR method IN ('momo', 'om', 'cash', 'other')),
  reference       text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_device_idx ON lock_pay.payment (device_id, received_at);

-- ───────────────────────────── RLS ─────────────────────────────
-- RLS activée partout. Aucune policy pour anon/authenticated : ils n'ont aucun GRANT ni USAGE
-- sur le schéma, donc le schéma leur est totalement invisible. Seul service_role (bot) accède,
-- et il contourne la RLS. On FORCE la RLS pour que même le propriétaire de table passe par
-- les règles (défense en profondeur ; service_role conserve son bypass).
ALTER TABLE lock_pay.device      ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.installment ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.unlock_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.payment     ENABLE ROW LEVEL SECURITY;

ALTER TABLE lock_pay.device      FORCE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.installment FORCE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.unlock_code FORCE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.payment     FORCE ROW LEVEL SECURITY;

-- ──────────────────────── Privilèges explicites ────────────────────────
-- Moindre privilège : on retire tout à PUBLIC/anon/authenticated, on accorde au seul bot.
REVOKE ALL ON ALL TABLES    IN SCHEMA lock_pay FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA lock_pay FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA lock_pay TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA lock_pay TO service_role;

-- Les objets créés PLUS TARD dans ce schéma héritent des mêmes règles (durabilité).
ALTER DEFAULT PRIVILEGES IN SCHEMA lock_pay REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA lock_pay REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA lock_pay GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA lock_pay GRANT USAGE, SELECT ON SEQUENCES TO service_role;

COMMIT;
