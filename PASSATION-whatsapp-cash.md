# Passation — Ingestion automatique des rapports caisse WhatsApp

Fichier en ajout seulement : chaque session ajoute une entrée `## AAAA-MM-JJ HH:MM — sujet` à la fin.

## 2026-11-11 08:20 — Webhook WAHA → `store_cash_reports` (code livré, rien déployé)

**Objectif** : supprimer l'export manuel de la discussion WhatsApp. Les rapports postés dans le groupe
caisse arrivent dans `store_cash_reports` avec `source = 'whatsapp_live'`. Décision : ADR-002
(`docs/adr/ADR-002-whatsapp-cash-webhook.md`). Doc d'exploitation : `docs/engineering/NOTIFICATIONS.md`,
section « Ingestion automatique des rapports de caisse WhatsApp ».

**Livré sur la branche `claude/wonderful-haslett-3e2f95`** :
- `supabase/functions/_shared/whatsappCashReport/{text,parser,storeResolver,webhookAuth,ingest}.ts`
  — parseur porté en TS (fidèle à `cashReportText.mjs`), résolution boutique, auth webhook, plan d'écriture.
- `scripts/lib/{cashReportText,cashReportStoreResolver}.mjs` → shims qui ré-exportent le TS ;
  `scripts/lib/whatsappExport.mjs` importe `normalizeLine`/`foldText` du TS. Le script
  `import-whatsapp-cash-reports.mjs` est inchangé et reste utilisable en secours.
- `supabase/functions/whatsapp-cash-webhook/index.ts` — Edge Function (routage seulement).
- `supabase/migrations/20261111_001_store_cash_reports_source_whatsapp_live.sql` — **non appliquée**.
- `tests/whatsapp-cash-webhook.test.ts` (21 tests, données synthétiques) ; `tests/whatsapp-cash-import.test.ts`
  toujours vert (14). `deno check` OK.

**Rien n'est déployé (ni Supabase ni VPS).** Ordre à respecter :

1. Migration (avant la fonction, sinon ses inserts sont rejetés par la contrainte CHECK) :
   `npm run db:apply -- supabase/migrations/20261111_001_store_cash_reports_source_whatsapp_live.sql`
   puis `npm run db:status`.
2. Secrets Supabase (générer la clé : `openssl rand -hex 32`, ≥ 32 caractères) :
   `npx supabase secrets set WHATSAPP_CASH_WEBHOOK_HMAC_KEY=<clé> --project-ref tawnusmfyvugqczaydat`
   Optionnels : `WHATSAPP_CASH_GROUP_IDS=<id>@g.us` (restreint au groupe caisse — recommandé),
   `WHATSAPP_CASH_AUTHOR_STORES='{"2376XXXXXXXX":"MFOUNDI"}'` (repli numéro → code boutique quand le
   message ne nomme pas la boutique et qu'aucun opérateur n'est reconnu).
