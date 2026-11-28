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
