-- Lock-Pay — outbox durable pour le dispatch Telegram interactif via Trigenys Notify (modèle B).
--
-- Anti-doublon côté source : une ligne par (événement source, destinataire), PK = id SHA-256 du
-- contrat V1. L'échéance (`expires_at`) y est figée à la création et rejouée à l'identique sur retry
-- (payload altéré pour le même id → 409 côté notify). Service_role uniquement (le bot écrit ; aucun
-- accès anon/authenticated). Introspection préalable (2026-12-02, READ-ONLY) : table absente,
-- `lock_pay.device.id` et `lock_pay.enrollment_request.device_id` sont `uuid` → `device_id uuid` ici.
--
-- ADDITIF + IDEMPOTENT (rejouable) : pas de suivi garanti + edits manuels historiques possibles.
-- ⚠️ NON APPLIQUÉE. Préparation du cutover notify (flag `LOCK_PAY_NOTIFY_DISPATCH`) : à appliquer
-- via `npm run db:apply -- supabase/migrations/20261202_001_lock_pay_notify_dispatch.sql` AVANT
-- toute activation du nouveau circuit, jamais le SQL editor.

BEGIN;

CREATE TABLE IF NOT EXISTS lock_pay.notify_dispatch (
  id                  text PRIMARY KEY,                                  -- SHA-256 hex (événement+destinataire)
  device_id           uuid NOT NULL,                                     -- type aligné sur lock_pay.device.id
  recipient           text NOT NULL,                                     -- chat DM privé (positif), en string
  event_key           text NOT NULL,                                     -- lpb_announce:<deviceId>:<announceCount>
  status              text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'accepted', 'retry', 'drop')),
  attempts            integer NOT NULL DEFAULT 0,
  provider_message_id text,                                              -- id message Bot API (si fourni), jamais un secret
  occurred_at         timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,                              -- figée à la création, rejouée sur retry
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lock_pay_notify_dispatch_device
  ON lock_pay.notify_dispatch (device_id);
CREATE INDEX IF NOT EXISTS idx_lock_pay_notify_dispatch_event
  ON lock_pay.notify_dispatch (event_key);

ALTER TABLE lock_pay.notify_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE lock_pay.notify_dispatch FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE lock_pay.notify_dispatch FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE lock_pay.notify_dispatch TO service_role;

COMMIT;