3. Fonction : `npx supabase functions deploy whatsapp-cash-webhook --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .`
4. **VPS (accord explicite d'Anjl requis)** — ajouter le webhook à la session WAHA `trigenys-notify`
   sans écraser ceux de Trigenys Notify : `GET /api/sessions/<WAHA_SESSION>` → recopier `config.webhooks`,
   y **ajouter** `{ "url": "https://tawnusmfyvugqczaydat.supabase.co/functions/v1/whatsapp-cash-webhook",
   "events": ["message"], "hmac": { "key": "<même clé>" }, "retries": { "policy": "exponential", "delaySeconds": 2, "attempts": 5 } }`
   → `PUT /api/sessions/<WAHA_SESSION>` avec la config complète. Détail dans NOTIFICATIONS.md.
5. Vérifier : poster un rapport de test dans le groupe → log de la fonction (`action`, `store`,
   `report_date`, `warnings`) et `select source, count(*) from store_cash_reports group by 1`.

**Points d'attention** :
- `WHATSAPP_CASH_GROUP_IDS` vide = tous les groupes de la session sont écoutés (filtrage par contenu seul).
- Une ligne `bot` (saisie Telegram) n'est jamais réécrite ; le webhook répond `protected`.
- WAHA rejoue sur 5xx : seules les erreurs base renvoient 500 ; signature invalide = 401 sans retry utile.
- La tâche demandait `docs/engineering/adr/` ; le dépôt utilise déjà `docs/adr/` (ADR-001) → même dossier.

## 2026-11-11 08:38 — Déploiement en une commande (`npm run deploy:whatsapp-cash`)

Anjl : « y a pas une commande pour gérer ça ? » → `scripts/deploy-whatsapp-cash-webhook.mjs` (npm
`deploy:whatsapp-cash`). Plan par défaut (lecture seule), `--apply` pour exécuter ; idempotent sur les 4
étapes : migration (sautée si tracée), secrets (empreinte SHA-256 ; HMAC générée si absente), fonction,
webhook WAHA via SSH sur le VPS (API en loopback ; clé API lue côté VPS, clé HMAC par stdin ; seule notre
entrée `config.webhooks` est touchée). Options : `--session`, `--group`, `--rotate-key`, `--skip-vps`,
`--skip-deploy`. Doc : NOTIFICATIONS.md, section « Déploiement — une commande ».

**Plan exécuté (preuve, rien appliqué)** : migration non appliquée · HMAC à créer · fonction absente ·
webhook absent de la session WAHA réelle **`trigenys-test`** (seule session WORKING, aucun webhook
existant — la passation précédente parlait de `trigenys-notify`, qui n'existe pas sur ce WAHA).

**Pièges** : le worktree n'a pas de `.env` (celui du dépôt principal : `../../../.env`) → lancer depuis le
dépôt principal ou charger l'env. Le PUT WAHA redémarre la session. Si la clé HMAC existe déjà côté
Supabase sans être connue localement et que WAHA n'a pas encore le webhook : env `WHATSAPP_CASH_WEBHOOK_HMAC_KEY`
ou `--rotate-key`.

**Reste à faire par Anjl** : `npm run deploy:whatsapp-cash -- --apply` (accord VPS implicite dans la commande),
puis test réel : rapport posté dans le groupe → ligne `whatsapp_live`.

## 2026-11-11 08:47 — `.env` du dépôt principal repris depuis un worktree

Anjl a lancé le plan depuis le worktree → « Accès base absent ». Correctif dans le script : si `.env` manque,
il prend celui du dépôt principal (`git rev-parse --git-common-dir`) et affiche la ligne `env : <chemin>`.
Plan rejoué depuis le worktree : 4 actions restantes, rien appliqué. Prochaine étape inchangée :
`npm run deploy:whatsapp-cash -- --apply` par Anjl.

## 2026-11-11 08:54 — DÉPLOYÉ en prod (`--apply` lancé par Anjl) et convergé

- Migration `20261111_001` appliquée et tracée ; secret `WHATSAPP_CASH_WEBHOOK_HMAC_KEY` créé (valeur
  connue seulement de Supabase et de WAHA, pas dans `.env`) ; fonction `whatsapp-cash-webhook` v1 ACTIVE ;
  webhook ajouté à la session WAHA `trigenys-test` (WORKING après redémarrage, hmac + retries conformes).
- Tout ce qui est déployé est commité sur `claude/wonderful-haslett-3e2f95` (f2c3244, 0de9bb4, 78fcc65 + ce commit).
- Étape fonction rendue idempotente : déploiement seulement si les sources (`functions/<fn>` + `_shared`)
  sont plus récentes que `updated_at` de la fonction déployée, ou `--redeploy`. Second plan = « Tout est
  déjà en place » (zéro écriture).
- Non fait : `WHATSAPP_CASH_GROUP_IDS` (la session écoute tous ses groupes, filtrage par contenu seul) →
  `npm run deploy:whatsapp-cash -- --apply --group=<id>@g.us` quand l'id du groupe caisse est connu.
- **Prochaine étape** : test réel — poster un rapport dans le groupe, puis
  `select source, count(*) from store_cash_reports group by 1` doit montrer `whatsapp_live`.
  Ensuite (roadmap) : alerte si une boutique n'a rien posté à 21 h.

## 2026-11-11 09:00 — Verrou : le numéro WAHA n'est pas dans le groupe caisse

Le numéro de la session WAHA `trigenys-test` n'est pas membre du groupe « administration xeption » :
aucun message n'arrivera au webhook tant qu'il n'y est pas. Recommandation donnée à Anjl : demander au
boss d'ajouter ce numéro au groupe (WAHA CORE = une seule session ; brancher le numéro perso d'Anjl
obligerait à remplacer `trigenys-test`, utilisé par Trigenys Notify, et ferait transiter tout son WhatsApp
perso par le VPS). Une fois ajouté : relever l'id du groupe (`GET /api/trigenys-test/groups`) puis
`npm run deploy:whatsapp-cash -- --apply --group=<id>@g.us`, et tester avec un rapport posté.

## 2026-11-11 09:15 — Message au boss rédigé (ajout du numéro WAHA au groupe)

Message fourni à Anjl pour demander au boss l'ajout du numéro de la session `trigenys-test` (nom affiché
« Trigenys Group », lu via `GET /api/sessions/trigenys-test` → `me.id`) au groupe « administration xeption ».
En attente de l'ajout. Ensuite : `GET /api/trigenys-test/groups` pour l'id, puis
`npm run deploy:whatsapp-cash -- --apply --group=<id>@g.us`, puis rapport de test → ligne `whatsapp_live`.

