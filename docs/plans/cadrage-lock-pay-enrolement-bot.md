# Cadrage — commande bot « Enrôler un appareil à échéancier » (Lock-Pay)

État : **cadrage** (rien de construit). Demandé par la session App Android (parcours opérateur 100 % Telegram).
Pré-requis déjà en prod : schéma `lock_pay`, `generate_unlock_code`, commandes bot **bloquer** / **encaisser** (commit `a2ca405`).

## 1. Objectif

Permettre au vendeur de créer, **depuis le bot Telegram**, un appareil vendu à crédit : device + échéancier, puis
obtenir le QR de provisioning `LOCKPAY-PROV1|…` à faire scanner par l'app. Aujourd'hui c'est hors-bande
(`scripts/provision-lock-pay-device.mjs`, dépose le payload dans un fichier local).

Côté app : **rien à changer** — elle scanne déjà le payload PROV1 (5 ou 7 champs, rétro-compatible).

## 2. Contraintes dures issues du réel (vérifiées dans le code)

1. **Le bot ne détient PAS la clé AES `LOCK_PAY_SECRET_KEY`.** Elle vit uniquement dans l'Edge Function
   `generate_unlock_code`. Donc la **génération + le chiffrement** du `device_secret` doivent se faire dans une
   **Edge Function dédiée** (`enroll_device`), jamais dans le process du bot. (cohérent avec l'existant)
2. **Le `device_secret` en clair n'apparaît que dans le payload PROV1**, au moment du scan. Il n'est jamais
   journalisé, jamais renvoyé dans stdout, jamais stocké en clair (seulement `device_secret_encrypted`).
3. **Format payload (à produire verbatim)** :
   `LOCKPAY-PROV1|{deviceId}|{deviceSecret}|{digits}|{durationsCsv}[|{montant}|{devise}]`
   — `deviceSecret` = la **chaîne base64url** (clé HMAC utilisée verbatim côté app). digits défaut 8, durées [7,14,30].
4. **Auth edge** : header `x-lock-pay-secret == LOCK_PAY_OPERATOR_SECRET` (comme `generate_unlock_code`).
5. **Secrets déjà posés** sur generate_unlock_code : `LOCK_PAY_OPERATOR_SECRET`, `LOCK_PAY_SECRET_KEY`. À
   reposer sur `enroll_device`.

## 3. LA décision à trancher — où le QR (secret en clair) est exposé

Le secret doit atteindre le téléphone **une fois**, en clair, pour servir de clé HMAC locale. L'app ne sait
que scanner un **QR PROV1**, donc on ne peut pas le remplacer par un pull app↔serveur sans modifier l'app
(hors scope). Reste à choisir le **canal du QR** :

| | **A — QR dans le chat Telegram** | **B — QR via lien web éphémère (recommandé)** |
|---|---|---|
| Flux | `enroll_device` renvoie le payload → le bot poste une **image QR** dans le chat | `enroll_device` crée un **jeton one-time (TTL ~10 min)** → le bot poste un **lien** ; une 2ᵉ edge fn `lockpay_provision` sert le QR **une seule fois** |
| App à changer | Non | Non (toujours un QR PROV1) |
| Secret dans Telegram | **Oui** — reste sur serveurs Telegram + backup cloud du tel opérateur | **Non** — le lien ne contient pas le secret ; exposition limitée à l'instant du scan |
| Révocable | Faible (suppression côté client imparfaite) | Oui (jeton consommé/expiré) |
| Effort | 1 edge fn | 2 edge fn + 1 table `provisioning_token` |
| Filmable | Oui, 100 % in-chat | Oui (install → QR du bot → lien → scan) |

**Recommandation : B.** Garde l'app inchangée, sort le secret de Telegram, reste filmable. A n'est acceptable
que si la priorité est « 100 % in-chat tout de suite pour la vidéo » **et** qu'on accepte que chaque secret
enrôlé vive dans le Telegram de l'opérateur (compromis du Telegram opérateur ⇒ codes de déblocage forgeables).

## 4. Parcours bot (commun A/B)

1. Menu Lock-Pay (déjà **direction-only**, `RANK_DIRECTION`) → **« ➕ Enrôler un appareil »**.
2. Saisie guidée (état conversationnel) : `customer_name`, `model`, `imei`, `total_price_xaf`,
   **nb de tranches** (boutons 1/2/3/4/6). Durées [7,14,30] + digits 8 par défaut.
   ⚠️ **La « Référence client » n'est PLUS saisie** (depuis 2026-12-08, migration `20261208_001`) :
   `customer_ref` est généré automatiquement par la base (DEFAULT séquentiel `LPE-####`). L'ancienne
   étape 1/6 « Référence client » (saisie bidon « XXXT ») est supprimée ⇒ flux en 5 étapes.
3. Échéancier **auto-réparti** (même règle que le script : arrondi 500, dernière tranche ajuste, 1ʳᵉ à +30 j).
   Édition fine des dates = itération ultérieure.
4. **Écran de confirmation** (récap : client, modèle, **IMEI masqué**, total, N tranches, mensualité estimée,
   durées, digits) → bouton **Confirmer** (double confirmation, comme bloquer/encaisser).
5. Appel `enroll_device` (POST + `x-lock-pay-secret`). L'edge fn : génère `device_id`+`device_secret`, chiffre,
   insère `device` (status active) + `installment[]`, trace `device_audit` action **`enroll`** (actor staff),
   construit le payload PROV1. Puis A : renvoie payload → QR in-chat ; B : crée jeton → renvoie lien.

## 5. Données / migrations (additives, idempotentes, via `npm run db:apply`)

- **Étendre `lock_pay.device_audit.action`** : le CHECK actuel = `IN ('block','payment','reactivate','settle')`.
  Nouvelle migration : `DROP CONSTRAINT IF EXISTS … ; ADD CONSTRAINT … CHECK (action IN (… ,'enroll'[,'provision']))`.
  (On ne modifie pas un CHECK en place sans intention — ici c'est une migration dédiée, idempotente.)
- **Option B uniquement** : table `lock_pay.provisioning_token` (`token_sha256`, `device_id` FK CASCADE,
  `expires_at`, `consumed_at`, `created_at`) — RLS + service_role only, hérité par `ALTER DEFAULT PRIVILEGES`.
- Pas de FK ERP : `customer_ref` reste texte souple + `customer_name` snapshot (découplage conservé).
  Depuis `20261208_001`, `customer_ref` a un DEFAULT séquentiel (`lock_pay.device_ref_seq` → `LPE-####`) :
  l'INSERT qui omet la colonne (upsert supabase-js) l'applique ; un ré-enrôlement (conflit → UPDATE) qui
  ne l'inclut pas PRÉSERVE la valeur. Séquence réservée `service_role` (REVOKE large + GRANT ciblé).

## 6. Garde-fous / sécurité

- Direction-only + double confirmation (aligné bloquer/encaisser).
- Secret généré/chiffré **dans l'edge fn**, jamais dans le bot ; jamais loggé.
- Edge fn protégée `x-lock-pay-secret`.
- Audit `enroll` (qui, quand, device). Option B : audit `provision` à la consommation du jeton.

## 7. Ordre de déploiement (strict)

1. Migration(s) (CHECK audit [+ table token]) **AVANT**.
2. Déployer `enroll_device` (+ `lockpay_provision` si B) avec `--no-verify-jwt --use-api --workdir .`.
3. Reposer secrets `LOCK_PAY_OPERATOR_SECRET` + `LOCK_PAY_SECRET_KEY` sur ces fonctions.
4. Déployer `telegram-bot-entry` (menu + routage + écrans).

## 8. Tests (preuve avant « terminé »)

- Purs : répartition échéancier, **construction payload PROV1** (5 vs 7 champs), validation des entrées.
- Edge `enroll_device` (mock supabase) : insert device+installments+audit ; secret **jamais** dans un log.
- Option B : jeton one-time (consommé ⇒ 2ᵉ accès refusé), expiration.

## 9. Hors scope de cette tranche

Édition d'échéancier après coup ; saisie manuelle des dates ; pull app↔serveur (changerait l'app) ; la vidéo
d'onboarding (session App Android). Nettoyage des produits test `ZZQ*` = sujet séparé (notifs marketplace).
