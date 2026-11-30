## 2026-11-25 16:19 — App Android staff V1 (Capacitor + accueil Telegram)

- **Branche** : `claude/dazzling-hodgkin-8d6259` (worktree). Rien de commité, rien poussé, pas de PR : accord d'Anjl requis.
- **Fait** : Capacitor 8 (`capacitor.config.ts`, `android/`, icônes depuis `public/icons`, Gradle borné,
  scripts `android:sync` / `android:apk`) ; accueil premier lancement + bandeau « non lié »
  (`components/admin/staffApp/`, `hooks/admin/useStaffAppOnboarding.ts`, `utils/staffAppOnboarding.ts`,
  `services/nativeBridge.ts`) ; doc `docs/engineering/APP_ANDROID_STAFF.md`.
- **Preuves** : Vitest 86 fichiers / 985 tests verts (après copie locale de `vitest.config.ts` + `tests/setup.ts`,
  gitignorés) ; vite build + sitemap + prerender OK (ping IndexNow volontairement non lancé) ; `tsc` sans erreur
  sur les fichiers touchés.
- **Verrous** : SDK Android incomplet (seul `cmdline-tools`) ; installer `platform-tools`, `platforms;android-36`,
  `build-tools` et accepter les licences = accord d'Anjl. Migration `20261125_001_my_telegram_link_status.sql`
  non appliquée (accord requis) ; sans elle, pas de bandeau (statut `unknown`).
- **Prochaine étape** : après accord SDK → `npm run android:apk` → APK `android/app/build/outputs/apk/debug/app-debug.apk`,
  test sur téléphone (connexion hCaptcha dans la WebView = risque n° 1).
- **Commit** : `tests/unit/staffAppOnboarding.test.ts` exige `git add -f` ; ne pas committer `.env`,
  `vitest.config.ts`, `tests/setup.ts` copiés localement.

## 2026-11-25 17:25 — SDK Android : acceptation des licences bloquée

- Accord d'Anjl relayé par la session parente (« Oui, autorise »), mais le garde-fou de permissions de cette session a refusé `sdkmanager --licenses` : une acceptation de conditions doit venir de l'utilisateur lui-même.
- **Prochaine étape** : Anjl lance lui-même `sdkmanager --licenses` puis l'installation (`platform-tools`, `platforms;android-36`, `build-tools;36.0.0`), ou l'autorise directement dans cette session ; ensuite `npm run android:apk`.
- État inchangé sinon : rien commité, migration non appliquée.

## 2026-11-25 17:37 — Build APK bloqué : JDK absent