## 2026-11-11 09:19 — Message envoyé dans le groupe de test via WAHA

À la demande d'Anjl, le message au boss a été posté par la session `trigenys-test` dans le groupe « Xeption app test »
(`120363432964279423@g.us`, POST `/api/sendText`, HTTP 201). Ce groupe de test est le seul groupe de la session ;
il peut servir de cible `--group=` pour un test de bout en bout avant l'ajout au vrai groupe caisse.

## 2026-11-11 10:03 — Test bout en bout : un message envoyé PAR le bot ne déclenche pas le webhook

Rapport synthétique (« RAPPORT DU 01/01/2020 », Boutique Siège, montants fictifs) posté dans « Xeption app test »
via `POST /api/sendText` (HTTP 201) → aucune ligne `whatsapp_live` après 30 s (307 lignes `whatsapp_backfill`, inchangé).
Cause attendue : l'événement WAHA `message` exclut les messages `fromMe` (seul `message.any` les inclut) et le
webhook est abonné à `message` seulement — comportement voulu en prod (le bot n'a pas à ingérer ses propres
messages). Le test valide doit donc être posté par un autre membre du groupe (Anjl, depuis son téléphone).
Logs WAHA non relus : SSH VPS « Connection reset » après plusieurs connexions rapprochées (anti-bruteforce
probable) — réessayer plus tard. Aucune ligne de test à nettoyer en base.

## 2026-11-11 10:08 — Webhook livré et répondu 200, mais rapport de test ignoré (boutique « Siège » non résolue)

