-- 20261209_002_lock_pay_app_release_publish_vc11.sql
-- Lock-Pay — publie le build RELEASE 0.2.8 (versionCode 11) comme cible de MàJ in-app annoncée
-- par device_heartbeat, en remplacement de 0.2.6 (vc9). Même schéma que 20261204_001 (RAIDER
-- Idempotent/Retroactive) : superséder tout actif < 11, upsert la ligne vc11, garantir l'URL.
--
-- SIGNATURE : vc11 est signé avec le MÊME keystore release que vc9
--   (signer cert SHA-256 = 666dea2b311834e8a0f76854afbccc8507c9c460bf429ee1586b90477ab8fe4c),
--   donc l'install par-dessus vc9/vc10 réussit — aucune désinstallation requise (la transition
--   debug->release est derrière nous depuis 0.2.6). Cf. signing-and-updates.md (repo lock-pay).
--
-- APK à publier : com.anjl.lockpay, vc11/0.2.8,
--   sha256 = fd03a578fd69a3e41ffc92ebdb6ca3b79f527eb2bbf618f11ee0f9cf540552f7, taille = 29028814 o.
--
-- ⚠️ ORDRE DE DÉPLOIEMENT OBLIGATOIRE : l'APK 0.2.8 doit être UPLOADÉ et servi en HTTPS à l'URL
--   ci-dessous AVANT d'appliquer cette migration. Si la table annonce vc11 mais que l'URL sert
--   encore 0.2.6, un appareil télécharge 0.2.6 en croyant installer 11 → version reste < 11 →
--   l'app reproposera la MàJ en boucle. On réutilise l'URL stable (lockpay-release.apk écrasé) :
--   aucune URL à changer côté données, l'upload = simple remplacement du fichier sur sync.flux.
--
-- version_name / changelog = métadonnées d'affichage OPTIONNELLES (colonnes ajoutées par
-- 20261209_001, à appliquer AVANT celle-ci). L'app dégrade proprement si null.
--
-- Idempotente (rejouable sans doublon) et enveloppée BEGIN/COMMIT.

BEGIN;

-- 1. Superséder toute release active antérieure (vc9 et autres < 11) — une seule cible annoncée.
UPDATE lock_pay.app_release
   SET is_active = false,
       updated_at = now()
 WHERE is_active = true
   AND version_code < 11;

-- 2. Publier la release 0.2.8 (versionCode 11) si elle n'existe pas encore.
INSERT INTO lock_pay.app_release (version_code, download_url, is_active, version_name, changelog, notes)
SELECT 11,
       'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       true,
       '0.2.8',
       'Enrôlement repris au lancement, retrait en un tap au solde.',
       'Release signée 0.2.8 (versionCode 11), même keystore release que vc9 '
       || '(signer 666dea2b…). sha256=fd03a578fd69a3e41ffc92ebdb6ca3b79f527eb2bbf618f11ee0f9cf540552f7, '
       || 'taille=29028814 o. download_url stable (lockpay-release.apk écrasé) servie en HTTPS sur sync.flux.'
WHERE NOT EXISTS (
  SELECT 1 FROM lock_pay.app_release WHERE version_code = 11
);

-- 3. Convergence : garantir que vc11 est ACTIVE, pointe la bonne URL et porte les métadonnées
--    d'affichage (rejeu après correction, ou si la ligne préexistait sans ces champs).
UPDATE lock_pay.app_release
   SET is_active = true,
       download_url = 'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       version_name = '0.2.8',
       changelog = 'Enrôlement repris au lancement, retrait en un tap au solde.',
       updated_at = now()
 WHERE version_code = 11;

COMMIT;
