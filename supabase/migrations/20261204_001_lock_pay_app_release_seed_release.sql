-- 20261204_001_lock_pay_app_release_seed_release.sql
-- Lock-Pay — publie le build RELEASE signé 0.2.6 (versionCode 9) comme cible de mise à jour in-app
-- annoncée par device_heartbeat (étape 3 du plan « soft lock renforcé »).
--
-- CONTEXTE (introspection READ-ONLY prod le 2026-12-04) : lock_pay.app_release contenait DÉJÀ une
-- ligne ACTIVE version_code=2 → .../lockpay/lockpay-debug.apk (créée à la main le 2026-12-01, AUCUN
-- fichier de migration ne la possédait). On RÉCONCILIE cet état non géré (RAIDER Retroactive) sans
-- reset destructif : on désactive toute release active < 9 et on publie la release 0.2.6.
--
-- APK release 0.2.6 déjà uploadé + servi en HTTPS :
--   https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk
--   (200, Content-Length 29027366, sha256 côté serveur = 4c56e576… vérifié == local).
--
-- Transition SIGNATURE : les appareils enrôlés aujourd'hui portent un build DEBUG ; un APK release
-- (clé de signature différente) NE s'installe PAS par-dessus un build debug (signature mismatch).
-- Une désinstallation manuelle UNIQUE est requise (documentée docs/engineering/signing-and-updates.md,
-- repo lock-pay). Pré-production : aucun appareil client réel concerné à ce jour.
--
-- La mise à jour in-app reste un ACCÉLÉRATEUR, jamais une dépendance dure : UpdatePolicy (app) est
-- MONOTONE (9 > 2 → l'app propose la MàJ) et exige https ; une cible absente = « déjà à jour ».
--
-- Idempotente (rejouable sans erreur, ni doublon) et enveloppée BEGIN/COMMIT.

BEGIN;

-- 1. Superseder toute release active antérieure (le build debug v2) — une seule cible annoncée.
--    Rejeu : déjà is_active=false → no-op (convergence RAIDER).
UPDATE lock_pay.app_release
   SET is_active = false,
       updated_at = now()
 WHERE is_active = true
   AND version_code < 9;

-- 2. Publier la release 0.2.6 (versionCode 9) si elle n'existe pas encore.
INSERT INTO lock_pay.app_release (version_code, download_url, is_active, notes)
SELECT 9,
       'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       true,
       'Release signée 0.2.6 (versionCode 9), keystore release stable (gitignored). '
       || 'sha256=4c56e576e11bd329fdecc3037e8ede8f710d7e15d722089791473e827219a32a, taille=29027366 o. '
       || 'Transition debug->release = désinstallation manuelle unique (signatures différentes). '
       || 'Pré-prod. download_url canonique servie en HTTPS sur sync.flux.'
WHERE NOT EXISTS (
  SELECT 1 FROM lock_pay.app_release WHERE version_code = 9
);

-- 3. Idempotence / convergence : garantir que la ligne v9 est bien ACTIVE et pointe la bonne URL
--    (rejeu après désactivation manuelle, ou correction d'URL). N'altère aucune autre ligne.
UPDATE lock_pay.app_release
   SET is_active = true,
       download_url = 'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       updated_at = now()
 WHERE version_code = 9;

COMMIT;