Anjl a posté le rapport de test depuis son téléphone : WAHA a bien envoyé l'événement `message` à la fonction
(logs WAHA 09:05 UTC, « POST request was sent with status code: 200 ») → la chaîne WAHA → HMAC → fonction
fonctionne. Aucune ligne créée car le texte disait « Boutique Siège » : `siege` est dans `GENERIC_STORE_WORDS`
(storeResolver), donc `store_unresolved` (200 skipped). Vérifié localement : « Siège » → null, « Olembe » → OLEMBE.
Pas un bug (le siège n'est pas une boutique de vente). Prochaine étape : refaire le test avec « Boutique Olembe »,
date 01/01/2020, puis supprimer la ligne de test (`source = whatsapp_live`, report_date 2020-01-01).

## 2026-11-11 10:15 — TEST BOUT EN BOUT RÉUSSI (groupe « Xeption app test »)

Rapport de test « Boutique Olembe », RAPPORT DU 01/01/2020, posté par Anjl depuis son téléphone → ligne
`store_cash_reports` `source = whatsapp_live` créée (OLEMBE, 2020-01-01, opening 10 000, entrées 5 000,
sorties 1 000, reste 14 000, items et opérateurs parsés, `source_ref = waha:<id message>`). Ligne de test supprimée
ensuite (delete ciblé par id) ; base revenue à 307 lignes `whatsapp_backfill`.

**État** : tout déployé, converge, fonctionnel. **Verrou restant** : le numéro WAHA (+237 670 754 372, « Trigenys
Group ») doit être ajouté par le boss au groupe « administration xeption » (message de demande posté dans le groupe
de test). Dès l'ajout : `GET /api/trigenys-test/groups` → id du groupe caisse, puis
`npm run deploy:whatsapp-cash -- --apply --group=<id>@g.us` pour restreindre l'écoute à ce groupe.
Leçon : « Siège » est un mot générique du résolveur → un rapport « Boutique Siège » est ignoré (voulu).

## 2026-11-11 10:18 — PR ouverte : EagleFox31/xeption237#52

Branche `claude/wonderful-haslett-3e2f95` poussée, PR #52 vers `main` (prête, pas brouillon, section RAIDER review).
Verrou inchangé : ajout du numéro WAHA au groupe « administration xeption » par le boss, puis
`npm run deploy:whatsapp-cash -- --apply --group=<id>@g.us`.

## 2026-11-11 10:19 — Auto-fix activé sur la PR #52

La session est réveillée sur commentaires de revue / conflits de la PR #52. Rien d'autre à faire côté code ;
verrou inchangé (numéro WAHA à ajouter au groupe caisse, puis `--apply --group=<id>@g.us`).

## 2026-11-11 10:38 — Numéro ajouté au groupe caisse ; écoute restreinte à « Administration XEPTION »

Le boss a ajouté le numéro WAHA au groupe. Id relevé via `GET /api/trigenys-test/groups` : `120363412648458199@g.us`
(« Administration XEPTION », 8 membres). `npm run deploy:whatsapp-cash -- --apply --group=120363412648458199@g.us`
→ seule action : secret `WHATSAPP_CASH_GROUP_IDS` créé ; migration, HMAC, fonction, webhook WAHA en no-op.
Le groupe de test « Xeption app test » n'est donc plus écouté (répondu `ignored / group_not_allowed`).
**Prochaine étape** : attendre la clôture du soir (rapports réels) puis
`select source, count(*) from store_cash_reports group by 1` → lignes `whatsapp_live` ; roadmap : alerte 21 h
si une boutique n'a rien posté. PR #52 ouverte, auto-fix activé.

## 2026-11-11 10:45 — Vérification : le digest du soir exploitera-t-il les rapports WhatsApp ?

Question du user : « on aura un rapport des rapports ce soir ? ». Vérifié en lecture seule :
cron `daily-digest-evening` actif (`0 19 * * *` UTC = 20 h Douala) ; hier 10/11 à 20:00 les 4 bilans
ont été produits avec « Caisse : non clôturée » partout (aucun rapport du jour en base, l'export manuel datait).
`notify_daily_digest` lit `store_cash_reports` par (store_id, report_date) **sans filtrer `source`** :
une ligne `whatsapp_live` du jour donne « Caisse : clôturée (X FCFA en caisse) » + repli dettes sur son
`debts_snapshot`. Limites signalées au user : (1) le bilan part à 20 h pile → un rapport posté après 20 h
apparaît « non clôturée » (il nourrira le repli dettes du lendemain) ; (2) les entrées/sorties du rapport
ne figurent pas dans le bilan (Ventes/Canaux viennent des commandes ERP). Pistes : décaler le cron (ex. 21 h)
ou ajouter une ligne « Entrées/Sorties caisse » au digest — non demandé, non fait.

## 2026-11-11 12:45 — Bilan journalier décalé à 22 h Douala ; analyse des rapports en base

Demande user : « 22h ». Migration `20261111_002_daily_digest_at_22h_douala.sql` (unschedule/schedule
idempotent, `0 21 * * *` UTC) appliquée via apply-migration (env du checkout principal :
`node -r dotenv/config scripts/apply-migration.mjs <fichier> dotenv_config_path=<racine>/.env`, car le worktree
n'a pas de `.env`). Vérifié : `cron.job` = `0 21 * * *` actif, enregistré dans `schema_migrations`.
Test ajouté dans `tests/notify-daily-digest.test.ts` (26 OK). ADR-001 + NOTIFICATIONS.md mis à jour.
⚠ `schema_migrations` contient aussi `20261111_001_store_cash_reports_direction_only.sql` (autre session,
même préfixe que notre `20261111_001`) : doublon de préfixe à surveiller au merge.
Analyse (lecture seule, 307 rapports backfill) donnée au user : MFOUNDI porte l'activité (~296 k/j d'entrées),
OLEMBE ~20 k/j, MF1092 jeune (19 j) et sorties > entrées ; « sortie boss » = 1er poste de sorties ;
70/307 rapports incohérents (ouverture+entrées−sorties ≠ clôture, écarts jusqu'à ~940 k) ; dettes MFOUNDI
28 lignes / ~4,05 M restants. Pistes non faites : ligne « Entrées/Sorties » et contrôle de cohérence dans
le digest, alerte si une boutique n'a pas posté.

## 2026-11-11 15:22 — Digest enrichi : mouvements, écart de caisse, variation dettes

Demande user « Oui, enrichir ». Migration `20261111_003_daily_digest_cash_movements_and_gap.sql`
(CREATE OR REPLACE `notify_daily_digest`, dérivée de `20261110_001`) : quand un rapport du jour existe →
« Mouvements caisse : +X entrées · −Y sorties » et « ⚠ Écart de caisse : manque/excédent de Z FCFA » si
ouverture + entrées − sorties ≠ clôture (tolérance `v_cash_gap_tolerance = 0`) ; repli dettes snapshot →
« (rapport du jj/mm, ±Δ vs précédent) ». Dry-run en prod dans une transaction ROLLBACK sur 10/11 et 26/10 :
rendu conforme (MF1092 26/10 : excédent 737 000 ; MFOUNDI 10/11 : −25 000 vs précédent). Appliquée en prod,
vérifiée via pg_get_functiondef. Tests : 29 OK. Docs ADR-001 + NOTIFICATIONS.md. État : cron 22 h Douala,
PR #52 (auto-fix). Prochaine étape : lire les bilans de ce soir 22 h ; si « excédent de 14 FCFA » type bruit
gêne, relever `v_cash_gap_tolerance` dans une nouvelle migration.

## 2026-11-14 12:54 — Conflit PR #52 résolu (merge de main)

Auto-fix a signalé un conflit avec `main`. `git merge FETCH_HEAD` : un seul conflit, tableau de
`docs/engineering/NOTIFICATIONS.md` (ligne `daily_digest` : notre version 22 h + enrichissements conservée,
ligne `weekly_digest` de main ajoutée). Commit de merge f5d18f4 poussé. Tests digest + webhook + import :
64 OK. Vérifié en prod : `notify_daily_digest` contient toujours « Mouvements caisse », cron `0 21 * * *`,
bilans du 12 et 13/11 envoyés à 22 h avec mouvements pour Mfoundi-Mall 1038 et Olembé (1092 : pas de rapport).
Main apporte `20261114_001_weekly_digest.sql` (non appliquée en prod à cette heure, ne touche pas la fonction
journalière) et des doublons de préfixe `20261111_001` / `20261111_003` entre branches (suivi par nom de
fichier complet, donc sans collision, mais règle du préfixe unique cassée). Prochaine étape : rien en attente ;
surveiller les événements CI de la PR #52.

## 2026-11-16 10:59 — Nouveau conflit PR #52 signalé, réseau indisponible

Auto-fix signale un conflit avec `main` (tête 65f39ee). Impossible de `git fetch origin main` : github.com
et google.com injoignables depuis le poste (code 000, échec de connexion). Rien fusionné ; la branche locale est
inchangée. À faire dès le retour du réseau : `git fetch origin main && git merge --no-edit FETCH_HEAD`,
résoudre (probablement `docs/engineering/NOTIFICATIONS.md` ou `PASSATION-*`), tests
`tests/notify-daily-digest.test.ts` + webhook, commit, push. Cette entrée est commitée en local, non poussée.

## 2026-11-16 11:14 — Conflit PR #52 (tête 65f39ee) résolu, main fusionné

Réseau revenu : `git fetch origin main && git merge --no-edit FETCH_HEAD` (main = 23e51ca). Seul conflit :
`docs/engineering/NOTIFICATIONS.md` — gardé notre ligne `daily_digest` (22 h Douala, `20261111_002`/`_003`) et pris
la ligne `weekly_digest` de main (WhatsApp `report.weekly_digest` via `WAHA_EVENT_GROUPS_JSON`, Worker à déployer
avant `notify-staff`). Les migrations de main (`20261114_002`, `_003`) ne touchent ni `notify_daily_digest` ni le cron.
Tests : `notify-daily-digest`, `whatsapp-cash-webhook`, `whatsapp-cash-import` → 64/64 verts. Merge 361a2b8 poussé
(avec 777f39d). Rien à déployer.

## 2026-11-16 11:32 — Rapport Mfoundi-Mall 1038 du 14/11 ingéré à la main (backfill)

Demande de la session digest : rapport 1038 du samedi 14/11 absent de `store_cash_reports`. Vérifié via l'API WAHA
(lecture seule, session `trigenys-test`) : le rapport « Boutique mfoundi mall » du 14/11 a bien été posté dans le
groupe (deux fois, 19:14 puis 19:29 heure locale, le second corrige le premier). Le webhook l'a ignoré : `store_unresolved`.

**Cause racine** : depuis le renommage des boutiques, l'indice « mfoundi mall » matche DEUX boutiques (`MFOUNDI` =
« Mfoundi-Mall 1038 » et `MF1092` = « Mfoundi-Mall 1092 ») → ambigu → null. Repli opérateurs : Arrey (seul staff
rattaché à MFOUNDI) absent ce jour ; Jordan existe dans `staff` mais `store_id` null ; Engelbert / Sefora absents du
staff → aucun vote. Repli auteur : numéro de l'auteur non mappé dans `WHATSAPP_CASH_AUTHOR_STORES`. Les 12 et 13/11
n'ont été résolus que grâce aux opérateurs.

**Résolution** : export des 3 messages du 14/11 au format WhatsApp (fichier temporaire, supprimé) →
`scripts/import-whatsapp-cash-reports.mjs --author-map {<auteur>: MFOUNDI} --apply` : 1 créé (MFOUNDI 14/11,
source `whatsapp_backfill`, 64 000 → 99 500, entrées 1 015 000, sorties 979 500, 29 dettes), OLEMBE 14/11 protégé
(déjà `whatsapp_live`, non écrasé). Vérifié en base.

**Prévention (à faire, non fait ici)** : (a) rattacher Jordan à MFOUNDI dans `staff` et ajouter Engelbert / Sefora,
ou (b) ajouter le numéro de l'auteur au secret `WHATSAPP_CASH_AUTHOR_STORES` (redéploiement via
`scripts/deploy-whatsapp-cash-webhook.mjs`). Sans ça, chaque rapport 1038 posté sans Arrey sera ignoré.
Rien de nouveau dans le code.

## 2026-11-16 11:36 — Mfoundi-Mall 1092 : aucun rapport posté depuis le 06/11 (vérifié)

Question de la session digest (1092 sans rapport depuis le 06/11). Vérifications lecture seule :
- Groupe WhatsApp via API WAHA (session `trigenys-test`) : le cache ne remonte qu'au 11/11 18:55 (début de session) ;
  10 messages du 11 au 14/11, uniquement « Boutique mfoundi mall » (1038) et « Boutique d'Olembé ». Rien le 15/11.
- Export WhatsApp du 10/11 (`~/Downloads/Discussion WhatsApp avec Administration XEPTION.zip`, extrait dans le
  scratchpad puis supprimé) rejoué en simulation `--since=2026-11-05` : 1092 poste avec l'indice « Boutique MF 1092 »
  (résolu par `hint`), derniers rapports 05 et 06/11 ; aucun rapport 1092 du 07 au 10/11.
→ Réponse : **rien posté** par 1092 entre le 07 et le 15/11. Aucune écriture.

**Constat collatéral (résolveur fragile depuis le renommage des boutiques)** : en rejouant l'export avec les
noms actuels, « Boutique mfoundi mall » n'est plus résolu par `hint` (ambigu 1038/1092) ; 09/11 → `store_unresolved`,
06/11 → attribué à OLEMBE par vote opérateurs (conflit). En prod ces jours sont corrects car importés avant le renommage.
Prévention à décider (Anjl) : staff rattaché à la bonne boutique (Jordan, Engelbert, Sefora → MFOUNDI) ou mapping
auteur → boutique dans `WHATSAPP_CASH_AUTHOR_STORES`, ou demander au staff 1038 d'écrire « 1038 » dans l'en-tête.

## 2026-11-16 11:54 — Décision terrain : numéro de boutique dans l'en-tête

Info relayée par la session digest : les équipes mettront désormais le numéro (1038 / 1092) dans l'en-tête des
rapports « Boutique mfoundi mall » → le résolveur `hint` (tokens « 1038 » / « 1092 ») redevient suffisant. Aucune
règle d'alias par défaut validée ; filet de sécurité (staff rattaché ou `WHATSAPP_CASH_AUTHOR_STORES`) laissé à
l'arbitrage d'Anjl. Rien à faire ici tant qu'un rapport sans numéro ne réapparaît pas (surveiller `store_unresolved`
dans les logs du webhook). Branche à jour, PR #52 sans conflit, rien à déployer.

