-- Lock-Pay — file d'attente d'enrôlement modèle B (1 scan = QR d'install de l'app).
--
-- Contexte : dans le flux modèle B, l'app s'auto-enrôle (deviceId stable + specs + claim_secret) et
-- s'annonce SANS pairCode. Aucune ligne `device` n'est créée à l'annonce — l'appareil attend dans
-- cette file jusqu'à ce que la Direction remplisse le dossier et confirme (→ `enroll_device` crée le
-- vrai `device`). Le provisioning PROV1 est ensuite écrit dans `config` (status → 'ready'), relu par
-- l'app via `lockpay_provision_status` (par deviceId), puis effacé à l'ack (status → 'consumed').
--
-- ACCÉLÉRATEUR, jamais une dépendance dure : le socle hors ligne (code HMAC) reste source de vérité ;
-- le repli PROV1 2-scans demeure. `device_id` = UUID stable généré par l'app (deviendra `device.id`,
-- de type uuid côté prod — vérifié par introspection le 2026-12-01). Pas de FK vers `device` :
-- l'appareil n'existe pas encore au moment de l'annonce (intégrité applicative au Confirm).
--
-- Accès : table 100 % interne au bot (service_role). Aucun GRANT à anon/authenticated.
-- RLS activée + forcée (service_role conserve BYPASSRLS). Idempotente / additive / rejouable.

BEGIN;

CREATE TABLE IF NOT EXISTS lock_pay.enrollment_request (
  device_id         uuid PRIMARY KEY,
  status            text NOT NULL DEFAULT 'announced'
                    CHECK (status IN ('announced', 'ready', 'consumed', 'expired', 'rejected')),
  -- Infos appareil (jamais un secret) — tronquées côté edge.
  model             text,
  android_release   text,
  app_version       text,
  -- Provisioning PROV1 livré au Confirm (secret transporté une fois, effacé à l'ack).
  config            text,
  -- Secret on-device d'anti-usurpation : seul le 1er annonceur peut re-poller/acquitter ce deviceId.
  claim_secret      text,
  -- Anti-spam / observabilité (jamais de PII).
  announce_ip       text,
  announce_count    integer NOT NULL DEFAULT 1,
  first_announce_at timestamptz NOT NULL DEFAULT now(),
  last_announce_at  timestamptz NOT NULL DEFAULT now(),
  ready_at          timestamptz,
  consumed_at       timestamptz,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- Balayage des sessions à expirer / purger (par statut + échéance).
CREATE INDEX IF NOT EXISTS enrollment_request_status_expires_idx
  ON lock_pay.enrollment_request (status, expires_at);

-- RLS : table réservée au bot (service_role). Aucune policy → aucun accès pour anon/authenticated.
ALTER TABLE lock_pay.enrollment_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.enrollment_request FORCE ROW LEVEL SECURITY;

-- La default ACL Supabase accorde l'accès à anon/authenticated directement : révoquer puis GRANT ciblé.
REVOKE ALL ON TABLE lock_pay.enrollment_request FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE lock_pay.enrollment_request TO service_role;

COMMIT;
