-- 20261209_002_lock_pay_app_release_publish_vc12.sql
-- Lock-Pay — publie le build RELEASE 0.2.9 (versionCode 12) comme cible de MàJ in-app annoncée
-- par device_heartbeat, en remplacement de 0.2.6 (vc9). Même schéma que 20261204_001 (RAIDER
-- Idempotent/Retroactive) : superséder tout actif < 12, upsert la ligne vc12, garantir l'URL.
--
-- 0.2.9 (vc12) est le build qui embarque le bouton de MàJ in-app (session Android, commit 0a805dd,
-- PR EagleFox31/lock-pay#1). C'est le SEUL binaire signé existant : l'artefact vc11/0.2.8 a été
-- écrasé par ce build. On publie donc vc12/0.2.9.
--
-- SIGNATURE : vc12 est signé avec le MÊME keystore release que vc9
--   (signer cert SHA-256 = 666dea2b311834e8a0f76854afbccc8507c9c460bf429ee1586b90477ab8fe4c),
--   donc l'install par-dessus vc9/vc10 réussit — aucune désinstallation requise.
--
-- APK à publier : com.anjl.lockpay, vc12/0.2.9,
--   sha256 = 30db7a6935c1dd40a349f4fe8045412f45b84f9fe9d2bc961bd311414f673f56, taille = 29033634 o.
--
-- ⚠️ ORDRE DE DÉPLOIEMENT OBLIGATOIRE : l'APK 0.2.9 doit être UPLOADÉ et servi en HTTPS à l'URL
--   ci-dessous AVANT d'appliquer cette migration. Si la table annonce vc12 mais que l'URL sert
--   encore 0.2.6, un appareil télécharge 0.2.6 en croyant installer 12 → version reste < 12 →
--   l'app reproposera la MàJ en boucle. On réutilise l'URL stable (lockpay-release.apk écrasé) :
--   aucune URL à changer côté données, l'upload = simple remplacement du fichier sur sync.flux.
--
-- version_name / changelog = métadonnées d'affichage OPTIONNELLES (colonnes ajoutées par
-- 20261209_001, à appliquer AVANT celle-ci). L'app dégrade proprement si null.
--
-- Idempotente (rejouable sans doublon) et enveloppée BEGIN/COMMIT.

BEGIN;

-- 1. Superséder toute release active antérieure (vc9 et autres < 12) — une seule cible annoncée.
UPDATE lock_pay.app_release
   SET is_active = false,
       updated_at = now()
 WHERE is_active = true
   AND version_code < 12;

-- 2. Publier la release 0.2.9 (versionCode 12) si elle n'existe pas encore.
INSERT INTO lock_pay.app_release (version_code, download_url, is_active, version_name, changelog, notes)
SELECT 12,
       'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       true,
       '0.2.9',
       'Bouton de mise à jour intégré, enrôlement repris au lancement, retrait en un tap au solde.',
       'Release signée 0.2.9 (versionCode 12), même keystore release que vc9 '
       || '(signer 666dea2b…). sha256=30db7a6935c1dd40a349f4fe8045412f45b84f9fe9d2bc961bd311414f673f56, '
       || 'taille=29033634 o. download_url stable (lockpay-release.apk écrasé) servie en HTTPS sur sync.flux.'
WHERE NOT EXISTS (
  SELECT 1 FROM lock_pay.app_release WHERE version_code = 12
);

-- 3. Convergence : garantir que vc12 est ACTIVE, pointe la bonne URL et porte les métadonnées
--    d'affichage (rejeu après correction, ou si la ligne préexistait sans ces champs).
UPDATE lock_pay.app_release
   SET is_active = true,
       download_url = 'https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk',
       version_name = '0.2.9',
       changelog = 'Bouton de mise à jour intégré, enrôlement repris au lancement, retrait en un tap au solde.',
       updated_at = now()
 WHERE version_code = 12;

COMMIT;