- SDK Android installé et licences acceptées par Anjl.
- `npm run android:apk` passe désormais par `scripts/android-gradle.mjs` (le wrapper n'était pas trouvé depuis npm sous Windows).
- Gradle échoue : seul un **JRE** Temurin 21 est installé, pas de JDK (`javac` absent). Installer un JDK 21 = téléchargement/installation → accord d'Anjl requis.
- **Prochaine étape** : JDK 21 installé (ex. `winget install EclipseAdoptium.Temurin.21.JDK`) → `node scripts/android-gradle.mjs assembleDebug` (dist/ déjà synchronisé).

## 2026-11-25 22:59 — APK debug construit

- APK : `android/app/build/outputs/apk/debug/app-debug.apk` (33 Mo, signé clé debug, `shop.xeptionetwork.staff` 1.0, permissions INTERNET + CAMERA, assets web inclus). Vérifié par `apksigner verify` et `aapt2 dump badging`.
- Correctifs de build : `buildToolsVersion = '36.0.0'` (`android/variables.gradle` + bloc `subprojects` dans `android/build.gradle`) ; tâche par défaut `:app:assembleDebug` (`scripts/android-gradle.mjs`, `npm run android:apk`). Entrée ajoutée dans `docs/engineering/ERRORS_LOG.md`.
- Build : lancer avec `JAVA_HOME` = JDK 21 (`C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot`). Démon Gradle arrêté, aucun processus java restant.
- Toujours en attente de l'accord d'Anjl : commit/PR, migration `20261125_001_my_telegram_link_status.sql`, valeur de `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK`. Test sur téléphone réel non fait.

## 2026-11-26 08:18 — Migration my_telegram_link_status appliquée en prod

- Appliquée par Anjl depuis le worktree (`npm run db:apply`, connexion Postgres directe), enregistrée dans `schema_migrations` ; `db:status` → APPLIQUÉE.
- Droits vérifiés (lecture seule) : SECURITY DEFINER, EXECUTE pour `authenticated` et `service_role`, **pas** `anon` ; absente des alertes « anon sans garde » de `db:inventory`.
- ⚠ Prod en avance sur git : la migration et tout le code de l'app staff ne sont **pas commités** (branche `claude/dazzling-hodgkin-8d6259`). Prochaine étape : commit + PR sur accord d'Anjl (`git add -f tests/unit/staffAppOnboarding.test.ts` ; exclure `.env`, `vitest.config.ts`, `tests/setup.ts`).
- Restent : valeur de `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK`, test de l'APK sur téléphone (hCaptcha sur `https://localhost`).

## 2026-11-28 14:05 — Commit + PR #75

- Commit `5cc76c1` (rebasé sur `main` @ `bbdd15c`, conflit `ERRORS_LOG.md` résolu en gardant les deux blocs), poussé sur `claude/dazzling-hodgkin-8d6259`. PR : https://github.com/EagleFox31/xeption237/pull/75.
- Preuves après rebase : vitest 87 fichiers / 1005 tests verts, `vite build` OK, tsc propre sur les fichiers touchés.
- Ajout `android/.gitattributes` (gradlew en LF, bit exécutable posé).
- Checks : `sync-project` vert ; `Vercel` rouge = « Account is blocked », identique sur `main` (hébergement passé sur Cloudflare, PR #74) — sans lien avec cette PR.
- Prod et git alignés (migration incluse dans la PR). Restent : merge par Anjl, lien `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK`, test APK sur téléphone (hCaptcha).

## 2026-11-28 14:12 — Lien du groupe staff branché, APK reconstruit

- `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK` renseigné dans le `.env` du worktree et du checkout principal (gitignorés, jamais commités) ; format validé par `utils/staffAppOnboarding.ts`.
- APK reconstruit (`npm run android:apk`, BUILD SUCCESSFUL en 1 min 13 s, démon arrêté) : `android/app/build/outputs/apk/debug/app-debug.apk`, 33,6 Mo, lien présent dans le bundle.
- Restent : merge de la PR #75 par Anjl, test de l'APK sur téléphone (connexion hCaptcha sur `https://localhost`).

## 2026-11-28 17:01 — APK partagé en pré-release GitHub

- Pré-release privée `staff-app-v1-debug` sur EagleFox31/xeption237, asset `app-debug.apk` (33 625 014 octets, lien du groupe staff inclus).
- Notify (WAHA Core) et le connecteur Drive (10 Mo max) ne peuvent pas envoyer l APK ; jeton du bot Telegram illisible (secret Supabase).
- Release privée exprès : l APK contient le lien d invitation du groupe staff.
- Reste : merge de la PR #75 par Anjl, test sur téléphone.

## 2026-11-28 17:17 — Enrôlement OTP : plan validé, migration en cours

- Plan validé par Anjl : notes partagées `plan-enrolement-app-staff.md` (dossier side-session-notes de local_4e5059b1).
- Choix par défaut retenus : changement de boutique seulement signalé (staff.store_id intact) ; deviceId en localStorage (pas de nouvelle dépendance).
- En cours : migration `staff_app_enrollment` (OTP hashés + appareils + heartbeat), non appliquée.
- Ensuite : Edge Functions staff-enroll-start/verify/complete, activation whatsapp-direct xeption sur notify (VPS, accord requis), écrans app.

## 2026-11-28 18:00 — Enrôlement OTP : code complet, rien déployé

- **En prod, PAS dans git** : migration `supabase/migrations/20261128_003_staff_app_enrollment.sql` (appliquée via `db:apply`, vérifiée `db:verify`/`db:inventory`) — tables `staff_enrollment_otps`, `staff_app_devices`, RPC `my_app_heartbeat`. À committer.
- Écrit, non déployé, non commité :
  - Edge Functions `staff-enroll-start` / `staff-enroll-verify` / `staff-enroll-complete` + `_shared/staffEnrollment.ts` (logique pure) + `_shared/staffEnrollmentDb.ts` ; 2 scopes ajoutés dans `_shared/rateLimit.ts`.
  - App : `utils/staffEnrollment.ts`, `services/staffEnrollmentService.ts`, `hooks/admin/useStaffEnrollment.ts`, `components/admin/staffApp/StaffEnrollment*.tsx`, `getNativePlatform` dans `services/nativeBridge.ts`, branchement dans `pages/AdminPage.tsx` (natif seulement ; navigateur inchangé).
  - Tests (`git add -f`) : `tests/staff-enrollment.test.ts`, `tests/staff-enrollment-app.test.ts`, `tests/features/staffEnrollment.feature.test.ts`. Suite complète : 90 fichiers / 1075 tests verts.
- Comportement app : splash X → nom + numéro → code WhatsApp → boutique → tuto 4 écrans → accueil Telegram existant. Relance : session mémorisée. Déconnexion/expiration : nouveau code. Heartbeat `false` (appareil retiré/inconnu) → réenrôlement. Repli « email et mot de passe » conservé (enregistre l'appareil sans boutique).
- Splash : logo `public/brand/xeption-mark.png` animé en CSS (respecte prefers-reduced-motion).
- **Feux verts nécessaires (Anjl)**, dans cet ordre :
  1. VPS notify : activer whatsapp-direct pour `xeption` (`WHATSAPP_DIRECT_PROJECTS_JSON`, quotas 30/h, 3/h par destinataire).
  2. Secret Supabase `STAFF_OTP_HMAC_KEY` (≥ 32 caractères aléatoires) ; option `STAFF_OTP_NOTIFY_URL` si pas l'URL staging par défaut.
  3. Déployer les 3 fonctions : `npx supabase functions deploy <nom> --project-ref tawnusmfyvugqczaydat --no-verify-jwt --use-api --workdir .`
  4. Commit (nouvelle branche conseillée : la PR #75 est ouverte), puis nouvel APK + pré-release.
- À signaler : deux migrations au préfixe `20261128_001` dans `schema_migrations` (autres sessions, fichiers absents de cette branche).

## 2026-11-28 18:04 — Enrôlement : alerte direction sur écart de boutique, heartbeat vérifié

- Réponse d'Anjl (point 1) appliquée : boutique déclarée ≠ `staff.store_id` → **alerte WhatsApp à la direction** (`direction` + `super_admin`, via `whatsapp-direct`), `staff.store_id` jamais modifié. Envoyée une fois par appareil et par boutique déclarée (`shouldAlertStoreMismatch`, dédoublonnage par destinataire), en `waitUntil`, sans bloquer l'enrôlement. Documenté dans `docs/engineering/NOTIFICATIONS.md` (`staff_app_store_mismatch`).
- `buildWhatsappDirectEvent` prend désormais `dedupeKey` (l'id OTP reste identique : `staff-enroll:<otpId>`).
- Heartbeat testé en prod dans une transaction annulée : appelant inconnu → `false`, `anon` → refus `42501` ; `staff_app_devices` vide (0 ligne).
- Preuves : 75 tests enrôlement verts, suite complète 90/1075 verte avant ce lot, build Vite OK, `deno check` sans erreur sur les fichiers d'enrôlement (erreurs restantes : `rateLimit.ts` / `staffAuth.ts`, déjà présentes).
- Toujours rien de déployé ni de commité ; mêmes feux verts en attente (voir entrée 18:00).

## 2026-11-28 19:01 — GitHub suspendu : push/PR en attente

- Le compte GitHub EagleFox31 est suspendu depuis le 2026-11-28 (gh « Bad credentials ») : push, PR et Actions sont impossibles.
- Branche locale : `claude/dazzling-hodgkin-8d6259` (PR #75 déjà ouverte avant la suspension).
- L'enrôlement OTP n'est pas commité (attend l'accord d'Anjl). Une fois commité, il reste en local : **push/PR en attente — GitHub suspendu**.
- Ne pas relancer `gh auth`, ne pas contourner par un autre compte ou une autre forge. Les preuves restent locales (tests, build, deno check).

## 2026-11-28 19:06 — Sauvegarde hors machine (GitHub suspendu)

- Commit local `8820b93` sur la branche locale `feat/staff-app-enrollment` (depuis `claude/dazzling-hodgkin-8d6259`).
- Bundle Git incrémental sur Drive : https://drive.google.com/file/d/1REd3t9eRDlg4cRrdf7HUSjfSTFI_wLzb/view (1,09 Mo, sha256 `2f7b08ed3b27a29b8c259ce43e22ccfe0c3f5be83d586fad2271a7d210e32365`).
  Il exige les commits déjà présents dans un clone à jour de `main` / PR #75 (594abec, 70edeef, 23e51ca, b2dbc34).
  Restauration : `git bundle verify <bundle>` puis `git fetch <bundle> feat/staff-app-enrollment:feat/staff-app-enrollment`.
- Le bundle complet autonome (48 Mo, sha256 `40712091eb82360808837fc49397e5b222bbfb214dae64ca109a86ccf13fc72c`) dépasse la limite d'envoi Drive de 10 Mo : resté en local (scratchpad de session, non durable).
- Push/PR en attente — GitHub suspendu (branche `feat/staff-app-enrollment`).
- Toujours en attente du feu vert d'Anjl : whatsapp-direct (VPS), secret `STAFF_OTP_HMAC_KEY`, déploiement des 3 fonctions, nouvel APK.

## 2026-11-28 19:56 — Activation de l'enrôlement par code WhatsApp

- **Notify** (`trigenys-notify-staging-api`) : `xeption` ajouté à `WHATSAPP_DIRECT_PROJECTS_JSON` (30/h, 3/destinataire/h) par patch API des settings, sans redéploiement du code (la config live diverge de `main` : ne pas redéployer Notify depuis le dépôt). Secret `WHATSAPP_DIRECT_XEPTION_INGEST_KEY` posé. Version live `0a442d25-0971-47e7-91c7-56cfac59b918` ; rollback : `wrangler rollback b5386efb-f437-4230-a7c4-88c42c21f582`.
- **Supabase** : secrets `STAFF_OTP_HMAC_KEY` et `XEPTION_WHATSAPP_DIRECT_INGEST_KEY` posés (valeurs jamais affichées).
- **Déployé** (commit 023df59) : `staff-enroll-start`, `staff-enroll-verify`, `staff-enroll-complete`. Smoke test : start numéro inconnu → 202, verify faux code → 401, complete sans JWT → 401. Tests vitest enrôlement 75/75.
- **APK** reconstruit (`android/app/build/outputs/apk/debug/app-debug.apk`, 33,5 Mo). Distribution à décider : l'ancien lien GitHub release / `qr-app-staff.png` est mort.
- **Reste** : test réel avec un numéro staff (aucun OTP réel envoyé à ce jour) ; push/PR en attente — GitHub suspendu (branche `feat/staff-app-enrollment`).

## 2026-11-28 19:58 — Distribution de l'APK staff via R2

- Bucket Cloudflare R2 `xeption-staff-app` (compte Trigenys), accès public r2.dev activé ; l'APK est sous un chemin aléatoire de 32 hex (`<clé>/xeption-staff.apk`), la racine ne liste rien (404). Lien complet volontairement hors dépôt : il est encodé dans `qr-app-staff.png` (non versionné) et visible dans le dashboard R2.
- Téléchargement vérifié : 200, sha256 identique à l'APK local (`148c0f31…29b2`).
- Nouvelle version de l'APK : téléverser sous une nouvelle clé (ou écraser la même pour garder le QR) avec `wrangler r2 object put … --remote --content-type application/vnd.android.package-archive`.
- Pour couper l'accès : `wrangler r2 bucket dev-url disable xeption-staff-app`.

## 2026-11-28 20:17 — Vidéo d'onboarding (en cours)

- Demande validée : remplacer le tuto 4 écrans (`TUTORIAL_SLIDES`, `utils/staffEnrollment.ts`) par une vidéo de 45 à 60 s, verticale, sous-titrée FR, sans voix, embarquée dans l'APK (cible 3 à 5 Mo, 720p), bouton « Passer », repli sur les slides si la lecture échoue.
- Production : HyperFrames, maquettes HTML des écrans (pas de captures de l'ERP réel, pour n'exposer aucune donnée client). Sources dans `docs/media/onboarding-video/` (à créer).
- Étapes : scénario → vidéo → validation par l'utilisateur → intégration dans `TutorialStep` → rebuild APK → nouvel upload R2 (même clé pour garder le QR).
- Signature : APK debug signé par `~/.android/debug.keystore` (SHA-256 96e8b710…14e7) ; une clé release sauvegardée hors machine est proposée, pas encore faite.

## 2026-11-28 20:26 — vidéo d'onboarding : brouillon rendu, en attente de validation

- Projet HyperFrames `docs/media/onboarding-video/` (index.html + `compositions/s1..s6.html`, SPEC.md). Non commité.
- Durée finale 46,5 s (s2 et s3 raccourcies pour éviter les temps morts). `npx hyperframes check` : OK (restent les avertissements « zone sûre réseaux sociaux », sans objet dans l'app, et « film muet », voulu).
- Rendu : `renders/onboarding-1080.mp4` (1080x1920, 2,4 Mo) → `renders/staff-onboarding.mp4` (720x1280, H.264 CRF 28, muet, faststart, 0,68 Mo).
- Prochaine étape après validation : copier `staff-onboarding.mp4` dans `public/`, `TutorialStep` = vidéo autoplay muted playsinline + « Passer » + repli sur les slides en cas d'erreur, tests, rebuild APK, ré-upload sur la même clé R2, commit local (push/PR en attente — GitHub suspendu).

## 2026-11-28 20:29 — vidéo d'onboarding : ajout d'une voix off (Gemini TTS)

- Demande : ajouter un narrateur via une clé Google AI Studio (Gemini).
- Fait : `docs/media/onboarding-video/narration.json` (texte FR par scène, voix `Kore`) et
  `scripts/tts-gemini.mjs` (lit `GEMINI_API_KEY` dans l'environnement, jamais affichée ; idempotent par hash ;
  sortie `assets/voice/sN.wav`).
- En attente : l'utilisateur lance le script avec sa clé dans son terminal.
- Ensuite : mesurer les durées, ajuster les scènes si une réplique dépasse, ajouter les `<audio id>` dans
  `index.html`, re-rendre, compresser en AAC (retirer `-an`). Dans l'app : vidéo sonore = lecture après un tap
  (règle d'autoplay du WebView), bouton son coupé/activé.
- Rien commité ; push/PR en attente — GitHub suspendu.

## 2026-11-28 21:10 — vidéo d'onboarding : voix off Gemini rendue, en attente de validation

- Voix générée (Gemini TTS, voix `Kore`) : `docs/media/onboarding-video/assets/voice/s1..s6.wav`, avec un hash par réplique pour rester idempotent.
  Le script réessaie seul sur un 429 (quota gratuit par minute) ou une coupure réseau. La clé a été lue depuis le presse-papier de l'utilisateur, jamais affichée.
- Les scènes ont été recalées pour que la voix tienne dedans : s1 5,8 s, s3 7 s, s4 8 s. Total 48,8 s. Les pistes `<audio id="vo-sN">` sont dans `index.html`. `hyperframes check` : 0 problème.
- Fichier pour l'app : `renders/staff-onboarding.mp4`, 720x1280, H.264 + AAC 64k mono, 1,03 Mo.
- Prochaine étape après validation : intégrer la vidéo dans `TutorialStep`. Le son impose un tap pour lancer la lecture (règle d'autoplay du WebView). Prévoir un bouton pour couper le son, un bouton « Passer » et le retour aux écrans actuels si la lecture échoue. Ensuite : tests, rebuild de l'APK, ré-envoi sur la même clé R2, commit local.
- Rien commité ; push/PR en attente — GitHub suspendu.

## 2026-11-28 21:25 — scénario d'onboarding retouché selon les bonnes pratiques

- Recherche (NN/g, Wistia, Mayer, études faible littératie) : 3–4 messages max, bénéfice d'abord, consignes positives, texte court à l'écran, un seul CTA final, « Passer » + revoir plus tard.
- Vidéo passée de 6 à 5 scènes (38,3 s) : accueil, ventes, dettes, code de déblocage (scène positive, plus de « pas en privé »), Telegram. Scène « bilan du soir » retirée → astuce contextuelle à la première utilisation.
- Voix Gemini regénérée (s2, s3, s5, s6) ; audio normalisé (loudnorm, pic -0,9 dB).
- Fichier app : `docs/media/onboarding-video/renders/staff-onboarding.mp4` (720p, 817 Ko). Rien commité.
- Prochaine étape : validation utilisateur, puis intégration dans `TutorialStep` (tap pour lancer, couper le son, Passer, repli slides, « Revoir la vidéo »), rebuild APK, ré-upload R2. Push/PR en attente — GitHub suspendu.

## 2026-11-28 22:09 — vidéo onboarding : doigt recalé sur les boutons

- Le doigt tapait ~120 px sous « Encaisser » (s2) et « Demander le code » (s5) : recalé (top 1035 / 956), appui = flash doré. Rendu + compression refaits (`renders/staff-onboarding.mp4`). Toujours en attente de validation, rien commité.

## 2026-11-29 11:26 — vidéo d'onboarding intégrée dans l'app staff

- **Intégration** : l'étape « Tutoriel » de l'enrôlement (`TutorialStep`, `components/admin/staffApp/StaffEnrollmentSteps.tsx`) passe maintenant par la vidéo `public/media/staff-onboarding.mp4` (38,3 s, 720x1280, ~0,8 Mo), avec l'affiche `staff-onboarding-poster.jpg`. Elle se lance par un appui (Android bloque l'autoplay avec le son) ; il y a un bouton son, « Lire en texte », « Passer », et « Continuer » pendant la lecture. À la fin, l'accueil Telegram prend le relais.
- **Repli** : si la vidéo est illisible ou si l'employé choisit « Lire en texte », les 4 écrans `TUTORIAL_SLIDES` (`TutorialSlides`) s'affichent.
- **Logique** : `utils/staffOnboardingVideo.ts` (reducer du lecteur et `publicAssetUrl` avec la base Vite).
- **Tests** : `tests/staff-onboarding-video.test.ts` et `tests/staff-tutorial-video.test.tsx` (ajoutés avec `git add -f`), plus les tests d'enrôlement existants. 41 tests verts, aucune erreur tsc sur ces fichiers.
- **APK reconstruit** : `android/app/build/outputs/apk/debug/app-debug.apk` (34 442 930 octets).
- **R2 NON mis à jour** : `wrangler r2 object put` a échoué 3 fois sur « fetch failed » au bout d'environ 77 s (réseau). L'URL publique sert encore l'ancien APK (33 489 300 octets, 28/11). Pour relancer, depuis `trigenys-notify-midweek/backend` : `npx wrangler r2 object put "xeption-staff-app/<clé>/xeption-staff.apk" --file <apk> --remote --content-type application/vnd.android.package-archive --content-disposition 'attachment; filename="xeption-staff.apk"'`, puis vérifier avec `curl -sI` que Content-Length vaut 34442930.
- **Sources vidéo** : `docs/media/onboarding-video/` (HyperFrames + voix Gemini, clé lue dans l'environnement uniquement). `renders/` n'est pas commité.
- **Branche** `feat/staff-app-enrollment`, commit local. Push/PR en attente : GitHub est suspendu.
- **Reste** : une entrée « Revoir la vidéo » ailleurs dans l'app, et l'astuce contextuelle du bilan du soir.

## 2026-11-29 12:02 — APK avec vidéo publié sur R2 (corrige l'entrée de 11:26)

- L'upload R2 est passé au 2e essai d'une boucle de relance : le premier a échoué sur un `fetch failed` réseau, le second a réussi. L'URL publique sert maintenant le nouvel APK (Content-Length 34442930, Last-Modified 29/11 11:01 GMT). Le lien distribué au staff ne change pas.
- Cause des échecs : le réseau local coupe les envois longs. L'API Cloudflare répond, un `bucket list` passe en 14 s. Pour prévenir la prochaine fois : relancer l'upload en boucle, 3 essais espacés de 30 s.
- Push/PR toujours en attente : GitHub est suspendu. Branche `feat/staff-app-enrollment`.

## 2026-11-29 12:30 — app staff bilingue FR/EN

- **Fait** (commit ffc7d67) : i18n maison, avec `utils/staffI18n.ts` (store, détection de la langue du téléphone, choix mémorisé sous `xeption.staffApp.locale.v1`), `utils/staffMessages.ts` (dictionnaire FR/EN typé) et `hooks/useStaffLocale.ts`. Le sélecteur `StaffLocaleToggle` est sur l'enrôlement et l'accueil Telegram. L'enrôlement, le tutoriel, l'accueil et le bandeau sont traduits, ainsi que les erreurs serveur.
- **Vidéo EN** : sources dans `docs/media/onboarding-video-en` (voix Gemini Kore), fichier `public/media/staff-onboarding-en.mp4` (38,3 s, 0,8 Mo) et son affiche. `onboardingMedia(locale)` choisit la vidéo selon la langue.
- **Tests** : `tests/staff-i18n.test.ts` et `tests/staff-tutorial-video.test.tsx`, 58 tests verts.
- **APK** : reconstruit (35 517 952 octets) et publié sur R2 du premier coup. Le `curl -sI` confirme la taille (Last-Modified 29/11 11:29 GMT), et le lien distribué au staff ne change pas.
- **Hors commit, volontairement** : `android/*.gradle` (fins de ligne), `public/sitemap.xml`, `qr-app-staff.png`.
- **Push et PR en attente** : GitHub est suspendu. Branche `feat/staff-app-enrollment`.
- **Reste** : traduire les autres écrans de l'app (base réutilisable prête : ajouter des clés dans `staffMessages.ts`), l'entrée « Revoir la vidéo » et l'astuce du bilan du soir.

## 2026-11-30 13:18 — branche poussée (GitHub rétabli)

- `feat/staff-app-enrollment` est poussée sur origin (13 commits d'avance sur main, upstream configuré).
- **PR pas encore ouverte** : `gh` répond « Bad credentials ». Il faut que l'utilisateur lance `gh auth login` dans son terminal, puis il faudra ouvrir la PR vers main (base : la branche par défaut), avec la section « RAIDER review ».
- Toujours hors commit, volontairement : `android/*.gradle`, `public/sitemap.xml`, `qr-app-staff.png`.

## 2026-11-30 13:32 — PR #75 mise à jour (corrige l'entrée précédente)

- Il n'y a pas de nouvelle PR : la PR #75 existait déjà, sur `claude/dazzling-hodgkin-8d6259`. Cette branche a été avancée en fast-forward jusqu'à la tête de `feat/staff-app-enrollment`, et le titre et la description ont été mis à jour (enrôlement WhatsApp, vidéo, FR/EN, RAIDER review).
- Preuve locale : vitest, 93 fichiers et 1109 tests verts.
- Le check Vercel est rouge parce que le compte Vercel est bloqué (« Account is blocked »). Le code n'est pas en cause.
- Les deux branches distantes pointent sur le même commit. Pour la suite, pousser sur `claude/dazzling-hodgkin-8d6259` (la tête de la PR).
