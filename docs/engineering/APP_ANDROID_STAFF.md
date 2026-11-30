# App Android staff (Capacitor) — V1

L'app complète le bot Telegram, elle ne le remplace pas : photo, impression, terrain.
Coquille Capacitor 8 autour du build Vite (`dist/`), démarrage sur `/admin`.

## Fichiers

| Rôle | Fichier |
|------|---------|
| Config Capacitor (appId `shop.xeptionetwork.staff`, `appStartPath: '/admin'`) | `capacitor.config.ts` |
| Projet natif (manifest, icônes, Gradle borné) | `android/` |
| Logique pure de l'accueil (testée) | `utils/staffAppOnboarding.ts` → `tests/unit/staffAppOnboarding.test.ts` |
| Pont natif (Telegram installé ?, ouverture d'URL par Intent, Play Store, appareil photo) | `services/nativeBridge.ts` |
| Statut de liaison + URL du bot | `services/telegramLinkService.ts` (`fetchMyTelegramLinkStatus`, `createTelegramBotLinkUrl`) |
| Orchestration | `hooks/admin/useStaffAppOnboarding.ts` |
| UI : accueil + bandeau « non lié » | `components/admin/staffApp/` (monté dans `AdminPanel.tsx`) |
| RPC statut de liaison (**non appliquée**) | `supabase/migrations/20261125_001_my_telegram_link_status.sql` |

Dans le navigateur, rien ne change : tout est gardé par `isNativeApp()` et aucun appel réseau n'est fait.

## Comportement

- **Accueil** au premier lancement, par membre du staff (clé locale `xeption.staffApp.welcomeDone.v1:<staffId>`,
  un téléphone partagé montre l'accueil à chacun) : installer Telegram (si absent, lien Play Store),
  « Rejoindre le bot » (même code à usage unique que `LinkTelegramButton`, ouvert par Intent),
  « Rejoindre le groupe staff » (si `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK` est défini et valide),
  test de l'appareil photo.
- **Bandeau** « Compte Telegram non lié » seulement si la RPC répond explicitement `false`.
  RPC absente ou en erreur → statut `unknown` → pas de bandeau (on ne harcèle pas sur un doute).
- Source de vérité de la liaison : `telegram_staff_links` (lue par le bot). `staff.telegram_user_id` est legacy.

## Variables

- `VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK` : lien d'invitation `https://t.me/+…` du groupe staff. Lu au build,
  jamais codé en dur. Absent → l'étape « groupe » est masquée.

## Construire l'APK debug

Prérequis : JDK 21 (un JRE ne suffit pas : vérifier `javac -version`, et pointer `JAVA_HOME` sur le JDK), Android SDK (`platform-tools`, `platforms;android-36`, `build-tools;36.0.0`, licences acceptées). La version de build-tools est épinglée dans `android/variables.gradle` (`buildToolsVersion`).

```
npm run android:apk
```

APK : `android/app/build/outputs/apk/debug/app-debug.apk`. Gradle est borné (`-Xmx1536m`, 2 workers) et le démon
est arrêté en fin de script. Le script ne lance que `:app:assembleDebug` (pas les AAR des plugins). Premier build : compter du temps (dépendances Maven téléchargées).

Installation sur un téléphone : `adb install -r app-debug.apk` (débogage USB activé), ou copier l'APK sur le
téléphone et l'ouvrir en autorisant « Installer des applis inconnues » pour le gestionnaire de fichiers.

## Risques connus (à vérifier sur appareil)

- **hCaptcha** à la connexion staff : la WebView sert l'origine `https://localhost`. Si la clé de site hCaptcha
  restreint les domaines, la connexion échouera ; il faudra autoriser `localhost` pour la clé ou servir l'app sous
  un sous-domaine (`server.hostname`).
- **Service worker / PWA** dans la WebView : à observer (cache périmé après mise à jour de l'APK).
- Écran de démarrage : celui de Capacitor par défaut (icônes de l'app générées depuis `public/icons`).