## 2026-11-16 12:12 — Filet de sécurité : indice « mfoundi mall » sans numéro → MFOUNDI (1038), configurable

Validé par Anjl (« ok accordé », relayé par la session digest). Implémenté, **non déployé** (déploiement
seulement sur accord explicite d'Anjl).

- `storeResolver.ts` : `hintDefaults` (mot d'indice → code boutique) et méthode `hint_default`. Quand la
  ligne « Boutique … » désigne plusieurs boutiques : (1) un mot que seule une candidate porte (« 1092 »,
  « 1038 ») la désigne → `hint` (corrige aussi « Boutique mfoundi mall 1092 », ambigu auparavant) ; (2) sinon
  le repli configuré tranche → `hint_default`, placé AVANT le vote des opérateurs (un vote erroné ne peut
  plus l'écraser, cf. 06/11 attribué à OLEMBE) ; (3) sinon null comme avant. Sans configuration : aucun
  changement de comportement.
- Webhook : variable optionnelle `WHATSAPP_CASH_HINT_DEFAULTS` (JSON, `parseHintDefaults` dans `ingest.ts`,
  helper `parseJsonRecordEnv` partagé avec `parseAuthorStores`). Script d'import : `--hint-defaults=<json>`.
  `deploy-whatsapp-cash-webhook.mjs` pilote le secret s'il est fourni via `.env`/environnement.
- Docs : NOTIFICATIONS.md, SECRETS_ET_VARIABLES.md, ADR-002. Tests : +2 (66 verts sur les 3 fichiers caisse).

**Pour activer (sur accord d'Anjl)** : secret Supabase `WHATSAPP_CASH_HINT_DEFAULTS={"mfoundi":"MFOUNDI"}`
puis redéploiement de `whatsapp-cash-webhook` (commande standard du projet). Tant que ce n'est pas fait, un
rapport « Boutique mfoundi mall » sans numéro reste `store_unresolved` (ou résolu par le vote des opérateurs).

## 2026-11-16 12:15 — Filet de sécurité DÉPLOYÉ (accord Anjl : « Oui, déployer »)

- Secret Supabase `WHATSAPP_CASH_HINT_DEFAULTS` créé (valeur `{"mfoundi":"MFOUNDI"}`, via `deploy-whatsapp-cash-webhook.mjs --apply --skip-vps`,
  variable d'environnement, jamais en argument). Fonction `whatsapp-cash-webhook` redéployée (v3) avec le commit bea524a.
- Second passage du script en plan : zéro action (convergé). WAHA non touché (`--skip-vps`).
- Prochaine étape : surveiller le prochain rapport « Boutique mfoundi mall » sans numéro → attendu `hint_default` → MFOUNDI ;
  avec « 1092 » → MF1092 (`hint`). PR #52 à jour, rien en prod hors git.
- Correction : la fonction est en **v4** (ACTIVE 2026-11-16 11:14 UTC), pas v3.

## 2026-11-16 12:40 — Recollage des lignes coupées (bug « iphone 1 » ⏎ « 7 PM= 55 000F »)

- Demande Anjl (via session parente, « bah vas y ») : écarts de +1 F à Olembé les 12/11 et 13/11, le staff ayant coupé
  « iphone 17 PM » sur deux lignes → deux entrées (1 F et 55 000 F).
- Fait : `mergeSplitLines()` dans `supabase/functions/_shared/whatsappCashReport/parser.ts` (constante
  `SPLIT_TAIL_MAX_DIGITS = 2`), appelée en tête de `parseCashReportText` → couvre webhook et import d'export.
  Export ajouté dans `scripts/lib/cashReportText.mjs`. Tests : `tests/whatsapp-cash-import.test.ts` (69 verts sur les
  3 fichiers caisse/digest). Entrée ERRORS_LOG ajoutée.
- **Non fait, à soumettre à Anjl** : (1) redéploiement de `whatsapp-cash-webhook` (v4 en prod n'a pas le correctif) ;
  (2) correction des deux rapports `store_cash_reports` Olembé (ids 0169a971…, 323491e9…) : fusionner les deux items
  en « … copie iphone 17 PM » et retirer 1 F de `total_inflow`. Rien en prod hors git.

## 2026-11-16 14:25 — Recollage DÉPLOYÉ + rapports Olembé corrigés (accord Anjl : « Oui, les deux »)

- `whatsapp-cash-webhook` redéployé via `deploy-whatsapp-cash-webhook.mjs --apply --skip-vps` avec le commit 8b974fe
  (recollage des lignes coupées). Replan : « Tout est déjà en place » (convergé). WAHA non touché.
- Base : les deux rapports Olembé (`store_cash_reports` 0169a971… du 12/11 et 323491e9… du 13/11) corrigés en
  transaction avec garde sur l'état attendu : items « … copie iphone » (1 F) + « 7 PM » fusionnés en
  « … copie iphone 17 PM » (55 000 F / 5 000 F), `total_inflow` 65 001 → 65 000 et 27 001 → 27 000. Re-lecture :
  `opening + inflow − outflow = closing` vrai pour les deux. Rien d'autre modifié.
- Prochaine étape : rien en attente côté caisse WhatsApp. PR #52 à jour, rien en prod hors git.

## 2026-11-17 19:33 — Fusion de main dans la PR #52 (conflit ERRORS_LOG)

- Auto-fix : conflit avec `main` sur `docs/engineering/ERRORS_LOG.md` (entrées ajoutées en parallèle). Résolution :
  les deux côtés conservés en ordre chronologique (16/11 recollage, puis 17/11 troc ×2). Merge a60f8cf, 69 tests verts.
- État : webhook en prod = 8b974fe, rapports Olembé corrigés, rien en attente côté caisse WhatsApp.

## 2026-11-23 08:11 — Bilan hebdo : emojis dans « À noter » (migration 20261123_001)

- Demande Anjl (23/11) : un emoji par type d’alerte dans la liste « À noter » du bilan de la semaine.
  Le texte est construit en SQL (`notify_weekly_digest`) ; 20261116_001 est figée → nouvelle migration
  `supabase/migrations/20261123_001_weekly_digest_notes_emojis.sql` (même contrat, cron intact) :
  ⚠️ écart clôture/ouverture, ❌ clôture ≠ mouvements, 📭 aucune entrée, 📝 pas de rapport,
  🔕 boutique muette, 💸 dettes en hausse, ✅ rien à signaler, 🚫 aucun rapport reçu. L’emoji remplace
  le tiret. Notify (clone trigenys-notify-midweek, `unsafeText`) laisse passer les emojis.
- Tests `tests/weekly-digest.test.ts` 25 verts (fixture et nouveau bloc 20261123_001) ; ADR-002 §6,
  NOTIFICATIONS.md et en-tête `weeklyDigest.ts` mis à jour.
- **Non appliquée en base** : `npm run db:apply -- supabase/migrations/20261123_001_weekly_digest_notes_emojis.sql`
  sur accord d’Anjl (prochain bilan = lundi 30/11 07:00 UTC). Rien à redéployer côté Edge Functions.
- Suite complète : 8 fichiers de tests React (OrderDetailModal, OrdersTab, TrocUpgradeChoice,
  order-detail-outcome-actions…) échouent dans ce worktree, sans lien avec ce changement.

## 2026-11-23 08:14 — Migration 20261123_001 appliquée en prod

- Appliquée via `scripts/apply-migration.mjs` (Postgres direct, enregistrée dans `schema_migrations`), env du dépôt principal chargé car le `.env` du worktree est vide. `notify_weekly_digest` contient les 8 emojis. Premier bilan concerné : lundi 30/11 07:00 UTC.
