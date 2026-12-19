-- 20261130_002_lock_pay_pairing.sql
-- Lock-Pay — enrôlement « appairage-push » : session d'appairage entre le bot et le téléphone.
--
-- Besoin : au lieu que le vendeur scanne le QR d'identité du téléphone puis lui fasse scanner le QR
-- de provisioning, le bot affiche un QR d'appairage `LOCKPAY-PAIR1|{pairCode}`. Le téléphone le scanne
-- pendant son onboarding, ANNONCE son identité à l'edge anon `lockpay_announce` (lié par le pairCode),
-- puis RÉCUPÈRE le provisioning par polling TLS (`lockpay_provision_status`). Le staff ne saisit plus
-- que les échéances ; le secret est livré sur TLS après sa confirmation (plus de scan du PROV1).
--
-- Cette table porte l'état de cette poignée de main éphémère. Le device réel n'est créé qu'au confirm
-- (via `enroll_device`), donc `device_id` ici est une colonne simple SANS FK (le device n'existe pas
-- encore au moment de l'annonce) ; son type `uuid` matche `lock_pay.device.id` (uuid) pour la cohérence.
--
-- Introspection préalable (READ-ONLY) confirmée le 2026-11-30 :
--   * `lock_pay.pairing` absente → création propre ;
--   * `lock_pay.device.id` = uuid (vérifié) → `pairing.device_id` uuid, pas de FK (annonce avant création) ;
--   * `lock_pay.enroll_draft` présente (réutilisée telle quelle par le flux push).
--
-- Sécurité :
--   * Réservé au bot/edges (service_role). RLS ENABLE + FORCE ; aucun GRANT à anon/authenticated
--     (les edges `lockpay_announce` / `lockpay_provision_status` sont anon mais utilisent la clé
--     service_role côté serveur ; l'autorisation fonctionnelle repose sur le `pairCode` à forte entropie).
--   * `config` contient le payload PROV1 EN CLAIR (secret inclus) UNIQUEMENT entre la confirmation staff
--     et l'acquittement du téléphone (fenêtre de quelques minutes, TTL 30 min) ; l'edge le remet à NULL
--     à l'acquittement et à l'expiration. Le device, lui, ne stocke que le secret CHIFFRÉ (table device).
--
-- ADDITIVE, idempotente (IF NOT EXISTS, DROP POLICY IF EXISTS), enveloppée BEGIN/COMMIT.

BEGIN;

CREATE TABLE IF NOT EXISTS lock_pay.pairing (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pair_code          text NOT NULL UNIQUE,              -- secret court à forte entropie (LOCKPAY-PAIR1|…)
  staff_telegram_id  text NOT NULL,                     -- opérateur qui a ouvert l'appairage (lie l'annonce)
  status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'announced', 'ready', 'consumed', 'expired')),
  -- Identité annoncée par le téléphone (remplie à l'étape announce). device_id VERBATIM = clé HMAC.
  device_id          uuid,                              -- pas de FK : le device n'existe qu'au confirm
  model              text,
  android_release    text,
  app_version        text,
  -- Payload PROV1 (secret en clair) écrit au confirm staff, lu par le téléphone en polling, puis NULLé.
  config             text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  announced_at       timestamptz,
  ready_at           timestamptz,
  consumed_at        timestamptz,
  expires_at         timestamptz NOT NULL               -- au-delà : session inutilisable (edge la marque expired)
);

-- Lookups par pairCode (déjà couvert par la contrainte UNIQUE). Index de purge sur l'échéance.
CREATE INDEX IF NOT EXISTS pairing_expires_idx ON lock_pay.pairing (expires_at);
CREATE INDEX IF NOT EXISTS pairing_staff_idx ON lock_pay.pairing (staff_telegram_id, status);

-- RLS : même régime que le reste du schéma (invisible hors service_role, qui bypass ; FORCE = défense
-- en profondeur pour que même le propriétaire de table passe par les règles).
ALTER TABLE lock_pay.pairing ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.pairing FORCE ROW LEVEL SECURITY;

-- Moindre privilège explicite (en plus des ALTER DEFAULT PRIVILEGES de 20261128_001).
REVOKE ALL ON lock_pay.pairing FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON lock_pay.pairing TO service_role;

COMMIT;
